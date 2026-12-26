// @vitest-environment node
/* oxlint-disable effect/noNodeBuiltinImport -- Playwright passkeys live in a local SQLite database. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vite-plus/test'
import { removeBrowserTestPasskeys } from '../e2e/authentication-cleanup'

it('cleans interrupted lifecycle credentials only for the demo owner and reserved names', () => {
  const directory = mkdtempSync(join(tmpdir(), 'passkey-cleanup-'))
  const db = new DatabaseSync(join(directory, 'local.sqlite'))
  try {
    db.exec('CREATE TABLE passkey(userId TEXT, name TEXT)')
    const add = db.prepare('INSERT INTO passkey VALUES (?, ?)')
    const suffix = 'e59f7ec74133492e62de-03196f89c9f51104e2ea-0'
    const reserved = [
      `E2E key ${suffix}`,
      `Renamed key ${suffix}`,
      'E2E shared authentication 2'
    ]
    const personal = [
      'E2E key laptop',
      `Renamed key ${suffix} backup`,
      'E2E shared authentication phone'
    ]
    for (const name of reserved) {
      add.run('usr_demo', name)
      add.run('another', name)
    }
    for (const name of personal) {
      add.run('usr_demo', name)
    }
    removeBrowserTestPasskeys(directory)
    expect(db.prepare('SELECT * FROM passkey ORDER BY rowid').all()).toEqual([
      ...reserved.map((name) => ({ userId: 'another', name })),
      ...personal.map((name) => ({ userId: 'usr_demo', name }))
    ])
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
