// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
// oxlint-disable-next-line import/no-unassigned-import -- Binds the seeded D1 the handlers read.
import '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it } from 'vite-plus/test'

import { actor } from '@/test/handler-session'
import { loadWorkspaceDashboardHandler } from './workspace-dashboard.effects'

/**
 * The loader through its handler, against the seeded D1: the session gate
 * is answered by the mock with the fixture identity under test. `usr_demo`
 * owns `starter-lab`, `usr_dev` is a plain member of it.
 */

describe('loadWorkspaceDashboardHandler', () => {
  beforeEach(() => {
    actor.userId = 'usr_demo'
  })

  it('gives an owner the webhook delivery segment', async () => {
    const payload = await loadWorkspaceDashboardHandler({
      workspaceSlug: 'starter-lab'
    })
    expect(payload.viewer).toEqual({ role: 'owner' })
    expect(payload.webhooks?.length).toBeGreaterThan(0)
    expect(payload.progress.steps).toContainEqual({
      id: 'create_api_token',
      complete: true
    })
    expect(payload.progress.steps).toContainEqual({
      id: 'add_webhook_endpoint',
      complete: true
    })
    expect(payload.auditEvents?.length).toBeLessThanOrEqual(5)
    // The frame's unread count, the same read every workspace page badges.
    expect(payload.unreadCount).toBe(4)
  })

  it('withholds webhook delivery from a member, who holds no webhook:list', async () => {
    actor.userId = 'usr_dev'
    const payload = await loadWorkspaceDashboardHandler({
      workspaceSlug: 'starter-lab'
    })
    expect(payload.viewer).toEqual({ role: 'member' })
    expect(payload.webhooks).toBeNull()
    expect(payload.apiTokens).toBeNull()
    const steps = payload.progress.steps.map(({ id }) => id)
    expect(steps).not.toContain('create_api_token')
    expect(steps).not.toContain('add_webhook_endpoint')
    // The rest of the dashboard is notification:read, which a member holds.
    expect(payload.notifications.length).toBeGreaterThan(0)
  })
})
