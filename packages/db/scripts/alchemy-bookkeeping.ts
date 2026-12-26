// Alchemy's D1 migration bookkeeping, mirrored for this package's deploy
// tooling (scripts/baseline.ts). Source of truth: SQL/Migrations/
// AlchemyFormat.ts in the alchemy package — the table shape, the row format
// (hash = sha256 of migration.sql, created_at = the folder timestamp in
// epoch millis, applied_at = now), and the name-keyed applied-detection
// everything here has to reproduce faithfully.
//
// Pure string/SQL helpers plus one JSON decoder: no wrangler spawn, so
// scripts can share them without inheriting a process.
import { createHash } from 'node:crypto'
import { sqlLiteral, timestampPrefixMillis } from '@alchemy.run/sql/Migrations/Utils'
import { Schema } from 'effect'

export { sqlLiteral }

// The exact CREATE TABLE alchemy runs on first contact with a database.
export const ENSURE_BOOKKEEPING_TABLE = `CREATE TABLE IF NOT EXISTS __alchemy_migrations (
  id INTEGER PRIMARY KEY,
  hash text NOT NULL,
  created_at numeric,
  name text,
  applied_at TEXT
);`

/** The bookkeeping row alchemy writes for one applied migration. */
type BookkeepingRecord = {
  readonly hash: string
  readonly createdAtMillis: number | null
}

function bookkeepingRecord(name: string, sql: string): BookkeepingRecord {
  return {
    hash: createHash('sha256').update(sql).digest('hex'),
    createdAtMillis: timestampPrefixMillis(name) ?? null
  }
}

// SQLite preserves the generated CREATE statements in sqlite_schema without
// their trailing semicolons. Exact matching deliberately leaves reformatted
// definitions and migrations with data changes or other side effects pending.
export function baselineStatement(name: string, sql: string): string | undefined {
  const definitions: Array<string> = []
  let hasTable = false
  for (const statement of sql.split('--> statement-breakpoint')) {
    const definition = statement.trim().replace(/;$/u, '')
    if (definition.includes(';')) {
      return undefined
    }
    if (definition.startsWith('CREATE TABLE ')) {
      hasTable = true
    } else if (!/^CREATE (?:UNIQUE )?INDEX /u.test(definition)) {
      return undefined
    }
    definitions.push(`(${sqlLiteral(definition)})`)
  }
  if (!hasTable) {
    return undefined
  }

  const { hash, createdAtMillis } = bookkeepingRecord(name, sql)
  return `INSERT INTO __alchemy_migrations (hash, created_at, name, applied_at)
SELECT ${sqlLiteral(hash)}, ${createdAtMillis ?? 'NULL'}, ${sqlLiteral(name)}, datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM __alchemy_migrations WHERE name = ${sqlLiteral(name)})
  AND NOT EXISTS (VALUES ${definitions.join(',')} EXCEPT SELECT sql FROM sqlite_schema);`
}

// Wrangler's `--json` output for a row-returning statement: one batch per
// statement. Decoding it instead of casting means a wrangler output change
// fails loudly rather than producing an empty row-set. Extra columns (PRAGMA
// rows carry more than `name`) are ignored by the struct.
const NamesJson = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      results: Schema.Array(Schema.Struct({ name: Schema.String }))
    })
  )
)

const decodeNamesJson = Schema.decodeUnknownSync(NamesJson)

export function decodeNames(json: string): Array<string> {
  return decodeNamesJson(json).flatMap((batch) => batch.results.map((row) => row.name))
}
