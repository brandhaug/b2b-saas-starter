import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vite-plus/test'
import { listMigrations } from '../packages/db/src/migrations-fs.ts'

import {
  buildRecoverySecuritySql,
  type SecurityEvidenceBundle
} from './recovery-security.ts'

const run = promisify(execFile)
const ROOT = join(import.meta.dirname, '..')
const CONFIG = join(ROOT, 'packages', 'db', 'wrangler.jsonc')

const bundle: SecurityEvidenceBundle = {
  version: 1,
  coverageStart: '2026-09-01T00:00:00.000Z',
  coverageEnd: '2026-09-08T00:00:00.000Z',
  gaps: [],
  records: [
    {
      id: 'sec_1',
      kind: 'workspace_access_removed',
      subjectId: "usr_'quoted",
      workspaceId: WorkspaceId.make('wrk_1'),
      occurredAt: '2026-09-07T12:00:00.000Z'
    },
    {
      id: 'sec_2',
      kind: 'account_deleted',
      subjectId: 'usr_deleted',
      workspaceId: null,
      occurredAt: '2026-09-07T13:00:00.000Z'
    }
  ]
}

describe('recovery security sanitation', () => {
  it.each([null, WorkspaceId.make(''), WorkspaceId.make('  ')])(
    'rejects missing workspace target %s',
    (workspaceId) => {
      expect(() =>
        buildRecoverySecuritySql(
          {
            ...bundle,
            records: [
              {
                id: 'missing-target',
                kind: 'workspace_access_removed',
                workspaceId,
                subjectId: 'member',
                occurredAt: '2026-09-07T12:00:00Z'
              }
            ]
          },
          bundle.coverageStart,
          bundle.coverageEnd
        )
      ).toThrow(/workspace/)
    }
  )

  it('resolves the remote name before applying sanitation and surfaces execution failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'recovery-cli-'))
    const bin = join(root, 'packages/db/node_modules/.bin')
    try {
      await mkdir(bin, { recursive: true })
      await mkdir(join(root, 'scripts'))
      await mkdir(join(root, 'packages/db/scripts'))
      await symlink(
        join(ROOT, 'packages/db/node_modules/@b2b-saas-starter'),
        join(root, 'packages/db/node_modules/@b2b-saas-starter'),
        'dir'
      )
      await symlink(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir')
      for (const file of [
        'scripts/recovery-security.ts',
        'packages/db/scripts/wrangler-d1.ts'
      ]) {
        await copyFile(join(ROOT, file), join(root, file))
      }
      await writeFile(join(root, 'package.json'), '{"type":"module"}')
      await writeFile(join(root, 'evidence.json'), JSON.stringify(bundle))
      await writeFile(
        join(bin, 'wrangler'),
        `#!/usr/bin/env node
const [, ,command,action,target,...args] = process.argv
if(command!=='d1') process.exit(2)
if(action==='list') console.log(JSON.stringify([{name:'b2b-saas-starter',uuid:'remote-uuid'}]))
else if(action==='execute' && target==='remote-uuid' && args.includes('--remote') && args.some(arg=>arg.startsWith('--file='))) {
  console.log('resolved remote-uuid')
  process.exit(7)
} else process.exit(3)
`,
        { mode: 0o700 }
      )
      await expect(
        run(
          process.execPath,
          [
            'scripts/recovery-security.ts',
            'apply',
            '--evidence=evidence.json',
            `--restore-point=${bundle.coverageStart}`,
            `--freeze-time=${bundle.coverageEnd}`,
            '--database=b2b-saas-starter',
            '--confirm-target=fixture/b2b-saas-starter'
          ],
          {
            cwd: root,
            env: { PATH: process.env.PATH, CLOUDFLARE_ACCOUNT_ID: 'fixture' }
          }
        )
      ).rejects.toMatchObject({
        stdout: expect.stringContaining('resolved remote-uuid'),
        stderr: expect.stringContaining('exit 7')
      })
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reconstructs deleted conversation addresses before restored objects can serve content', () => {
    const sql = buildRecoverySecuritySql(
      {
        ...bundle,
        records: [
          {
            id: 'sec_conversation',
            kind: 'assistant_conversation_deleted',
            subjectId: 'conversation',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('creator'),
            occurredAt: '2026-09-07T12:00:00.000Z'
          }
        ]
      },
      '2026-09-07T00:00:00.000Z',
      '2026-09-07T23:00:00.000Z'
    )
    expect(sql).toContain('DELETE FROM assistant_session_authority')
    expect(sql).toContain('DELETE FROM personal_data_exports')
    expect(sql).toContain('INSERT INTO assistant_conversations')
    expect(sql).toContain("'conversation', 'workspace', 'creator'")
    expect(sql).toContain('cleaned_at = NULL')
  })

  it('requires an explicit local persistence path', async () => {
    await expect(
      run(
        'node',
        [
          'scripts/recovery-security.ts',
          'apply',
          '--evidence=missing.json',
          '--restore-point=2026-09-07T00:00:00Z',
          '--freeze-time=2026-09-07T23:00:00Z',
          '--database=recovery-drill',
          '--local'
        ],
        { cwd: ROOT }
      )
    ).rejects.toThrow(/persist-to/)
  })

  it('requires an account identity before remote target confirmation', async () => {
    const environment = { ...process.env }
    Reflect.deleteProperty(environment, 'CLOUDFLARE_ACCOUNT_ID')
    await expect(
      run(
        'node',
        [
          'scripts/recovery-security.ts',
          'apply',
          '--evidence=missing.json',
          '--restore-point=2026-09-07T00:00:00Z',
          '--freeze-time=2026-09-07T23:00:00Z',
          '--database=recovery-drill',
          '--confirm-target=/recovery-drill'
        ],
        { cwd: ROOT, env: environment }
      )
    ).rejects.toThrow(/CLOUDFLARE_ACCOUNT_ID/)
  })

  // Failure modes: restored owner/admin authority survives, a later grant
  // cancels a restriction, expired bans self-clear, replay is not idempotent,
  // or evidence outside the selected window changes an unrelated account.
  it('replays admin restrictions and non-expiring recovery bans on isolated D1 through the CLI', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'recovery-security-test-'))
    const persist = join(directory, 'd1')
    const seed = join(directory, 'seed.sql')
    const evidence = join(directory, 'evidence.json')
    const environment = {
      ...process.env,
      WRANGLER_LOG_PATH: join(directory, 'wrangler.log')
    }
    try {
      const schema = listMigrations()
        .flatMap(({ sql }) => sql.split('--> statement-breakpoint'))
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0)
        .join(';\n')
      await writeFile(
        seed,
        `${schema};
        INSERT INTO user (id,email,name,role,banExpires) VALUES
          ('usr_keep','keep@example.com','Keep','admin',1),
          ('usr_admin','admin@example.com','Admin','admin',1),
          ('usr_banned','banned@example.com','Banned','user',1),
          ('usr_credential','credential@example.com','Credential','user',1),
          ('usr_deleted','deleted@example.com','Deleted','user',1);
        INSERT INTO workspaces (id,slug,name) VALUES ('wrk_restore','restore','Restore');
        INSERT INTO workspaces (id,slug,name) VALUES ('wrk_deleted_account','deleted-account','Deleted account');
        INSERT INTO workspace_members (id,workspaceId,userId,role) VALUES ('mem_deleted','wrk_deleted_account','usr_deleted','owner');
        INSERT INTO oauth_client (id,clientId,userId,redirectUris) VALUES ('client_deleted','client-deleted','usr_deleted','[]');
        INSERT INTO audit_events (id,workspace_id,actor_user_id,actor_type,event_type,target_type,target_id,metadata,created_at) VALUES ('audit_deleted','wrk_restore','usr_deleted','user','workspace.renamed','workspace','wrk_restore','{}','2026-09-01T00:00:00Z');
        INSERT INTO api_tokens (id,workspace_id,name,token_prefix,token_hash,scopes,created_by_user_id,created_at) VALUES ('token_deleted','wrk_restore','Token','prefix','hash','["read"]','usr_deleted','2026-09-01T00:00:00Z');
        INSERT INTO workspace_members (id,workspaceId,userId,role) VALUES ('mem_restore','wrk_restore','usr_admin','owner');
        INSERT INTO assistant_conversations(id,workspace_id,creator_user_id,created_at,deleted_at,cleaned_at,policy_revision) VALUES
          ('cleaned','wrk_restore','usr_keep','2026-09-02','2026-09-07T12:00:00Z','2026-09-07T14:00:00Z',4),
          ('active','wrk_restore','usr_keep','2026-09-02',NULL,NULL,4);
        INSERT INTO session (id,expiresAt,token,userId) VALUES ('ses_restore',4102444800,'restore-token','usr_keep');`
      )
      await run(
        'pnpm',
        [
          'exec',
          'wrangler',
          'd1',
          'execute',
          'DB',
          '--local',
          `--config=${CONFIG}`,
          `--persist-to=${persist}`,
          `--file=${seed}`
        ],
        { cwd: ROOT, env: environment }
      )
      const replayBundle: SecurityEvidenceBundle = {
        ...bundle,
        records: [
          ...bundle.records,
          {
            id: 'ban',
            kind: 'account_banned',
            subjectId: 'usr_banned',
            workspaceId: null,
            occurredAt: '2026-09-07T12:00:00Z'
          },
          {
            id: 'demote',
            kind: 'system_role_changed',
            subjectId: 'usr_admin',
            workspaceId: null,
            occurredAt: '2026-09-07T12:00:00Z'
          },
          {
            id: 'promote',
            kind: 'system_role_changed',
            subjectId: 'usr_admin',
            workspaceId: null,
            occurredAt: '2026-09-07T13:00:00Z'
          },
          {
            id: 'workspace-demote',
            kind: 'workspace_access_removed',
            subjectId: 'usr_admin',
            workspaceId: WorkspaceId.make('wrk_restore'),
            occurredAt: '2026-09-07T12:00:00Z'
          },
          {
            id: 'workspace-promote',
            kind: 'workspace_access_removed',
            subjectId: 'usr_admin',
            workspaceId: WorkspaceId.make('wrk_restore'),
            occurredAt: '2026-09-07T13:00:00Z'
          },
          {
            id: 'credential',
            kind: 'credential_changed',
            subjectId: 'usr_credential',
            workspaceId: null,
            occurredAt: '2026-09-07T12:00:00Z'
          },
          {
            id: 'revoked',
            kind: 'sessions_revoked',
            subjectId: 'usr_keep',
            workspaceId: null,
            occurredAt: '2026-09-07T12:00:00Z'
          },
          ...['active', 'cleaned', 'missing'].map((subjectId) => ({
            id: subjectId,
            kind: 'assistant_conversation_deleted' as const,
            subjectId,
            creatorUserId: UserId.make('usr_keep'),
            workspaceId: WorkspaceId.make('wrk_restore'),
            occurredAt: '2026-09-07T12:00:00Z'
          })),
          {
            id: 'outside-window',
            kind: 'account_banned',
            subjectId: 'usr_keep',
            workspaceId: null,
            occurredAt: '2026-09-07T23:30:00Z'
          }
        ]
      }
      await writeFile(evidence, JSON.stringify(replayBundle))
      function apply() {
        return run(
          'node',
          [
            'scripts/recovery-security.ts',
            'apply',
            `--evidence=${evidence}`,
            '--restore-point=2026-09-07T00:00:00Z',
            '--freeze-time=2026-09-07T23:00:00Z',
            '--database=recovery-drill',
            `--persist-to=${persist}`,
            '--local'
          ],
          { cwd: ROOT, env: environment }
        )
      }
      await apply()
      await apply()
      const result = await run(
        'pnpm',
        [
          'exec',
          'wrangler',
          'd1',
          'execute',
          'DB',
          '--local',
          `--config=${CONFIG}`,
          `--persist-to=${persist}`,
          `--command=SELECT
            (SELECT COUNT(*) FROM assistant_conversations WHERE deleted_at IS NOT NULL AND ((id='cleaned' AND policy_revision=4 AND cleaned_at IS NOT NULL) OR (id='active' AND policy_revision=5 AND cleaned_at IS NULL) OR (id='missing' AND policy_revision=0))) AS tombstones,
            (SELECT COUNT(*) FROM session) AS sessions,
            (SELECT COUNT(*) FROM user WHERE id = 'usr_deleted') AS deleted_accounts,
            (SELECT COUNT(*) FROM workspace_deletion_fences) AS remaining_fences,
            (SELECT COUNT(*) FROM oauth_client WHERE id = 'client_deleted' AND userId IS NULL) AS detached_clients,
            (SELECT COUNT(*) FROM user WHERE id = 'usr_keep' AND role = 'admin' AND COALESCE(banned, 0) = 0) AS untouched,
            (SELECT COUNT(*) FROM workspace_members WHERE id = 'mem_restore') AS restored_memberships,
            (SELECT COUNT(*) FROM user WHERE id = 'usr_admin' AND role = 'user') AS demoted,
            (SELECT COUNT(*) FROM user WHERE id = 'usr_banned' AND banned = 1 AND banExpires IS NULL AND banReason = 'recovery_ban_replay') AS banned,
            (SELECT COUNT(*) FROM user WHERE id = 'usr_credential' AND banned = 1 AND banExpires IS NULL) AS credential_blocked`
        ],
        { cwd: ROOT, env: environment }
      )
      expect(result.stdout).toContain('"tombstones": 3')
      expect(result.stdout).toContain('"sessions": 0')
      expect(result.stdout).toContain('"deleted_accounts": 0')
      expect(result.stdout).toContain('"remaining_fences": 0')
      expect(result.stdout).toContain('"detached_clients": 1')
      expect(result.stdout).toContain('"untouched": 1')
      expect(result.stdout).toContain('"restored_memberships": 0')
      expect(result.stdout).toContain('"demoted": 1')
      expect(result.stdout).toContain('"banned": 1')
      expect(result.stdout).toContain('"credential_blocked": 1')
      await writeFile(
        evidence,
        JSON.stringify({
          ...replayBundle,
          gaps: [
            {
              evidenceId: 'gap',
              kind: 'account_banned',
              subjectId: 'usr_keep',
              workspaceId: null
            }
          ]
        })
      )
      await apply()
      const gapResult = await run(
        'pnpm',
        [
          'exec',
          'wrangler',
          'd1',
          'execute',
          'DB',
          '--local',
          `--config=${CONFIG}`,
          `--persist-to=${persist}`,
          "--command=SELECT COUNT(*) AS blocked FROM user WHERE banned = 1 AND banExpires IS NULL AND banReason = 'recovery_evidence_gap'"
        ],
        { cwd: ROOT, env: environment }
      )
      expect(gapResult.stdout).toContain('"blocked": 4')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('invalidates restored authorization state and reapplies later access deletion', () => {
    const sql = buildRecoverySecuritySql(
      bundle,
      '2026-09-07T00:00:00.000Z',
      '2026-09-07T23:00:00.000Z'
    )
    expect(sql).toContain('DELETE FROM session')
    expect(sql).toContain('DELETE FROM oauth_consent')
    expect(sql).toContain("status = 'failed_permanent'")
    expect(sql).toContain("userId = 'usr_''quoted'")
    expect(sql).toContain("DELETE FROM user WHERE id = 'usr_deleted'")
  })

  it('fails closed across an evidence gap', () => {
    const sql = buildRecoverySecuritySql(
      {
        ...bundle,
        gaps: [
          { evidenceId: 'gap_1', kind: 'unknown', subjectId: '*', workspaceId: null }
        ]
      },
      '2026-09-07T00:00:00.000Z',
      '2026-09-07T23:00:00.000Z'
    )
    expect(sql).toContain("banReason = 'recovery_evidence_gap'")
    expect(sql).toContain(
      "UPDATE api_tokens SET revoked_at = '2026-09-07T23:00:00.000Z' WHERE revoked_at IS NULL"
    )
    expect(sql).toContain('DELETE FROM account')
  })

  it('rejects evidence that does not cover the restore point', () => {
    expect(() =>
      buildRecoverySecuritySql(
        bundle,
        '2026-08-01T00:00:00.000Z',
        '2026-09-07T23:00:00.000Z'
      )
    ).toThrow(/does not cover/)
  })

  it('rejects inverted windows and record timestamps outside declared coverage', () => {
    expect(() =>
      buildRecoverySecuritySql(
        bundle,
        '2026-09-07T23:00:00.000Z',
        '2026-09-07T00:00:00.000Z'
      )
    ).toThrow(/does not cover/)
    expect(() =>
      buildRecoverySecuritySql(
        {
          ...bundle,
          records: [
            {
              id: 'sec_invalid_time',
              kind: 'workspace_access_removed',
              subjectId: 'usr_invalid_time',
              workspaceId: WorkspaceId.make('wrk_1'),
              occurredAt: 'not-a-timestamp'
            }
          ]
        },
        '2026-09-07T00:00:00.000Z',
        '2026-09-07T23:00:00.000Z'
      )
    ).toThrow(/falls outside coverage/)
  })
})
