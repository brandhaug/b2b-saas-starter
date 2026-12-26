/* oxlint-disable effect/noNodeBuiltinImport -- Playwright owns disposable credentials in the local test database. */
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { localD1Directory } from '../src/lib/local-d1-state'

export function removeBrowserTestPasskeys(directory = localD1Directory): void {
  const filename = readdirSync(directory).find(
    (name) => name.endsWith('.sqlite') && name !== 'metadata.sqlite'
  )
  assert(filename, 'Local D1 database was not found')
  const db = new DatabaseSync(join(directory, filename))
  // oxlint-disable-next-line effect/noTryCatch -- Playwright owns this SQLite handle, including cleanup on fixture failure.
  try {
    // Playwright's testId contains two 20-digit hex hashes. The lifecycle
    // appends its retry number so an interrupted run can be cleaned up safely.
    const reserved =
      /^(?:E2E shared authentication \d+|(?:E2E key|Renamed key) [a-f0-9]{20}-[a-f0-9]{20}-\d+)$/
    db.function('fixture_name', (name) => Number(reserved.test(String(name))))
    db.prepare(
      "DELETE FROM passkey WHERE userId = 'usr_demo' AND fixture_name(name)"
    ).run()
  } finally {
    db.close()
  }
}
