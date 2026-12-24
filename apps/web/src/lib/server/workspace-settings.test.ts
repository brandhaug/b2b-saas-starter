// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { executeSql } from '@/test/seeded-worker-env'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { fixtureAuthModule } from '@/test/fixture-session'
import { loadWorkspaceSettingsHandler } from './workspace-settings.effects'
import type * as AuthModule from './auth'

/**
 * The loader through its handler: the session gate is answered by the mock
 * with the fixture identity under test, and the rest is the real path over
 * the seeded D1.
 * `usr_demo` owns `starter-lab`, `usr_dev` is a plain member, `usr_ops` is
 * its admin — which is what makes the payloads comparable.
 */
const actor = vi.hoisted(() => ({ userId: 'usr_demo' }))

vi.mock('./auth', async (importOriginal) =>
  fixtureAuthModule(await importOriginal<typeof AuthModule>(), actor)
)

// The rows the payload rules below are about, which the seed does not carry.
beforeAll(async () => {
  // #region feature:workspace-exports
  await executeSql(
    `INSERT INTO workspace_exports
      (id, workspace_id, requested_by_user_id, status, object_key, size_bytes, download_secret, created_at, completed_at, expires_at)
    VALUES ('exp_ready', 'wrk_starter', 'usr_demo', 'ready', 'exports/exp_ready.json', 1, 'fixture-download-value',
      '2026-05-16T07:30:00.000Z', '2026-05-16T07:30:05.000Z', '2099-01-01T00:00:00.000Z')`
  )
  // #endregion feature:workspace-exports
  await executeSql(
    `INSERT INTO notifications (id, workspace_id, user_id, title, message, created_at)
    VALUES ('not_for_member', 'wrk_starter', 'usr_dev', 'Addressed to one member', 'Only usr_dev reads this.', '2026-05-15T13:00:00.000Z')`
  )
})

describe('loadWorkspaceSettingsHandler', () => {
  beforeEach(() => {
    actor.userId = 'usr_demo'
  })

  it('names the workspace and badges unread for an owner', async () => {
    const payload = await loadWorkspaceSettingsHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'owner' })
    expect(payload.workspaceName).toBe('Starter Lab')
    // The fixture's four unread workspace-wide notices; the notice
    // addressed to `usr_dev` is not theirs.
    expect(payload.unreadCount).toBe(4)
    // The SSO segment carries the disabled seeded example connection, and no
    // secret: the sanitized DTO is all there is (ADR 0069).
    expect(payload.ssoConnections).toHaveLength(1)
    expect(payload.ssoConnections?.[0]).toMatchObject({
      id: 'sso_example_oidc',
      protocol: 'oidc',
      enabled: false,
      domain: 'acme-corp.example'
    })
    expect(JSON.stringify(payload.ssoConnections)).not.toContain('secret')
    // #region feature:workspace-exports
    // The export segment: available, with the finished export
    // ready, without issuing a download credential on a settings read.
    expect(payload.exports?.availability).toEqual({ available: true })
    const fixture = payload.exports?.exports.find((row) => row.id === 'exp_ready')
    expect(fixture?.status).toBe('ready')
    expect(fixture).not.toHaveProperty('downloadUrl')
    expect(JSON.stringify(payload.exports)).not.toContain('fixture-download-value')
    // #endregion feature:workspace-exports
  })

  it('gives a member the same settings payload — the page reads only identity', async () => {
    // Settings carries the workspace's name and nothing permission-shaped:
    // the roster and invitations moved to the members page, so there is no
    // soft segment left to withhold and the payloads converge.
    actor.userId = 'usr_dev'
    const payload = await loadWorkspaceSettingsHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'member' })
    expect(payload.workspaceName).toBe('Starter Lab')
    // The four workspace-wide notices plus the one addressed to
    // this member.
    expect(payload.unreadCount).toBe(5)
    // SSO connections are security posture: the member's payload carries no
    // connection list at all, not an empty one.
    expect(payload.ssoConnections).toBeNull()
    // #region feature:workspace-exports
    // The export segment is owner-only: denied by the matrix server-side, so
    // it never reaches the serialized loader payload at all.
    expect(payload.exports).toBeNull()
    // #endregion feature:workspace-exports
  })

  // #region feature:workspace-exports
  it('withholds the export segment from an admin — it is owner-only', async () => {
    actor.userId = 'usr_ops'
    const payload = await loadWorkspaceSettingsHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'admin' })
    expect(payload.exports).toBeNull()
  })
  // #endregion feature:workspace-exports
})
