// Records migrations as applied in Alchemy's bookkeeping table
// (`__alchemy_migrations`) on a deployed D1 — without executing them.
//
// Why: Alchemy's D1.Database `migrations` prop detects applied migrations by
// folder NAME. This repo squashes its migrations (packages/db/AGENTS.md), and
// a squash renames the one surviving folder, so the squashed migration looks
// pending on every database that already carries the schema — and the deploy
// dies on its first `CREATE TABLE` (`table \`account\` already exists`).
// Local dev resets its D1 after a squash; a deployed database cannot be reset
// that casually, so both deploy workflows run this script first.
//
// Reconcile only creation-only squashes whose complete DDL matches the
// database. A mixed migration may also backfill rows or install triggers.
//
// Usage: node scripts/baseline.ts [--local] | --remote --database=<d1 name>
//   (root scripts: `db:baseline:remote` for prod, `db:baseline:stage` for a
//    `pr-<number>` stage — mirroring `db:seed:stage`. Local mode exists to
//    rehearse against `packages/db/.wrangler/state`; day-to-day local D1 is
//    reset after a squash instead, per packages/db/AGENTS.md.)
import {
  ENSURE_BOOKKEEPING_TABLE,
  baselineStatement,
  decodeNames
} from './alchemy-bookkeeping.ts'
import { listMigrations } from '../src/migrations-fs.ts'
import { listRemoteDatabases, cliExecutor, type Target } from './wrangler-d1.ts'

export async function runBaseline(target: Target): Promise<Array<string>> {
  // A database that does not exist remotely yet has nothing to converge: the
  // deploy creates it and Alchemy applies every migration from scratch. This
  // is the routine case for a PR's first push — baseline runs before the
  // stage's first deploy — and the recovery case after a prod DB is deleted.
  if (target.flag === '--remote') {
    const databases = await listRemoteDatabases()
    if (!databases.includes(target.database)) {
      console.log(
        `${target.database} does not exist yet — nothing to baseline; its deploy applies every migration from scratch.`
      )
      return []
    }
  }

  const execute = cliExecutor(target)
  await execute([`--command=${ENSURE_BOOKKEEPING_TABLE}`])

  function selectRecorded(): Promise<Array<string>> {
    return execute(['--command=SELECT name FROM __alchemy_migrations']).then(
      decodeNames
    )
  }
  const recorded = new Set(await selectRecorded())

  for (const { name, sql } of listMigrations()) {
    if (recorded.has(name)) {
      continue
    }
    const command = baselineStatement(name, sql)
    if (command !== undefined) {
      await execute([`--command=${command}`])
    }
  }

  // Which inserts landed: re-read the bookkeeping and diff against the
  // pre-baseline set, rather than decoding wrangler's INSERT output shape.
  const after = await selectRecorded()
  return after.filter((name) => !recorded.has(name))
}

if (import.meta.main) {
  // Mirrors scripts/seed.ts's target parsing: local by default; remote needs
  // both flags because the database is then addressed by name, not by the
  // package's local wrangler config.
  const remote = process.argv.includes('--remote')
  const remoteDatabase = process.argv
    .find((arg) => arg.startsWith('--database='))
    ?.slice('--database='.length)
  if (remote && !remoteDatabase) {
    console.error(
      'baseline: remote baselining needs both --remote and --database=<d1 name> (e.g. b2b-saas-starter-pr-42)'
    )
    process.exit(1)
  }
  const database = remoteDatabase ?? 'b2b-saas-starter'
  const flag = remote ? '--remote' : '--local'

  const baselined = await runBaseline({ database, flag })
  if (baselined.length === 0) {
    console.log(
      `No baselining needed on ${database}: every committed migration is either recorded or still has work to do.`
    )
  } else {
    console.log(
      `Baselined ${baselined.length} migration(s) into __alchemy_migrations on ${database}: ${baselined.join(', ')}.`
    )
  }
}
