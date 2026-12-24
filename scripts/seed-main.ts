import { seedWorkspaceStatements } from '@b2b-saas-starter/capabilities/seed-statements'
import { Effect } from 'effect'
import { hashPassword } from 'better-auth/crypto'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

// The seed writes `.context/…` and targets `packages/db/wrangler.jsonc` with
// root-relative paths, so it pins its own cwd instead of trusting the caller's.
const repoRoot = join(import.meta.dirname, '..')

// Demo credential accounts so the authenticated area is reachable after
// seeding. Every row comes from the capabilities seed fixture; only the
// password lives here. Documented in docs/setup.md and on the sign-in screen
// (apps/web/src/lib/demo-workspace.ts must stay in sync).
//
// The password hash comes from Better Auth's own `hashPassword`
// (better-auth/crypto) so it verifies against `signIn.email`. We don't call
// `auth.api.signUpEmail` here because the app's auth instance includes the
// TanStack Start cookie plugin, which requires a live request context that a
// seed script doesn't have — and this script's design is to emit plain SQL
// executed through `wrangler d1 execute`.
const DEMO_USER_PASSWORD = 'demo-starter-password'

// Where the SQL lands. Default: the persisted local D1 that `db:migrate:local`
// targets. `--remote --database=<name>` executes against a deployed D1 by name
// instead — the preview workflow seeds each `pr-<number>` stage's database this
// way so the preview shows the Seed Workspace (ADR 0054). Remote mode passes no
// wrangler config: the db package's config names the production database, and
// wrangler resolves a bare name through the account (CLOUDFLARE_API_TOKEN and
// CLOUDFLARE_ACCOUNT_ID) instead.
type SeedTarget =
  | { readonly kind: 'local' }
  | { readonly kind: 'remote'; readonly database: string }

// Script flags, parsed once: `--remote` with `--database=<d1 name>` targets a
// deployed D1, `--print` writes the SQL to stdout instead of executing it.
// parseArgs is strict, so unknown flags and a `--database` without a value
// fail here — before the fixture is built or the SQL file is written.
const { values: args } = parseArgs({
  options: {
    print: { type: 'boolean', default: false },
    remote: { type: 'boolean', default: false },
    database: { type: 'string' }
  }
})

let seedTarget: SeedTarget
if (!args.remote && args.database === undefined) {
  seedTarget = { kind: 'local' }
} else if (!args.remote || !args.database) {
  throw new Error(
    'seed: remote seeding needs both --remote and --database=<d1 name> (e.g. b2b-saas-starter-pr-42)'
  )
} else {
  seedTarget = { kind: 'remote', database: args.database }
}

function wranglerArgs(target: SeedTarget, file: string): ReadonlyArray<string> {
  if (target.kind === 'remote') {
    return ['d1', 'execute', target.database, '--remote', `--file=${file}`]
  }
  return [
    'd1',
    'execute',
    'b2b-saas-starter',
    '--local',
    // Use the db package's wrangler config so the seed lands in the
    // same local D1 state that `db:migrate:local` targets.
    '--config=packages/db/wrangler.jsonc',
    `--file=${file}`
  ]
}

// This script runs on Node at development time and shells out to `wrangler d1
// execute`; the CLI argv, stdout, file write, subprocess, and exit code below
// are the Node/process platform APIs that job needs. The Effect platform
// equivalents (CommandExecutor, FileSystem) would mean wiring a NodeContext
// layer into a script whose whole output is one SQL file and one CLI call.
function writeAndExecute(sql: string) {
  return Effect.gen(function* () {
    if (args.print) {
      yield* Effect.sync(() => process.stdout.write(sql))
      return
    }
    yield* Effect.promise(() =>
      mkdir(join(repoRoot, '.context'), { recursive: true }).then(() =>
        writeFile(join(repoRoot, '.context', 'seed-starter-lab.sql'), sql, 'utf8')
      )
    )
    const code = yield* Effect.callback<number>((resume) => {
      // The wrangler bin of the root workspace's own node_modules.
      const wranglerBin = fileURLToPath(
        new URL('../node_modules/.bin/wrangler', import.meta.url)
      )
      const child = spawn(
        wranglerBin,
        [...wranglerArgs(seedTarget, '.context/seed-starter-lab.sql')],
        { stdio: ['ignore', 'inherit', 'inherit'], cwd: repoRoot }
      )
      child.on('exit', (exitCode) => resume(Effect.succeed(exitCode ?? 1)))
      child.on('error', () => resume(Effect.succeed(1)))
    })
    if (code !== 0) {
      return yield* Effect.sync(() => process.exit(code))
    }
  })
}

const program = Effect.promise(() => hashPassword(DEMO_USER_PASSWORD)).pipe(
  Effect.flatMap(seedWorkspaceStatements),
  Effect.map(
    (statements) => `${['PRAGMA foreign_keys = ON;', ...statements].join('\n')}\n`
  ),
  Effect.flatMap(writeAndExecute)
)

// Script entrypoint: the top-level await is what makes a failed seed reject
// and exit the process non-zero. There is no enclosing Effect to yield in.
await Effect.runPromise(program)
