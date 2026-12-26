import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vite-plus/test'
import { Schema } from 'effect'
import { listMigrations } from '../packages/db/src/migrations-fs.ts'

import {
  decryptBackup,
  encryptBackup,
  type BackupEvidence,
  type CompletedBackup,
  retentionPlan
} from './d1-backup.ts'

const run = promisify(execFile)
const SCRIPT = join(import.meta.dirname, 'd1-backup.ts')
// The fake AWS CLI logs each invocation's argument list as one JSON line.
const decodeAwsCalls = Schema.decodeUnknownSync(
  Schema.Array(Schema.fromJsonString(Schema.Array(Schema.String)))
)
const DESTROY_SCRIPT = join(import.meta.dirname, 'alchemy-destroy.ts')
const KEY = Buffer.alloc(32, 7)
const KEY_HEX = KEY.toString('hex')
const roots = new Array<string>()

// Temporary paths are process resources rather than Effect services in these CLI tests.
// oxlint-disable-next-line effect/noTestLifecycleHooks
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true })))
})

async function temporaryDirectory(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function executable(path: string, source: string): Promise<void> {
  await writeFile(path, source, { mode: 0o700 })
  await chmod(path, 0o700)
}

function evidence(
  objectKey: string,
  createdAt: string,
  overrides: Partial<BackupEvidence> = {}
): BackupEvidence {
  return {
    schema: 1,
    database: 'test-db',
    objectKey,
    createdAt,
    completedAt: createdAt,
    durationMs: 100,
    exportDurationMs: 50,
    exportBlockingBudgetMs: 60_000,
    exportWithinBudget: true,
    plaintextBytes: 10,
    encryptedBytes: 47,
    sha256: 'a'.repeat(64),
    retentionDays: 30,
    ...overrides
  }
}

function completed(objectKey: string, createdAt: string): CompletedBackup {
  return {
    evidence: evidence(objectKey, createdAt),
    completionKey: `${objectKey}.complete.enc`
  }
}

async function fakeAws(root: string): Promise<{
  readonly executable: string
  readonly log: string
  readonly list: string
  readonly store: string
}> {
  const executablePath = join(root, 'aws.mjs')
  const log = join(root, 'aws.log')
  const list = join(root, 'list.json')
  const store = join(root, 'store')
  await executable(
    executablePath,
    `#!/usr/bin/env node
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_AWS_LOG, JSON.stringify(args) + '\\n')
const keyAt = args.indexOf('--key')
if (args[0] === 's3api' && args[1] === 'list-objects-v2') {
  process.stdout.write(readFileSync(process.env.FAKE_AWS_LIST))
  process.exit(0)
}
if (args[0] === 's3' && args[1] === 'cp') {
  const key = args[2].replace(/^s3:\\/\\/[^/]+\\//, '')
  mkdirSync(dirname(args[3]), { recursive: true })
  copyFileSync(join(process.env.FAKE_AWS_STORE, key), args[3])
  process.exit(0)
}
if (args[0] === 's3api' && args[1] === 'delete-object') {
  if (process.env.FAILED_KEY === args[keyAt + 1]) process.exit(7)
  rmSync(join(process.env.FAKE_AWS_STORE, args[keyAt + 1]))
  process.exit(0)
}
process.exit(2)
`
  )
  return { executable: executablePath, log, list, store }
}

function awsEnvironment(fixture: Awaited<ReturnType<typeof fakeAws>>) {
  return {
    ...process.env,
    BACKUP_DATABASE: 'test-db',
    BACKUP_S3_BUCKET: 'bucket',
    BACKUP_ENCRYPTION_KEY: KEY_HEX,
    D1_BACKUP_AWS_BIN: fixture.executable,
    D1_BACKUP_RETRY_DELAY_MS: '0',
    FAKE_AWS_LOG: fixture.log,
    FAKE_AWS_LIST: fixture.list,
    FAKE_AWS_STORE: fixture.store
  }
}

async function put(store: string, key: string, contents: Buffer): Promise<void> {
  const path = join(store, key)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}

describe('D1 backup encryption and retention', () => {
  it('authenticates ciphertext and rejects mutation', () => {
    const source = Buffer.from('CREATE TABLE example (id INTEGER PRIMARY KEY);\n')
    const encrypted = encryptBackup(source, KEY)
    expect(encrypted).not.toEqual(source)
    expect(decryptBackup(encrypted, KEY)).toEqual(source)
    encrypted[encrypted.length - 1] = (encrypted.at(-1) ?? 0) ^ 1
    expect(() => decryptBackup(encrypted, KEY)).toThrow(/authenticate|decrypt/i)
  })

  it('retains one completed backup for each of the newest 30 days', () => {
    const backups = Array.from({ length: 31 }, (_, offset) => {
      const day = String(offset + 1).padStart(2, '0')
      return completed(
        `d1/test-db/202608${day}T020000Z.sql.enc`,
        `2026-08-${day}T02:00:00.000Z`
      )
    })
    backups.push(
      completed('d1/test-db/20260831T010000Z.sql.enc', '2026-08-31T01:00:00.000Z')
    )
    expect(retentionPlan(backups).map((backup) => backup.evidence.objectKey)).toEqual([
      'd1/test-db/20260801T020000Z.sql.enc',
      'd1/test-db/20260831T010000Z.sql.enc'
    ])
  })
})

describe('destructive command guards', () => {
  it('does not invoke the object store CLI with an insecure endpoint', async () => {
    const root = await temporaryDirectory('backup-endpoint-')
    const fixture = await fakeAws(root)
    await writeFile(fixture.list, JSON.stringify({ Contents: [] }))

    await expect(
      run(process.execPath, [SCRIPT, 'freshness'], {
        env: {
          ...awsEnvironment(fixture),
          BACKUP_S3_ENDPOINT: 'http://storage.example.test'
        }
      })
    ).rejects.toMatchObject({ code: 1 })
    await expect(readFile(fixture.log)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not invoke Alchemy without the exact account and stage', async () => {
    const root = await temporaryDirectory('destroy-guard-')
    const called = join(root, 'called')
    const fake = join(root, 'alchemy')
    await executable(fake, `#!/bin/sh\nprintf '%s' "$*" > "${called}"\n`)
    await expect(
      run(process.execPath, [DESTROY_SCRIPT, '--stage=prod'], {
        env: {
          ...process.env,
          CLOUDFLARE_ACCOUNT_ID: 'account-1',
          ALCHEMY_DESTROY_BIN: fake
        }
      })
    ).rejects.toMatchObject({ code: 1 })
    await expect(readFile(called)).rejects.toMatchObject({ code: 'ENOENT' })

    const result = await run(
      process.execPath,
      [DESTROY_SCRIPT, '--stage=prod', '--confirm-target=account-1/prod'],
      {
        env: {
          ...process.env,
          CLOUDFLARE_ACCOUNT_ID: 'account-1',
          ALCHEMY_DESTROY_BIN: fake
        }
      }
    )
    expect(result.stderr).toBe('')
    expect(await readFile(called, 'utf8')).toBe('destroy --yes --stage prod')
  })

  it('propagates a destructive child-process failure', async () => {
    const root = await temporaryDirectory('destroy-failure-')
    const fake = join(root, 'alchemy')
    await executable(fake, '#!/bin/sh\nexit 23\n')
    await expect(
      run(
        process.execPath,
        [DESTROY_SCRIPT, '--stage=pr-42', '--confirm-target=account-1/pr-42'],
        {
          env: {
            ...process.env,
            CLOUDFLARE_ACCOUNT_ID: 'account-1',
            ALCHEMY_DESTROY_BIN: fake
          }
        }
      )
    ).rejects.toMatchObject({ code: 1 })
  })

  it('does not invoke Wrangler for an unconfirmed remote restore or production PITR', async () => {
    const root = await temporaryDirectory('restore-guard-')
    const called = join(root, 'called')
    const fake = join(root, 'wrangler')
    const encrypted = join(root, 'backup.sql.enc')
    await executable(
      fake,
      `#!/bin/sh
printf '%s\n' "$*" >> "${called}"
if [ "$1 $2" = "d1 list" ]; then
  printf '[{"name":"recovery-drill","uuid":"database-uuid"}]'
fi
`
    )
    await writeFile(
      encrypted,
      encryptBackup(Buffer.from('CREATE TABLE user (id TEXT);'), KEY)
    )
    const env = {
      ...process.env,
      BACKUP_ENCRYPTION_KEY: KEY_HEX,
      BACKUP_DATABASE: 'production-db',
      CLOUDFLARE_ACCOUNT_ID: 'account-1',
      D1_BACKUP_WRANGLER_BIN: fake
    }
    await expect(
      run(
        process.execPath,
        [SCRIPT, 'restore', encrypted, '--database=production-db'],
        { env }
      )
    ).rejects.toMatchObject({ code: 1 })
    await expect(
      run(
        process.execPath,
        [
          SCRIPT,
          'pitr-drill',
          '--database=production-db',
          '--timestamp=2026-09-07T12:00:00Z',
          '--confirm-target=account-1/production-db'
        ],
        { env }
      )
    ).rejects.toMatchObject({ code: 1 })
    await expect(readFile(called)).rejects.toMatchObject({ code: 'ENOENT' })

    await run(
      process.execPath,
      [
        SCRIPT,
        'pitr-drill',
        '--database=recovery-drill',
        '--timestamp=2026-09-07T12:00:00Z',
        '--confirm-target=account-1/recovery-drill'
      ],
      { env }
    )
    const invocations = await readFile(called, 'utf8')
    expect(invocations).toContain('d1 list --json')
    expect(invocations).toContain('d1 time-travel restore database-uuid')
    expect(invocations).toContain('--timestamp=2026-09-07T12:00:00Z --json')
    expect(invocations).not.toContain('--remote')
  })
})

describe('freshness and prune subprocesses', () => {
  async function freshnessFixture(createdAt: string) {
    const root = await temporaryDirectory('backup-store-')
    const fixture = await fakeAws(root)
    const sql = Buffer.from('CREATE TABLE example (id INTEGER);')
    const stamp = createdAt
      .replaceAll('-', '')
      .replaceAll(':', '')
      .replace(/\.\d{3}Z$/, 'Z')
    const objectKey = `d1/test-db/${stamp}.sql.enc`
    const completionKey = `${objectKey}.complete.enc`
    const encrypted = encryptBackup(sql, KEY)
    const completion = encryptBackup(
      Buffer.from(
        JSON.stringify(
          evidence(objectKey, createdAt, {
            completedAt: createdAt,
            plaintextBytes: sql.length,
            encryptedBytes: encrypted.length,
            sha256: createHash('sha256').update(sql).digest('hex')
          })
        )
      ),
      KEY
    )
    await put(fixture.store, objectKey, encrypted)
    await put(fixture.store, completionKey, completion)
    await writeFile(
      fixture.list,
      JSON.stringify({
        Contents: [
          { Key: objectKey, LastModified: createdAt },
          { Key: completionKey, LastModified: createdAt }
        ]
      })
    )
    return { fixture, sql }
  }

  it('accepts a fresh authenticated backup and rejects a stale one', async () => {
    const fresh = await freshnessFixture(new Date().toISOString())
    const result = await run(process.execPath, [SCRIPT, 'freshness'], {
      env: awsEnvironment(fresh.fixture)
    })
    expect(JSON.parse(result.stdout)).toMatchObject({
      database: 'test-db',
      verifiedBytes: fresh.sql.length
    })

    const stale = await freshnessFixture('2026-01-01T00:00:00.000Z')
    await expect(
      run(process.execPath, [SCRIPT, 'freshness'], {
        env: awsEnvironment(stale.fixture)
      })
    ).rejects.toMatchObject({ code: 1 })
  }, 30_000)

  it('reports unavailable completion objects but leaves invalid records for review', async () => {
    const { fixture } = await freshnessFixture('2026-08-01T02:00:00.000Z')
    const marker = join(
      fixture.store,
      'd1/test-db/20260801T020000Z.sql.enc.complete.enc'
    )
    const env = awsEnvironment(fixture)
    await writeFile(marker, 'invalid')
    await expect(
      run(process.execPath, [SCRIPT, 'prune'], {
        env: { ...env, BACKUP_ENCRYPTION_KEY: '' }
      })
    ).rejects.toMatchObject({ code: 1 })
    await run(process.execPath, [SCRIPT, 'prune'], { env })
    expect(await readFile(marker, 'utf8')).toBe('invalid')
    await rm(marker)
    // A failed download must stop the scan before another child can write
    // into the work directory during cleanup.
    const missing = 'd1/test-db/20260801T020000Z.sql.enc.complete.enc'
    const next = 'd1/test-db/20260802T020000Z.sql.enc.complete.enc'
    await writeFile(fixture.log, '')
    await writeFile(
      fixture.list,
      JSON.stringify({ Contents: [{ Key: missing }, { Key: next }] })
    )
    await expect(
      run(process.execPath, [SCRIPT, 'prune'], { env })
    ).rejects.toMatchObject({ code: 1 })
    const log = await readFile(fixture.log, 'utf8')
    const calls = decodeAwsCalls(log.trim().split('\n'))
    expect(
      new Set(calls.filter((args) => args[1] === 'cp').map((args) => args[2]))
    ).toEqual(new Set([`s3://bucket/${missing}`]))
    expect(calls.some((args) => args[1] === 'delete-object')).toBe(false)
  }, 30_000)

  it.each(['payload', 'marker'])(
    'resumes pruning after %s deletion fails',
    async (failure) => {
      const { fixture } = await freshnessFixture('2026-08-01T02:00:00.000Z')
      const env = awsEnvironment(fixture)
      const old = 'd1/test-db/20260801T010000Z.sql.enc'
      const current = 'd1/test-db/20260801T020000Z.sql.enc'
      const marker = `${old}.complete.enc`
      const other = 'd1/test-db/20260701T020000Z.sql.enc.complete.enc'
      await put(fixture.store, old, Buffer.from('ciphertext'))
      await put(
        fixture.store,
        marker,
        encryptBackup(
          Buffer.from(JSON.stringify(evidence(old, '2026-08-01T01:00:00.000Z'))),
          KEY
        )
      )
      await put(fixture.store, other, Buffer.from('invalid'))
      const keys = [marker, current, `${current}.complete.enc`, other]
      function list(names: Array<string>) {
        return writeFile(
          fixture.list,
          JSON.stringify({ Contents: names.map((Key) => ({ Key })) })
        )
      }
      await list([...keys, old])
      const failedKey = failure === 'payload' ? old : marker
      await expect(
        run(process.execPath, [SCRIPT, 'prune'], {
          env: { ...env, FAILED_KEY: failedKey }
        })
      ).rejects.toMatchObject({ code: 1 })
      await readFile(join(fixture.store, marker))
      if (failure === 'marker') {
        await expect(readFile(join(fixture.store, old))).rejects.toMatchObject({
          code: 'ENOENT'
        })
        await list(keys)
      } else {
        await readFile(join(fixture.store, old))
      }
      await run(process.execPath, [SCRIPT, 'prune'], { env })
      const remaining = await readdir(join(fixture.store, 'd1/test-db'))
      expect(new Set(remaining)).toEqual(
        new Set(
          [other, current, `${current}.complete.enc`].map((key) =>
            key.split('/').at(-1)
          )
        )
      )
    },
    30_000
  )

  it('deletes both objects for the oldest completed day', async () => {
    const root = await temporaryDirectory('prune-store-')
    const fixture = await fakeAws(root)
    const objects = new Array<{ Key: string; LastModified: string }>()
    for (let offset = 1; offset <= 31; offset += 1) {
      const day = String(offset).padStart(2, '0')
      const createdAt = `2026-08-${day}T02:00:00.000Z`
      const objectKey = `d1/test-db/202608${day}T020000Z.sql.enc`
      const completionKey = `${objectKey}.complete.enc`
      const backup = completed(objectKey, createdAt)
      await put(fixture.store, objectKey, Buffer.from('ciphertext'))
      await put(
        fixture.store,
        completionKey,
        encryptBackup(Buffer.from(JSON.stringify(backup.evidence)), KEY)
      )
      objects.push(
        { Key: objectKey, LastModified: createdAt },
        { Key: completionKey, LastModified: createdAt }
      )
    }
    await writeFile(fixture.list, JSON.stringify({ Contents: objects }))
    const result = await run(process.execPath, [SCRIPT, 'prune'], {
      env: awsEnvironment(fixture)
    })
    expect(result.stdout).toContain('Deleted 1 expired backup(s)')
    const log = await readFile(fixture.log, 'utf8')
    const calls = decodeAwsCalls(log.trim().split('\n'))
    const deleted = calls
      .filter((args) => args[0] === 's3api' && args[1] === 'delete-object')
      .map((args) => args[args.indexOf('--key') + 1])
    expect(deleted).toEqual([
      'd1/test-db/20260801T020000Z.sql.enc',
      'd1/test-db/20260801T020000Z.sql.enc.complete.enc'
    ])
  }, 30_000)
})

describe('isolated restore integration', () => {
  it('does not claim a successful drill if cleanup fails', async () => {
    const root = await temporaryDirectory('drill-cleanup-')
    const encrypted = join(root, 'synthetic.sql.enc')
    await writeFile(
      encrypted,
      encryptBackup(Buffer.from('CREATE TABLE user (id TEXT);'), KEY)
    )
    const fake = join(root, 'wrangler')
    await executable(
      fake,
      `#!/usr/bin/env node
console.log(JSON.stringify([{results:[{tableCount:5,userCount:1,workspaceCount:1,membershipCount:1,sessionCount:1,orphanMembershipCount:0,orphanSessionCount:0}]}]))
`
    )
    const preload = join(root, 'cleanup-failure.mjs')
    await writeFile(
      preload,
      `import fs from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
const remove = fs.rm
fs.rm = (path,options) => String(path).includes('d1-restore-') ? Promise.reject(new Error('cleanup refused')) : remove(path,options)
syncBuiltinESMExports()
`
    )
    await expect(
      run(
        process.execPath,
        ['--import', preload, SCRIPT, 'restore', encrypted, '--drill'],
        {
          env: {
            ...process.env,
            TMPDIR: root,
            BACKUP_ENCRYPTION_KEY: KEY_HEX,
            D1_BACKUP_WRANGLER_BIN: fake
          }
        }
      )
    ).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining('cleanup refused')
    })
  })

  it('restores synthetic SQL and verifies its application rows with Wrangler', async () => {
    const root = await temporaryDirectory('restore-drill-')
    const encrypted = join(root, 'synthetic.sql.enc')
    const sql = [
      ...listMigrations().map((migration) => migration.sql),
      "INSERT INTO user(id,email,name) VALUES ('usr_drill','drill@example.test','Drill');",
      "INSERT INTO workspaces(id,name,slug) VALUES ('wrk_drill','Drill','drill');",
      "INSERT INTO workspace_members(id,userId,workspaceId,role) VALUES ('mem_drill','usr_drill','wrk_drill','owner');",
      "INSERT INTO session(id,userId,token,expiresAt) VALUES ('ses_drill','usr_drill','drill',4102444800);"
    ].join('\n')
    await writeFile(encrypted, encryptBackup(Buffer.from(sql), KEY))
    const temp = join(root, 'restore-work')
    await mkdir(temp)
    const result = await run(
      process.execPath,
      [SCRIPT, 'restore', encrypted, '--drill', '--database=recovery-drill'],
      {
        env: {
          ...process.env,
          BACKUP_ENCRYPTION_KEY: KEY_HEX,
          TMPDIR: temp,
          WRANGLER_LOG_PATH: join(root, 'wrangler.log')
        }
      }
    )
    const leftovers = await readdir(temp)
    expect(leftovers.filter((name) => name.startsWith('d1-restore-'))).toEqual([])
    expect(JSON.parse(result.stdout)).toMatchObject({
      drill: true,
      integrity: 'application_checks_passed',
      userCount: 1,
      workspaceCount: 1,
      membershipCount: 1,
      sessionCount: 1,
      orphanMembershipCount: 0,
      orphanSessionCount: 0,
      isolatedStoreRemoved: true
    })
  }, 30_000)
})
