import { ApiTokenId, UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { expect, layer } from '@effect/vitest'
import { Deferred, Effect, Fiber, Layer, Result, Schema } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { WebhookEndpoints } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import {
  WebhookPublisher,
  publishWebhookEventWith,
  type WebhookPayload,
  type WebhookQueueBinding,
  type WebhookQueueMessage
} from '@b2b-saas-starter/capabilities/developer-platform/webhook-publisher'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import { AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { envelope, queued, twoWorkspaces } from './test/isolation.ts'
import { deliverWebhook, recordDeadLetter } from './webhook-consumer.ts'
import { WebhookDeliveries } from '@b2b-saas-starter/capabilities/developer-platform/webhook-deliveries'

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))
const suspensionActions: ReadonlyArray<'suspend' | 'unsuspend'> = [
  'suspend',
  'unsuspend'
]

function queuePorts(batch?: {
  readonly started: () => void
  readonly confirmation: Effect.Effect<void, Error>
}) {
  const webhooks: Array<WebhookQueueMessage> = []
  const failures = { batch: false }
  const webhookQueue: WebhookQueueBinding = {
    send: (message) => {
      webhooks.push(message)
      return Promise.resolve()
    },
    sendBatch: (messages) => {
      webhooks.push(...Array.from(messages, ({ body }) => body))
      if (batch) {
        batch.started()
        // oxlint-disable-next-line starter/no-run-promise-in-tests -- queue binding promise port awaits the test-controlled confirmation
        return Effect.runPromise(batch.confirmation)
      }
      if (failures.batch) {
        return Promise.reject(new Error('test queue confirmation outage'))
      }
      return Promise.resolve()
    }
  }
  return {
    webhooks,
    failures,
    bindings: { webhookQueue },
    env: { WEBHOOK_QUEUE: webhookQueue }
  }
}

function receiver() {
  const requests: Array<{ url: string; body: Schema.Json }> = []
  const response = { status: 200 }
  const http = Layer.succeed(HttpClient.HttpClient)(
    HttpClient.make((request) => {
      if (request.body._tag !== 'Uint8Array') {
        return Effect.die('expected a serialized webhook request')
      }
      requests.push({
        url: request.url,
        body: decodeJson(new TextDecoder().decode(request.body.body))
      })
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response('', { status: response.status })
        )
      )
    })
  )
  return { requests, response, http }
}

function publishWebhook(
  workspace: { readonly slug: string; readonly userId: UserId },
  ports: ReturnType<typeof queuePorts>
) {
  return inWorkspace(
    workspace.slug,
    Effect.gen(function* () {
      const endpoints = yield* WebhookEndpoints
      yield* endpoints.create({
        url: `https://example.com/${workspace.slug}`,
        events: ['api_token.created']
      })
      const publisher = yield* WebhookPublisher
      yield* publisher.publish({
        eventType: 'api_token.created',
        payload: tokenPayload(workspace.slug)
      })
      return queued(ports.webhooks, ports.webhooks.length - 1)
    }),
    { userId: workspace.userId },
    ports.bindings
  )
}

