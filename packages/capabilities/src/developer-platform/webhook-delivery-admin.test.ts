import {
  UserId,
  WebhookDeliveryId,
  WebhookEndpointId,
  WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { describe, expect, it, layer } from '@effect/vitest'
import { Effect } from 'effect'
import { eq } from 'drizzle-orm'
import { Database } from '@b2b-saas-starter/db/service'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import {
  webhookDeliveries,
  webhookEndpoints
} from '@b2b-saas-starter/db/schema/developer-platform'
import { TestDatabase, LIVE_SUITE_TIMEOUT } from '../testing/live-harness.ts'
import { makeLiveCapabilitiesLayer } from '../layers.ts'
import { WEBHOOK_FAILURE_AUTO_DISABLE_AT } from './webhook-delivery-plan.ts'
import { planAdminReplay, WebhookDeliveryAdmin } from './webhook-delivery-admin.ts'
import { failureTag } from '../internal/failure-tag.ts'
import { type WebhookQueueMessage } from './webhook-publisher.ts'
import {
  adminDeliveryFixtures,
  webhookDeliveryAdminContract
} from './webhook-delivery-admin.contract.ts'

import { deliveryViewEndpoints } from './webhook-delivery-view.contract.ts'

describe('admin replay payload evidence', () => {
  const source = {
    id: WebhookDeliveryId.make('whd_payload'),
    endpointId: WebhookEndpointId.make('wh_admin_a'),
    workspaceId: WorkspaceId.make('wrk_live'),
    enabled: true,
    eventType: 'demo.event',
    status: 'dead_lettered',
    payload: undefined
  } satisfies Parameters<typeof planAdminReplay>[0]

  it.effect('refuses absent evidence rather than fabricating a payload', () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.exit(
        planAdminReplay(source, UserId.make('usr_sysadmin'))
      )
      expect(failureTag(outcome)).toBe('WebhookDispatchRejected')
    })
  )

  it.effect('preserves JSON null as a valid payload', () =>
    Effect.gen(function* () {
      const replay = yield* planAdminReplay(
        { ...source, payload: null },
        UserId.make('usr_sysadmin')
      )
      expect(replay.plan.payload).toBe(null)
    })
  )
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'Live admin webhooks without WorkspaceContext',
  // oxlint-disable-next-line no-shadow -- the Effect layer supplies its own fixture-bound test API
  (it) => {
    it.effect(
      'pages globally, preserves replay evidence, and attributes the audit to a nonmember admin',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          // The attempt-history contract covers the full ladder. Start the
          // replay target one failure below automatic disablement.
          for (const endpoint of deliveryViewEndpoints) {
            let consecutiveFailures = 0
            if (endpoint.id === WebhookEndpointId.make('wh_admin_b')) {
              consecutiveFailures = WEBHOOK_FAILURE_AUTO_DISABLE_AT - 1
            }
            yield* db.insert(webhookEndpoints).values({
              ...endpoint,
              consecutiveFailures,
              signingSecret: 'whsec_admin_test',
              createdAt: '2026-09-01T00:00:00.000Z'
            })
          }
          yield* db.insert(webhookDeliveries).values(adminDeliveryFixtures)
          const messages: Array<WebhookQueueMessage> = []
          const replay = yield* webhookDeliveryAdminContract.pipe(
            Effect.provide(
              makeLiveCapabilitiesLayer({
                webhookQueue: {
                  send: (message) => {
                    messages.push(message)
                    return Promise.resolve()
                  },
                  sendBatch: () => Promise.resolve()
                }
              })
            )
          )
          expect(messages).toHaveLength(1)
          expect(messages).toMatchObject([
            {
              deliveryId: replay.deliveryId,
              workspaceId: WorkspaceId.make('wrk_live'),
              endpointId: WebhookEndpointId.make('wh_admin_a'),
              eventType: 'demo.event',
              payload: { nested: { original: ['verbatim', 42] } }
            }
          ])
          const copies = yield* db
            .select()
            .from(webhookDeliveries)
            .where(eq(webhookDeliveries.id, replay.deliveryId))
          expect(copies[0]).toMatchObject({
            status: 'pending',
            attempts: 0,
            replayedFrom: WebhookDeliveryId.make('whd_admin_z'),
            payload: { nested: { original: ['verbatim', 42] } },
            requestHeaders: null,
            responseBody: null
          })
          const audits = yield* db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.eventType, 'webhook.delivery_replayed'))
          expect(audits).toHaveLength(1)
          expect(audits[0]).toMatchObject({
            actorUserId: UserId.make('usr_sysadmin'),
            actorType: 'user',
            workspaceId: WorkspaceId.make('wrk_live'),
            metadata: {
              scope: 'system_admin',
              replayedFrom: WebhookDeliveryId.make('whd_admin_z'),
              deliveryId: replay.deliveryId
            }
          })
          // Deleting an endpoint cascades its history. A stale admin page must
          // refuse replay, not create another copy or enqueue to the gone target.
          yield* db
            .delete(webhookEndpoints)
            .where(eq(webhookEndpoints.id, WebhookEndpointId.make('wh_admin_a')))
          const gone = yield* Effect.exit(
            Effect.flatMap(WebhookDeliveryAdmin, (webhooks) =>
              webhooks.replayDeliveryAsAdmin({
                deliveryId: WebhookDeliveryId.make('whd_admin_z'),
                actorUserId: UserId.make('usr_sysadmin')
              })
            ).pipe(Effect.provide(makeLiveCapabilitiesLayer()))
          )
          expect(failureTag(gone)).toBe('WebhookDispatchRejected')
          const after = yield* db
            .select()
            .from(auditEvents)
            .where(eq(auditEvents.eventType, 'webhook.delivery_replayed'))
          expect(after).toHaveLength(1)
        })
    )

    it.effect('reports queue failure without losing the audited pending copy', () =>
      Effect.gen(function* () {
        const db = yield* Database
        yield* db.insert(webhookEndpoints).values({
          id: WebhookEndpointId.make('wh_outage'),
          workspaceId: WorkspaceId.make('wrk_live'),
          url: 'https://example.com/outage',
          signingSecret: 'whsec_test',
          enabled: true,
          events: [],
          createdAt: '2026-09-01T00:00:00.000Z'
        })
        yield* db.insert(webhookDeliveries).values({
          id: WebhookDeliveryId.make('whd_outage'),
          endpointId: WebhookEndpointId.make('wh_outage'),
          eventType: 'demo.event',
          status: 'dead_lettered',
          attempts: 6,
          payload: { outage: true }
        })
        const outcome = yield* Effect.exit(
          Effect.flatMap(WebhookDeliveryAdmin, (webhooks) =>
            webhooks.replayDeliveryAsAdmin({
              deliveryId: WebhookDeliveryId.make('whd_outage'),
              actorUserId: UserId.make('usr_sysadmin')
            })
          ).pipe(
            Effect.provide(
              makeLiveCapabilitiesLayer({
                webhookQueue: {
                  send: () => Promise.reject(new Error('queue unavailable')),
                  sendBatch: () => Promise.resolve()
                }
              })
            )
          )
        )
        expect(failureTag(outcome)).toBe('CapabilityUnavailable')
        const copies = yield* db
          .select()
          .from(webhookDeliveries)
          .where(
            eq(webhookDeliveries.replayedFrom, WebhookDeliveryId.make('whd_outage'))
          )
        expect(copies).toHaveLength(1)
        expect(copies[0]).toMatchObject({
          status: 'pending',
          attempts: 0,
          payload: { outage: true }
        })
        const audits = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.targetId, WebhookEndpointId.make('wh_outage')))
        expect(audits).toHaveLength(1)
        expect(audits[0]).toMatchObject({
          actorUserId: UserId.make('usr_sysadmin'),
          actorType: 'user',
          eventType: 'webhook.delivery_replayed'
        })
      })
    )
  }
)
