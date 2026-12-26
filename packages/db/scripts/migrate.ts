// Applies drizzle-kit's folder-style migrations (migrations/<name>/migration.sql)
// to the D1 database via `wrangler d1 execute`. Originally Wrangler's migrations
// runner only saw flat SQL files. Its newer nested-pattern support records SQL
// paths, so this script still preserves the repo's folder-name bookkeeping.
//
// Tracking uses the same `d1_migrations` table (name + applied_at) wrangler's
// runner would create, so already-applied migrations are skipped on re-run.
//
// Usage: node scripts/migrate.ts [--remote]   (defaults to --local)
import { mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { listMigrations } from '../src/migrations-fs.ts'
import { decodeNames, sqlLiteral } from './alchemy-bookkeeping.ts'
import { cliExecutor } from './wrangler-d1.ts'

const { values } = parseArgs({ options: { remote: { type: 'boolean' } } })
const target = values.remote ? '--remote' : '--local'

const wranglerExecute = cliExecutor({ database: 'b2b-saas-starter', flag: target })

const migrations = listMigrations()

await wranglerExecute([
  '--command=CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)'
])

const applied = new Set(
  decodeNames(await wranglerExecute(['--command=SELECT name FROM d1_migrations']))
)

const pending = migrations.filter(({ name }) => !applied.has(name))
if (pending.length === 0) {
  console.log(
    `No migrations to apply (${migrations.length} already applied, ${target}).`
  )
  process.exit(0)
}

const tmp = mkdtempSync(join(tmpdir(), 'd1-migrate-'))
for (const { name, sql } of pending) {
  console.log(`Applying ${name} (${target})...`)
  // Record the migration in the same batch that applies it, so a failed
  // migration is never marked as applied.
  const file = join(tmp, `${name}.sql`)
  await writeFile(
    file,
    `${sql}\nINSERT INTO d1_migrations(name) VALUES (${sqlLiteral(name)});\n`,
    'utf8'
  )
  await wranglerExecute([`--file=${file}`], false)
}

console.log(`Applied ${pending.length} migration(s).`)
