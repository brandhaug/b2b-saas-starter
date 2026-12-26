import { WebhookDeliveryId } from '@b2b-saas-starter/db/ids'
// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { insertUser } from '@/test/seeded-worker-env'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { fixtureSession } from '@/test/fixture-session'
import {
  loadFailedDeliveriesHandler,
  replayFailedDeliveryHandler
} from './admin.effects'
import { replayWebhookDeliveryHandler } from './webhooks.effects'
import type * as AuthModule from './auth'
import * as capabilities from '../capabilities'
import { webRuntime } from '../observability'
import { withPresentation } from './i18n-context'

type AdminTestActor = {
  userId: string
  role: string
  impersonatedBy: string | null
  signedIn: boolean
}
const actor = vi.hoisted((): AdminTestActor => ({
  userId: 'usr_global_admin',
  role: 'admin',
  impersonatedBy: null,
  signedIn: true
}))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>()
  return {
    ...original,
    requireRequestSession: async () => {
      if (!actor.signedIn) {
        throw new original.UnauthorizedError()
      }
      const session = fixtureSession(actor)
      return { ...session, user: { ...session.user, role: actor.role } }
    }
  }
})

// Replay writes an audit row naming its actor, so the admin has to exist.
beforeAll(() => insertUser('usr_global_admin', 'admin'))

describe('admin failed deliveries boundary', () => {
  beforeEach(() => {
    actor.userId = 'usr_global_admin'
    actor.role = 'admin'
    actor.impersonatedBy = null
    actor.signedIn = true
  })

  // A global delivery filter must use the same safe refusal as workspace audit.
  it('maps a skipped last-attempt day to an allowlisted UI error', async () => {
    await expect(
      withPresentation(
        { timeZone: 'Pacific/Apia', authenticated: true, needsTimeZone: false },
        () =>
          loadFailedDeliveriesHandler({
            view: {
              match: 'all',
              filters: [
                { field: 'lastAttemptAt', operator: 'is', value: '2011-12-30' }
              ],
              sorts: []
            }
          })
      )
    ).rejects.toMatchObject({
      name: 'UiError',
      code: 'invalid_calendar_day',
      details: {}
    })
  })

  it('lets a system admin with no workspace membership read and replay globally', async () => {
    const page = await loadFailedDeliveriesHandler({})
    expect(page.items.map((row) => row.status)).toEqual([
      'dead_lettered',
      'failed_permanent'
    ])
    expect(
      await replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered')
      })
    ).toMatchObject({ status: 'queued' })
    // The same identity still has no workspace membership.
    await expect(
      replayWebhookDeliveryHandler({
        workspaceSlug: 'starter-lab',
        deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered')
      })
    ).rejects.toMatchObject({ isNotFound: true })
  })

  it.each(['user', 'owner'])(
    'denies direct calls by a non-system-admin with role %s',
    async (role) => {
      actor.role = role
      const reads = vi.spyOn(capabilities, 'runCapabilities')
      const effects = vi.spyOn(webRuntime, 'runPromise')
      reads.mockClear()
      effects.mockClear()
      await expect(loadFailedDeliveriesHandler({})).rejects.toMatchObject({
        name: 'UnauthorizedError'
      })
      await expect(
        replayFailedDeliveryHandler({
          deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered')
        })
      ).rejects.toMatchObject({ name: 'UnauthorizedError' })
      expect(reads).not.toHaveBeenCalled()
      expect(effects).not.toHaveBeenCalled()
      reads.mockRestore()
      effects.mockRestore()
    }
  )

  it('fails closed without a session', async () => {
    actor.signedIn = false
    await expect(loadFailedDeliveriesHandler({})).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
    await expect(
      replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered')
      })
    ).rejects.toMatchObject({ name: 'UnauthorizedError' })
  })

  it('refuses replay while impersonating even if the effective account is admin', async () => {
    actor.impersonatedBy = 'usr_other_admin'
    await expect(
      replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered')
      })
    ).rejects.toMatchObject({ name: 'ImpersonationStateError' })
  })

  it('returns safe inline guidance for disabled, missing and nonterminal sources', async () => {
    expect(
      await replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('whd_seed_perm_failed')
      })
    ).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('could not be replayed')
    })
    expect(
      await replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('missing')
      })
    ).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('could not be replayed')
    })
    expect(
      await replayFailedDeliveryHandler({
        deliveryId: WebhookDeliveryId.make('whd_seed_failed')
      })
    ).toMatchObject({
      status: 'refused',
      reason: expect.stringContaining('could not be replayed')
    })
  })
})
