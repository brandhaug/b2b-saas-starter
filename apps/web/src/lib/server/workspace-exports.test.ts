// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { exportQueueMessages } from '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { fixtureAuthModule } from '@/test/fixture-session'
import { requestWorkspaceExportHandler } from './workspace-exports.effects'
import type * as AuthModule from './auth'

/**
 * The export request through its handler, against the seeded D1: `usr_demo`
 * owns `starter-lab`, `usr_ops` is its admin, `usr_dev` a plain member — the statement is
 * owner-only. Plain `it`: `@effect/vitest`'s TestClock would date the
 * export in 1970.
 */
const actor = vi.hoisted(() => ({ userId: 'usr_demo' }))

vi.mock('./auth', async (importOriginal) =>
  fixtureAuthModule(await importOriginal<typeof AuthModule>(), actor)
)

describe('requestWorkspaceExportHandler', () => {
  beforeEach(() => {
    actor.userId = 'usr_demo'
  })

  it('lets an owner request an export', async () => {
    const requested = await requestWorkspaceExportHandler({
      workspaceSlug: 'starter-lab'
    })
    expect(requested.status).toBe('pending')
    expect(exportQueueMessages.map((message) => message.exportId)).toEqual([
      requested.id
    ])
  })

  it('refuses an admin — the statement is owner-only', async () => {
    actor.userId = 'usr_ops'
    await expect(
      requestWorkspaceExportHandler({ workspaceSlug: 'starter-lab' })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })

  it('refuses a member', async () => {
    actor.userId = 'usr_dev'
    await expect(
      requestWorkspaceExportHandler({ workspaceSlug: 'starter-lab' })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })
})
