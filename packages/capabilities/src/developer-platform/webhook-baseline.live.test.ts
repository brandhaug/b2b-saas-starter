import { UserId, WebhookEndpointId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Array as Arr, Effect, Layer, Schema } from 'effect'
import { expect, layer } from '@effect/vitest'
import { eq } from 'drizzle-orm'
import { Database, batch as executeBatch, RawD1 } from '@b2b-saas-starter/db/service'
import {
  webhookEndpoints,
  webhookDeliveries
} from '@b2b-saas-starter/db/schema/developer-platform'
import { WebhookEndpoints } from './webhook-endpoints.ts'
import { ApiTokenRegistry } from './api-token-registry.ts'
import {
  LiveWebhookPublisher,
  WebhookPublisher,
  type WebhookPayload,
  type WebhookQueueMessage
} from './webhook-publisher.ts'
import { LiveAuditEventLog } from '../governance/audit-event-log.live.ts'
import { WorkspaceMembership } from '../governance/workspace-membership.ts'
import {
  fakeMemberBinding,
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { WebhookDeliveries } from './webhook-deliveries.ts'

const encodeBatch = Schema.encodeSync(Schema.fromJsonString(Schema.Json))
const fanoutFixture = Effect.fn('WebhookTest.fanoutFixture')(function* (
  eventType: string,
  count: number,
  rejectBatch?: number
) {
  const db = yield* Database
  const workspaceId = WorkspaceId.make('wrk_other')
  const endpoints = Array.from({ length: count }, (_, index) => ({
    id: WebhookEndpointId.make(`wh_${eventType}_${index}`),
    workspaceId,
    url: `https://example.com/${eventType}/${index}`,
    enabled: true,
    events: [eventType],
    signingSecret: 'whsec_fanout',
    createdAt: '2026-09-01T00:00:00.000Z'
  }))
  yield* executeBatch(
    Arr.chunksOf(endpoints, 8).map((chunk) => db.insert(webhookEndpoints).values(chunk))
  )
  const batches: Array<Array<WebhookQueueMessage>> = []
  const publisher = yield* Effect.service(WebhookPublisher).pipe(
    Effect.provide(
      LiveWebhookPublisher({
        send: () => Promise.resolve(),
        sendBatch: (messages) => {
          batches.push(Array.from(messages, ({ body }) => body))
          if (batches.length === rejectBatch) {
            return Promise.reject(new Error('queue unavailable'))
          }
          return Promise.resolve()
        }
      }).pipe(Layer.provide(LiveAuditEventLog))
    )
  )
  return { batches, publisher, endpoints, workspaceId }
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('publisher', (it) => {
  it.effect('token creation retains granted scopes without publishing the secret', () =>
    Effect.gen(function* () {
      const messages: Array<WebhookQueueMessage> = []
      const created = yield* inWorkspace(
        'dev-contract-lab',
        Effect.gen(function* () {
          const endpoints = yield* WebhookEndpoints
          yield* endpoints.create({
            url: 'https://example.com/token-hook',
            events: ['api_token.created']
          })
          const tokens = yield* ApiTokenRegistry
          return yield* tokens.create({ name: 'Read integration', scopes: ['read'] })
        }),
        { userId: UserId.make('usr_owner') },
        {
          webhookQueue: {
            send: (message) => {
              messages.push(message)
              return Promise.resolve()
            },
            sendBatch: (batch) => {
              for (const message of batch) {
                messages.push(message.body)
              }
              return Promise.resolve()
            }
          }
        }
      )
      const { token: secret, ...publicToken } = created
      expect(messages).toHaveLength(1)
      expect(messages[0]?.payload).toEqual(publicToken)
      expect(messages[0]?.payload).toMatchObject({ scopes: ['read'] })
      expect(messages[0]?.payload).not.toHaveProperty('token', secret)
    })
  )

  it.effect('scopes fan-out and persists only the allowlisted payload', () =>
    Effect.gen(function* () {
      const db = yield* Database
      yield* db
        .update(webhookEndpoints)
        .set({ events: ['workspace_member.added'] })
        .where(eq(webhookEndpoints.id, WebhookEndpointId.make('wh_live')))
      const messages: Array<{ body: WebhookQueueMessage }> = []
      const publisher = yield* Effect.service(WebhookPublisher).pipe(
        Effect.provide(
          LiveWebhookPublisher({
            send: () => Promise.resolve(),
            sendBatch: (batch) => {
              for (const message of batch) {
                messages.push(message)
              }
              return Promise.resolve()
            }
          }).pipe(Layer.provide(LiveAuditEventLog))
        )
      )
      const memberPayload: WebhookPayload['workspace_member.added'] = {
        userId: UserId.make('usr_joiner'),
        role: 'member'
      }
      const payloadWithPrivateFields = {
        ...memberPayload,
        email: 'secret@webhook.test',
        signingSecret: 'never-send'
      }
      yield* publisher.publishForWorkspace(WorkspaceId.make('wrk_live'), {
        eventType: 'workspace_member.added',
        payload: payloadWithPrivateFields
      })
      yield* publisher.publishForWorkspace(WorkspaceId.make('wrk_other'), {
        eventType: 'workspace_member.added',
        payload: { userId: UserId.make('usr_other'), role: 'member' }
      })
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatchObject({
        body: {
          workspaceId: 'wrk_live',
          endpointId: WebhookEndpointId.make('wh_live'),
          eventType: 'workspace_member.added',
          payload: { userId: 'usr_joiner', role: 'member' }
        }
      })
      expect(messages[0]?.body.payload).toEqual(memberPayload)
      const rows = yield* inWorkspace(
        'live-lab',
        Effect.flatMap(WebhookDeliveries, (endpoints) =>
          endpoints.listDeliveries({ endpointId: WebhookEndpointId.make('wh_live') })
        )
      )
      const deliveries = rows.filter(
        (delivery) => delivery.eventType === 'workspace_member.added'
      )
      expect(deliveries).toHaveLength(1)
      expect(deliveries[0]?.payload).toEqual({
        userId: 'usr_joiner',
        role: 'member'
      })
    })
  )

  it.effect(
    'reserves all 101 deliveries atomically and settles only the unconfirmed queue batch',
    () =>
      Effect.gen(function* () {
        const db = yield* Database
        const d1 = yield* RawD1
        const eventType = 'billing.plan_changed'
        const { batches, publisher, workspaceId } = yield* fanoutFixture(
          eventType,
          101,
          2
        )
        const publish = publisher.publishForWorkspace(workspaceId, {
          eventType,
          payload: { planId: 'team', previousPlanId: 'free' }
        })
        const rows = db
          .select()
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.eventType, eventType))
        yield* Effect.promise(() =>
          d1
            .prepare(
              "CREATE TRIGGER reject_late_reservation BEFORE INSERT ON webhook_deliveries WHEN (SELECT count(*) FROM webhook_deliveries WHERE event_type='billing.plan_changed')>=8 BEGIN SELECT RAISE(ABORT,'late reservation'); END"
            )
            .run()
        )
        expect((yield* publish.pipe(Effect.flip))._tag).toBe('CapabilityUnavailable')
        expect(yield* rows).toHaveLength(0)
        expect(batches).toEqual([])
        yield* Effect.promise(() =>
          d1.prepare('DROP TRIGGER reject_late_reservation').run()
        )
        expect((yield* publish.pipe(Effect.flip))._tag).toBe('CapabilityUnavailable')
        expect(batches.map((messages) => messages.length)).toEqual([100, 1])
        expect(new Set(batches.flat().map((message) => message.deliveryId)).size).toBe(
          101
        )
        const reserved = yield* rows
        expect(reserved).toHaveLength(101)
        expect(reserved.filter((row) => row.status === 'pending')).toHaveLength(100)
        expect(
          reserved
            .filter((row) => row.status === 'failed_permanent')
            .map((row) => row.id)
        ).toEqual([batches[1]?.[0]?.deliveryId])
      })
  )

  it.effect(
    'bounds queue bytes as well as count for large multibyte subscriptions',
    () =>
      Effect.gen(function* () {
        const eventType = 'webhook_endpoint.created'
        const { batches, publisher, workspaceId, endpoints } = yield* fanoutFixture(
          eventType,
          16
        )
        yield* publisher.publishForWorkspace(workspaceId, {
          eventType,
          payload: {
            id: WebhookEndpointId.make('wh_large'),
            enabled: true,
            successRate: 1,
            url: 'https://example.com/new',
            events: Array.from({ length: 100 }, (_, i) => String(i).padEnd(128, '界'))
          }
        })
        expect(
          batches
            .flat()
            .map((m) => m.endpointId)
            .toSorted()
        ).toEqual(endpoints.map((e) => e.id).toSorted())
        for (const batch of batches) {
          expect(
            new TextEncoder().encode(encodeBatch(batch)).byteLength + 100 * batch.length
          ).toBeLessThanOrEqual(256_000)
        }
      })
  )

  it.effect('publishes a Live membership mutation through the queue', () =>
    Effect.gen(function* () {
      const db = yield* Database
      yield* db.insert(webhookEndpoints).values({
        id: WebhookEndpointId.make('wh_member_baseline'),
        workspaceId: WorkspaceId.make('wrk_member_contract'),
        url: 'https://example.com/member-hook',
        signingSecret: 'whsec_member_test',
        enabled: true,
        events: ['workspace_member.role_changed'],
        createdAt: '2026-09-01T00:00:00.000Z'
      })
      const messages: Array<unknown> = []
      const { binding } = fakeMemberBinding(db)
      yield* inWorkspace(
        'member-contract-lab',
        Effect.gen(function* () {
          const membership = yield* WorkspaceMembership
          yield* membership.changeRole({
            userId: UserId.make('usr_mover'),
            role: 'admin'
          })
        }),
        { userId: UserId.make('usr_owner') },
        {
          memberBinding: binding,
          webhookQueue: {
            send: (message) => {
              messages.push(message)
              return Promise.resolve()
            },
            sendBatch: (batch) => {
              for (const message of batch) {
                messages.push(message)
              }
              return Promise.resolve()
            }
          }
        }
      )
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatchObject({
        body: {
          workspaceId: 'wrk_member_contract',
          eventType: 'workspace_member.role_changed',
          payload: { userId: 'usr_mover', role: 'admin' }
        }
      })
    })
  )
})