function tokenPayload(marker: string): WebhookPayload['api_token.created'] {
  return {
    id: ApiTokenId.make(`tok_${marker}`),
    name: marker,
    prefix: ApiTokenId.make(`tok_${marker}`),
    scopes: ['read'],
    lastUsedAt: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    expiresAt: null,
    replacedByTokenId: null
  }
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'queued Workspace isolation',
  (it) => {
    it.effect(
      'enqueue rejection leaves owned replayable evidence and suppresses delayed accepted messages',
      () =>
        Effect.gen(function* () {
          const { a, b } = yield* twoWorkspaces('enqueue-failed')
          const ports = queuePorts()
          const sink = receiver()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          const messageB = yield* publishWebhook(b, ports)
          ports.failures.batch = true
          const endpoint = yield* inWorkspace(
            a.slug,
            Effect.gen(function* () {
              const endpoints = yield* WebhookEndpoints
              const created = yield* endpoints.create({
                url: 'https://example.com/enqueue-failed-a',
                events: ['api_token.created']
              })
              const publisher = yield* WebhookPublisher
              yield* publishWebhookEventWith(publisher, {
                eventType: 'api_token.created',
                payload: tokenPayload('enqueue-failed-a')
              })
              return created.endpoint
            }),
            { userId: UserId.make(a.userId) },
            ports.bindings
          )
          const failed = queued(ports.webhooks, 1)
          const replayed = yield* inWorkspace(
            a.slug,
            Effect.gen(function* () {
              const deliveryLog = yield* WebhookDeliveries
              expect(
                yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })
              ).toMatchObject([
                {
                  id: failed.deliveryId,
                  status: 'failed_permanent',
                  attempts: 0,
                  payload: tokenPayload('enqueue-failed-a')
                }
              ])
              expect(
                yield* deliveryLog.listDeliveryAttempts({
                  deliveryId: failed.deliveryId
                })
              ).toMatchObject([
                {
                  phase: 'terminal',
                  attempts: 0,
                  failureReason:
                    'Queue enqueue confirmation failed; acceptance is unknown'
                }
              ])
              const audit = yield* AuditEventLog
              const events = (yield* audit.list({
                eventType: 'webhook.delivery_failed'
              })).items
              expect(events).toHaveLength(1)
              expect(yield* audit.get(queued(events).id)).toMatchObject({
                targetId: endpoint.id,
                metadata: {}
              })
              return yield* deliveryLog.replayDelivery({
                deliveryId: failed.deliveryId
              })
            }),
            { userId: UserId.make(a.userId) },
            ports.bindings
          )
          yield* inWorkspace(
            b.slug,
            Effect.gen(function* () {
              const deliveryLog = yield* WebhookDeliveries
              const foreign = yield* Effect.result(
                deliveryLog.replayDelivery({ deliveryId: failed.deliveryId })
              )
              expect(Result.isFailure(foreign)).toBe(true)
              expect(
                yield* deliveryLog.listDeliveries({ endpointId: messageB.endpointId })
              ).toMatchObject([
                {
                  id: messageB.deliveryId,
                  status: 'pending',
                  payload: tokenPayload('enqueue-failed-b')
                }
              ])
            }),
            { userId: UserId.make(b.userId) },
            ports.bindings
          )
          expect(
            yield* deliverWebhook(envelope(failed), env).pipe(Effect.provide(sink.http))
          ).toBe('ack')
          expect(sink.requests).toEqual([])
          const replay = queued(ports.webhooks, 2)
          expect(replay.deliveryId).toBe(replayed.deliveryId)
          expect(replay.deliveryId).not.toBe(failed.deliveryId)
          expect(
            yield* deliverWebhook(envelope(replay), env).pipe(Effect.provide(sink.http))
          ).toBe('ack')
          expect(sink.requests).toMatchObject([
            {
              url: endpoint.url,
              body: {
                deliveryId: replay.deliveryId,
                payload: tokenPayload('enqueue-failed-a')
              }
            }
          ])
        })
    )

    it.effect(
      'enqueue confirmation failure preserves deliveries already advanced by partial batch acceptance',
      () =>
        Effect.gen(function* () {
          const { a } = yield* twoWorkspaces('enqueue-partial')
          const started = yield* Deferred.make<undefined>()
          const confirmation = yield* Deferred.make<undefined, Error>()
          const ports = queuePorts({
            started: () => {
              Deferred.doneUnsafe(started, Effect.undefined)
            },
            confirmation: Deferred.await(confirmation)
          })
          const sink = receiver()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          yield* inWorkspace(
            a.slug,
            Effect.gen(function* () {
              const endpoints = yield* WebhookEndpoints
              for (const suffix of ['retry', 'delivered', 'pending']) {
                yield* endpoints.create({
                  url: `https://example.com/partial-${suffix}`,
                  events: ['api_token.created']
                })
              }
            }),
            { userId: UserId.make(a.userId) },
            ports.bindings
          )
          const publishing = yield* inWorkspace(
            a.slug,
            Effect.gen(function* () {
              const publisher = yield* WebhookPublisher
              yield* publishWebhookEventWith(publisher, {
                eventType: 'api_token.created',
                payload: tokenPayload('enqueue-partial-a')
              })
            }),
            { userId: UserId.make(a.userId) },
            ports.bindings
          ).pipe(Effect.forkChild)
          yield* Deferred.await(started)
          const retried = queued(ports.webhooks, 0)
          const delivered = queued(ports.webhooks, 1)
          const pending = queued(ports.webhooks, 2)
          sink.response.status = 503
          expect(
            yield* deliverWebhook(envelope(retried), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('retry')
          sink.response.status = 200
          expect(
            yield* deliverWebhook(envelope(delivered), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('ack')
          yield* Deferred.fail(
            confirmation,
            new Error('batch acceptance could not be confirmed')
          )
          yield* Fiber.join(publishing)
          yield* inWorkspace(
            a.slug,
            Effect.gen(function* () {
              const deliveryLog = yield* WebhookDeliveries
              for (const { message, status, attempts } of [
                { message: retried, status: 'failed', attempts: 1 },
                { message: delivered, status: 'delivered', attempts: 1 },
                { message: pending, status: 'failed_permanent', attempts: 0 }
              ]) {
                expect(
                  yield* deliveryLog.listDeliveries({ endpointId: message.endpointId })
                ).toMatchObject([
                  {
                    id: message.deliveryId,
                    status,
                    attempts,
                    payload: tokenPayload('enqueue-partial-a')
                  }
                ])
                expect(
                  yield* deliveryLog.listDeliveryAttempts({
                    deliveryId: message.deliveryId
                  })
                ).toHaveLength(1)
              }
              const audit = yield* AuditEventLog
              const events = (yield* audit.list({
                eventType: 'webhook.delivery_failed'
              })).items
              expect(events).toHaveLength(1)
              expect(yield* audit.get(queued(events).id)).toMatchObject({
                targetId: pending.endpointId,
                metadata: {}
              })
            }),
            { userId: UserId.make(a.userId) },
            ports.bindings
          )
          expect(
            yield* deliverWebhook(envelope(retried, 2), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('ack')
          expect(
            yield* deliverWebhook(envelope(delivered), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('ack')
          expect(
            yield* deliverWebhook(envelope(pending), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('ack')
          expect(sink.requests).toHaveLength(3)
        })
    )

    it.effect('fan-out dispatches only the persisted Workspace payload', () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoWorkspaces('fanout')
        const ports = queuePorts()
        const sink = receiver()
        const DB = yield* TestD1
        const env = { DB, ...ports.env }
        const messageA = yield* publishWebhook(a, ports)
        const messageB = yield* publishWebhook(b, ports)
        const forged = {
          ...messageA,
          endpointId: messageB.endpointId,
          workspaceId: b.id
        }
        expect(
          yield* deliverWebhook(envelope(forged), env).pipe(Effect.provide(sink.http))
        ).toBe('ack')
        expect(sink.requests).toEqual([])
        const tamperedPayload = {
          ...messageB,
          payload: messageA.payload,
          eventType: 'foreign.event'
        }
        expect(
          yield* deliverWebhook(envelope(tamperedPayload), env).pipe(
            Effect.provide(sink.http)
          )
        ).toBe('ack')
        expect(
          yield* deliverWebhook(envelope(messageA), env).pipe(Effect.provide(sink.http))
        ).toBe('ack')
        expect(sink.requests).toEqual([
          {
            url: 'https://example.com/fanout-b',
            body: {
              deliveryId: messageB.deliveryId,
              eventType: 'api_token.created',
              payload: tokenPayload('fanout-b')
            }
          },
          {
            url: 'https://example.com/fanout-a',
            body: {
              deliveryId: messageA.deliveryId,
              eventType: 'api_token.created',
              payload: tokenPayload('fanout-a')
            }
          }
        ])
        for (const { workspace, message } of [
          { workspace: a, message: messageA },
          { workspace: b, message: messageB }
        ]) {
          const deliveries = yield* inWorkspace(
            workspace.slug,
            Effect.flatMap(WebhookDeliveries, (endpoints) =>
              endpoints.listDeliveries({ endpointId: message.endpointId })
            ),
            { userId: UserId.make(workspace.userId) },
            ports.bindings
          )
          expect(deliveries).toMatchObject([
            {
              id: message.deliveryId,
              status: 'delivered',
              payload: tokenPayload(workspace.slug)
            }
          ])
        }
      })
    )

    it.effect('retries, dead letters and replay retain delivery ownership', () =>
      Effect.gen(function* () {
        const { a, b } = yield* twoWorkspaces('retry')
        const ports = queuePorts()
        const sink = receiver()
        const DB = yield* TestD1
        const env = { DB, ...ports.env }
        const messageA = yield* publishWebhook(a, ports)
        const messageB = yield* publishWebhook(b, ports)
        sink.response.status = 503
        expect(
          yield* deliverWebhook(envelope(messageA), env).pipe(Effect.provide(sink.http))
        ).toBe('retry')
        const foreign = {
          ...messageA,
          endpointId: messageB.endpointId,
          workspaceId: b.id
        }
        expect(
          yield* deliverWebhook(envelope(foreign, 2), env).pipe(
            Effect.provide(sink.http)
          )
        ).toBe('ack')
        expect(yield* recordDeadLetter(envelope(foreign, 6), env)).toBe('ack')
        expect(
          yield* recordDeadLetter(
            envelope(
              {
                ...messageB,
                deliveryId: 'unknown-delivery',
                payload: messageA.payload
              },
              6
            ),
            env
          )
        ).toBe('ack')
        const beforeB = yield* inWorkspace(
          b.slug,
          Effect.flatMap(WebhookDeliveries, (endpoints) =>
            endpoints.listDeliveries({ endpointId: messageB.endpointId })
          ),
          { userId: UserId.make(b.userId) },
          ports.bindings
        )
        expect(beforeB).toMatchObject([
          {
            id: messageB.deliveryId,
            status: 'pending',
            attempts: 0,
            payload: tokenPayload('retry-b')
          }
        ])
        expect(beforeB).toHaveLength(1)
        expect(sink.requests).toHaveLength(1)

        expect(
          yield* recordDeadLetter(
            envelope(
              { ...messageA, payload: messageB.payload, eventType: 'foreign.event' },
              6
            ),
            env
          )
        ).toBe('ack')
        const replayed = yield* inWorkspace(
          a.slug,
          Effect.gen(function* () {
            const deliveryLog = yield* WebhookDeliveries
            const history = yield* deliveryLog.listDeliveries({
              endpointId: messageA.endpointId
            })
            expect(history).toMatchObject([
              {
                id: messageA.deliveryId,
                status: 'dead_lettered',
                eventType: 'api_token.created',
                payload: tokenPayload('retry-a')
              }
            ])
            return yield* deliveryLog.replayDelivery({
              deliveryId: messageA.deliveryId
            })
          }),
          { userId: UserId.make(a.userId) },
          ports.bindings
        )
        const replay = queued(ports.webhooks, 2)
        expect(replayed.deliveryId).toBe(replay.deliveryId)
        expect(replay.deliveryId).not.toBe(messageA.deliveryId)
        sink.response.status = 200
        expect(
          yield* deliverWebhook(envelope(replay), env).pipe(Effect.provide(sink.http))
        ).toBe('ack')
        expect(
          yield* deliverWebhook(envelope(messageB), env).pipe(Effect.provide(sink.http))
        ).toBe('ack')
        expect(sink.requests.map((request) => request.body)).toEqual([
          {
            deliveryId: messageA.deliveryId,
            eventType: 'api_token.created',
            payload: tokenPayload('retry-a')
          },
          {
            deliveryId: replay.deliveryId,
            eventType: 'api_token.created',
            payload: tokenPayload('retry-a')
          },
          {
            deliveryId: messageB.deliveryId,
            eventType: 'api_token.created',
            payload: tokenPayload('retry-b')
          }
        ])
      })
    )

    it.effect(
      'suspension and endpoint disablement stop queued deliveries after recovery',
      () =>
        Effect.gen(function* () {
          const { a, b } = yield* twoWorkspaces('suppress')
          const ports = queuePorts()
          const sink = receiver()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          const messageA = yield* publishWebhook(a, ports)
          const messageB = yield* publishWebhook(b, ports)
          for (const action of suspensionActions) {
            yield* inWorkspace(
              a.slug,
              Effect.flatMap(WorkspaceSuspensionService, (suspension) =>
                suspension.transition({
                  workspaceId: WorkspaceId.make(a.id),
                  action,
                  actor: { userId: UserId.make('usr_sysadmin') },
                  internalReason: 'Isolation test',
                  customerExplanation: 'Test workspace paused'
                })
              ),
              undefined,
              ports.bindings
            )
            expect(
              yield* deliverWebhook(envelope(messageA), env).pipe(
                Effect.provide(sink.http)
              )
            ).toBe('ack')
          }
          for (const enabled of [false, true]) {
            yield* inWorkspace(
              b.slug,
              Effect.flatMap(WebhookEndpoints, (endpoints) =>
                endpoints.update({ endpointId: messageB.endpointId, enabled })
              ),
              { userId: UserId.make(b.userId) },
              ports.bindings
            )
            expect(
              yield* deliverWebhook(envelope(messageB), env).pipe(
                Effect.provide(sink.http)
              )
            ).toBe('ack')
          }
          expect(sink.requests).toEqual([])
          const testSend = yield* inWorkspace(
            b.slug,
            Effect.flatMap(WebhookEndpoints, (endpoints) =>
              endpoints.sendTestEvent({ endpointId: messageB.endpointId })
            ),
            { userId: UserId.make(b.userId) },
            ports.bindings
          )
          expect(testSend.deliveryId).toBe(queued(ports.webhooks, 2).deliveryId)
          expect(
            yield* deliverWebhook(envelope(queued(ports.webhooks, 2)), env).pipe(
              Effect.provide(sink.http)
            )
          ).toBe('ack')
          expect(sink.requests).toHaveLength(1)
          expect(sink.requests[0]?.url).toBe('https://example.com/suppress-b')
        })
    )
  }
)
