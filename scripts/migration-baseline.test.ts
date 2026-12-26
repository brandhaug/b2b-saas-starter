import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vite-plus/test'
import {
  baselineStatement,
  ENSURE_BOOKKEEPING_TABLE
} from '../packages/db/scripts/alchemy-bookkeeping.ts'
import { listMigrations } from '../packages/db/src/migrations-fs.ts'

it('keeps mixed migrations pending even if all their tables exist', () => {
  const migration = listMigrations().find(({ name }) =>
    name.startsWith('20260915114634')
  )
  expect(migration).toBeDefined()
  if (!migration) {
    throw new Error('Missing assistant migration')
  }
  expect(baselineStatement(migration.name, migration.sql)).toBeUndefined()
})

it('records a creation-only squash exactly once and only with matching table and index definitions', () => {
  const db = new DatabaseSync(':memory:')
  try {
    const table = 'CREATE TABLE `tasks` (`id` integer PRIMARY KEY, `name` text);'
    const index = 'CREATE UNIQUE INDEX `by_name` ON `tasks` (`name`);'
    const sql = `${table}--> statement-breakpoint${index}`
    const record = baselineStatement('20260904125757_tasks', sql)
    if (!record) {
      throw new Error('Expected a baseline statement')
    }
    db.exec(ENSURE_BOOKKEEPING_TABLE)
    db.exec(table)
    db.exec(record)
    db.exec(index.replace('UNIQUE ', ''))
    db.exec(record)
    db.exec('DROP TABLE tasks')
    db.exec(table.replace('text', 'integer') + index)
    db.exec(record)
    const rows = db.prepare('SELECT name FROM __alchemy_migrations')
    expect(rows.all()).toEqual([])
    db.exec('DROP TABLE tasks')
    db.exec(table + index)
    db.exec(record)
    db.exec(record)
    expect(rows.all()).toEqual([{ name: '20260904125757_tasks' }])
    expect(
      baselineStatement('mixed', `${sql} INSERT INTO tasks VALUES (1,2);`)
    ).toBeUndefined()
  } finally {
    db.close()
  }
})
