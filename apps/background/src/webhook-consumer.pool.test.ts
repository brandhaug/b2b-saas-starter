import { captureWorkerLogs } from './test/worker-logs.ts'
import {
  WebhookDeliveryId,
  WebhookEndpointId,
  WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { type WebhookQueueMessage } from '@b2b-saas-starter/capabilities/developer-platform/webhook-publisher'
import { webhookDeadLetterQueueName, webhookQueueName } from '@b2b-saas-starter/infra'
import { type MessageBatchMessage } from 'cloudflare:test'
import { Effect, Schema } from 'effect'
import { Webhook } from 'standardwebhooks'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vite-plus/test'

import { applyPoolMigrations, consume, db, row, rows } from './test-pool.ts'

const WORKSPACE_ID = WorkspaceId.make('ws_pool')
const ENDPOINT_ID = WebhookEndpointId.make('wh_pool')
const ENDPOINT_URL = 'https://receiver.example.test/hook'
const SIGNING_SECRET = 'whsec_cG9vbF90ZXN0X3NlY3JldA=='

/** A `mode: 'json'` text column, parsed; a null column stays null. */
const JsonColumn = Schema.NullOr(Schema.fromJsonString(Schema.Json))
const readJsonColumn = Schema.decodeUnknownSync(JsonColumn)

/** One outbound delivery the consumer dispatched, as the receiver saw it. */
type OutboundDelivery = {
  readonly url: string
  readonly body: string
  readonly headers: Record<string, string>
  readonly redirect: RequestRedirect
}

const outbound: Array<OutboundDelivery> = []

// What the stubbed receiver answers with — or throws on, for a network
// failure. Swapped per test; the fetch stub itself stays one function for
// the whole file, because the isolate's Effect runtime resolves
// `globalThis.fetch` once into its `Fetch` reference (`Context.Reference`
// default) and then keeps using that value, so re-stubbing per test would
// leave the consumer posting through the first test's stub.
type Receiver = (delivery: OutboundDelivery) => Response | Promise<Response>
let answer: Receiver = okAnswer

function okAnswer(): Response {
  return new Response('ok', { status: 200 })
}

function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  return request.text().then((body) => {
    const delivery = {
      url: request.url,
      body,
      headers: Object.fromEntries(request.headers),
      redirect: request.redirect
    }
    outbound.push(delivery)
    // An `answer` that throws rejects this promise — a network failure.
    return answer(delivery)
  })
}

/** Points the stubbed receiver at a new answer. */
function stubReceiver(respond: Receiver): void {
  answer = respond
}

/** Simulates a network failure: the POST never gets a response at all. */
function dropConnection(): void {
  answer = () => {
    throw new Error('pool: connection reset')
  }
}

/** One webhook queue message for the fixture endpoint. */
function webhookMessage(
  id: string,
  attempts = 1
): MessageBatchMessage<WebhookQueueMessage> {
  return {
    id,
    // The platform's message shape carries a plain Date; `DateTime` has no
    // place in a value vitest serializes into the batch.
    // oxlint-disable-next-line effect/noGlobals -- platform message field, not application time
    timestamp: new Date(1000),
    attempts,
    body: {
      deliveryId: WebhookDeliveryId.make(`whd_${id}`),
      endpointId: ENDPOINT_ID,
      workspaceId: WORKSPACE_ID,
      eventType: 'api_token.created',
      payload: { hello: 'world' }
    }
  }
}

/** Persist the producer's pending delivery before the worker receives its message. */
function seedDelivery(messageId: string): Effect.Effect<void> {
  return Effect.promise(() =>
    db()
      .prepare(
        `insert into webhook_deliveries
          (id, endpoint_id, event_type, status, attempts, payload)
         values (?, ?, 'api_token.created', 'pending', 0, '{"hello":"world"}')`
      )
      .bind(WebhookDeliveryId.make(`whd_${messageId}`), ENDPOINT_ID)
      .run()
  ).pipe(Effect.asVoid)
}

/** Clears the tables the consumer writes and reseeds one dispatchable endpoint. */
function seedEndpoint(): Promise<void> {
  return db()
    .batch([
      db().prepare('delete from webhook_deliveries'),
      db().prepare('delete from audit_events'),
      db().prepare('delete from notifications'),
      db().prepare('delete from webhook_endpoints'),
      db().prepare('delete from workspaces'),
      db()
        .prepare('insert into workspaces (id, name, slug) values (?, ?, ?)')
        .bind(WORKSPACE_ID, 'Pool Tests', 'pool-tests'),
      db()
        .prepare(
          `insert into webhook_endpoints
           (id, workspace_id, url, signing_secret, events, created_at)
         values (?, ?, ?, ?, ?, ?)`
        )
        .bind(
          ENDPOINT_ID,
          WORKSPACE_ID,
          ENDPOINT_URL,
          SIGNING_SECRET,
          '["api_token.created"]',
          '2026-09-06T00:00:00.000Z'
        )
    ])
    .then(() => undefined)
}

const realFetch = globalThis.fetch

describe('webhook consumer (workers pool)', () => {
  // The fetch stub goes in before anything can dispatch (the runtime's Fetch
  // reference keeps the first value it resolves), and migrations run once per
  // file (see `applyPoolMigrations`).
  // oxlint-disable-next-line effect/noTestLifecycleHooks -- owns the pool's fetch stub and D1 schema
  beforeAll(() => {
    globalThis.fetch = stubbedFetch
    return applyPoolMigrations()
  })
  // oxlint-disable-next-line effect/noTestLifecycleHooks -- resets D1 and the receiver stub between outcomes
  beforeEach(() => {
    outbound.length = 0
    answer = okAnswer
    return seedEndpoint()
  })
  // oxlint-disable-next-line effect/noTestLifecycleHooks -- restores the isolate's fetch
  afterAll(() => {
    // oxlint-disable-next-line effect/noGlobals -- restores the Workers pool's platform fetch adapter after the stubbed dispatches
    globalThis.fetch = realFetch
  })

  it('acks a successful delivery and records the delivered attempt row', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_ok')
        stubReceiver(okAnswer)
        const result = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_ok')])
        )

        // The runtime explicitly acked the message — per-message, with no
        // batch-level ops riding along.
        expect(result.ackAll).toBe(false)
        expect(result.retryBatch.retry).toBe(false)
        expect(result.explicitAcks).toStrictEqual(['qmsg_ok'])
        expect(result.retryMessages).toStrictEqual([])
        // ...and the acked attempt is the row D1 holds.
        const delivery = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_ok')
          )
        )
        expect(delivery?.endpoint_id).toBe(ENDPOINT_ID)
        expect(delivery?.event_type).toBe('api_token.created')
        expect(delivery?.status).toBe('delivered')
        expect(delivery?.attempts).toBe(1)
        expect(delivery?.response_status).toBe(200)
        expect(delivery?.next_attempt_at).toBeNull()
        expect(readJsonColumn(delivery?.payload)).toEqual({ hello: 'world' })
        // The POST the runtime delivered was the signed one for that row.
        expect(outbound).toHaveLength(1)
        expect(outbound[0]?.url).toBe(ENDPOINT_URL)
        const posted = outbound[0]
        if (!posted) {
          throw new Error('Receiver did not receive the webhook')
        }
        expect(
          new Webhook(SIGNING_SECRET).verify(posted.body, posted.headers)
        ).toMatchObject({
          deliveryId: WebhookDeliveryId.make('whd_qmsg_ok'),
          payload: { hello: 'world' }
        })
        expect(outbound[0]?.headers['webhook-id']).toBe(
          WebhookDeliveryId.make('whd_qmsg_ok')
        )
        expect(outbound[0]?.headers['webhook-signature']).toMatch(
          /^v1,[A-Za-z0-9+/]{43}=$/
        )
        expect(readJsonColumn(delivery?.request_headers)).toMatchObject({
          'webhook-signature': outbound[0]?.headers['webhook-signature']
        })
        expect(
          yield* Effect.promise(() => rows('select * from audit_events'))
        ).toStrictEqual([])
        expect(
          yield* Effect.promise(() => rows('select * from notifications'))
        ).toStrictEqual([])
      })
    ))

  it('settles a queued webhook during suspension and never replays it after recovery', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_suspended')
        yield* Effect.promise(() =>
          db()
            .prepare(
              "update workspaces set suspensionStatus = 'suspended' where id = ?"
            )
            .bind(WORKSPACE_ID)
            .run()
        )
        const suspended = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_suspended')])
        )
        expect(suspended.retryBatch.retry).toBe(false)
        expect(suspended.explicitAcks).toEqual(['qmsg_suspended'])
        expect(suspended.retryMessages).toEqual([])
        expect(outbound).toHaveLength(0)
        const terminal = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_suspended')
          )
        )
        expect(terminal?.status).toBe('failed_permanent')
        const attempt = yield* Effect.promise(() =>
          row(
            'select * from webhook_delivery_attempts where delivery_id = ?',
            WebhookDeliveryId.make('whd_qmsg_suspended')
          )
        )
        expect(attempt?.failure_reason).toBe('workspace_suspended')

        yield* Effect.promise(() =>
          db()
            .prepare("update workspaces set suspensionStatus = 'active' where id = ?")
            .bind(WORKSPACE_ID)
            .run()
        )
        yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_suspended')])
        )
        expect(outbound).toHaveLength(0)
      })
    ))

  it('retries a 5xx with the backoff delay and records the failed attempt', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_retry')
        stubReceiver(() => new Response('boom', { status: 500 }))
        const result = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_retry', 2)])
        )
        // Not acked: the message rides the queue's backoff.
        expect(result.explicitAcks).toStrictEqual([])
        expect(result.retryMessages).toStrictEqual([{ msgId: 'qmsg_retry' }])
        const delivery = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_retry')
          )
        )
        expect(delivery?.status).toBe('failed')
        expect(delivery?.attempts).toBe(2)
        expect(delivery?.response_status).toBe(500)
        expect(delivery?.next_attempt_at).toEqual(expect.any(String))
        // Retryable is not terminal: no audit event yet.
        expect(
          yield* Effect.promise(() => rows('select * from audit_events'))
        ).toStrictEqual([])
      })
    ))

  it('retries a network failure with no response status to record', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_net')
        dropConnection()
        const result = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_net')])
        )
        expect(result.explicitAcks).toStrictEqual([])
        expect(result.retryMessages).toStrictEqual([{ msgId: 'qmsg_net' }])
        const delivery = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_net')
          )
        )
        expect(delivery?.status).toBe('failed')
        expect(delivery?.attempts).toBe(1)
        // No HTTP response happened, so none is persisted.
        expect(delivery?.response_status).toBeNull()
        expect(delivery?.next_attempt_at).toEqual(expect.any(String))
      })
    ))

  it('records a redirect response without delivering to its target', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_redirect')
        stubReceiver(
          () =>
            new Response('moved', {
              status: 307,
              headers: { location: 'https://redirect-target.example.test/hook' }
            })
        )
        const result = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_redirect')])
        )
        expect(result.explicitAcks).toStrictEqual([])
        expect(result.retryMessages).toStrictEqual([{ msgId: 'qmsg_redirect' }])
        expect(outbound).toHaveLength(1)
        expect(outbound[0]).toMatchObject({
          url: ENDPOINT_URL,
          redirect: 'manual'
        })
        const delivery = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_redirect')
          )
        )
        expect(delivery?.status).toBe('failed')
        expect(delivery?.response_status).toBe(307)
        expect(delivery?.response_body).toBe('moved')
      })
    ))

  it('acks a 4xx explicitly and lands the delivery row failed_permanent', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_4xx')
        stubReceiver(() => new Response('not found', { status: 404 }))
        const result = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('qmsg_4xx')])
        )
        // A permanent failure is still an explicit ack — the queue must not
        // redeliver it.
        expect(result.explicitAcks).toStrictEqual(['qmsg_4xx'])
        expect(result.retryMessages).toStrictEqual([])
        const delivery = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_qmsg_4xx')
          )
        )
        expect(delivery?.status).toBe('failed_permanent')
        expect(delivery?.attempts).toBe(1)
        expect(delivery?.response_status).toBe(404)
        expect(delivery?.next_attempt_at).toBeNull()
        // The terminal row batches its audit event with the attempt.
        const audit = yield* Effect.promise(() =>
          rows(
            'select * from audit_events where event_type = ?',
            'webhook.delivery_failed'
          )
        )
        expect(audit).toHaveLength(1)
        expect(audit[0]?.workspace_id).toBe(WORKSPACE_ID)
        expect(audit[0]?.actor_user_id).toBeNull()
        expect(audit[0]?.target_type).toBe('webhook_endpoint')
        expect(audit[0]?.target_id).toBe(ENDPOINT_ID)
        expect(readJsonColumn(audit[0]?.metadata)).toMatchObject({
          deliveryId: WebhookDeliveryId.make('whd_qmsg_4xx'),
          eventType: 'api_token.created',
          queueAttempts: 1
        })
        // And tells the workspace: one broadcast notification.
        const notified = yield* Effect.promise(() =>
          rows('select * from notifications where kind = ?', 'webhook.delivery_failed')
        )
        expect(notified).toHaveLength(1)
        expect(notified[0]?.workspace_id).toBe(WORKSPACE_ID)
        expect(notified[0]?.user_id).toBeNull()
      })
    ))

  it('keeps invalid destinations out of logs and preserves the refusal on the attempt', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('invalid')
        const invalidUrl = 'https://127.0.0.1/private'
        yield* Effect.promise(() =>
          db()
            .prepare('update webhook_endpoints set url = ? where id = ?')
            .bind(invalidUrl, ENDPOINT_ID)
            .run()
        )
        const { events, value, lines } = yield* captureWorkerLogs(
          Effect.promise(() => consume(webhookQueueName, [webhookMessage('invalid')]))
        )
        expect(value.explicitAcks).toEqual(['invalid'])
        expect(events).toContainEqual(
          expect.objectContaining({
            message: 'webhook_delivery',
            annotations: expect.objectContaining({
              outcome: 'failed_permanent',
              skipReason: 'invalid_url'
            })
          })
        )
        expect(lines.join('')).not.toContain(invalidUrl)
        expect(
          yield* Effect.promise(() =>
            row('select failure_reason from webhook_delivery_attempts')
          )
        ).toEqual({ failure_reason: expect.stringMatching(/^Destination refused: .+/) })
      })
    ))

  it('acks a dead letter after recording the terminal dead_lettered row', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- promise-interop port: bridges vitest-plugin createMessageBatch/getQueueResult into Effect
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('qmsg_dead')
        stubReceiver(okAnswer)
        // A message that exhausted the primary queue's retries: the DLQ
        // consumer only records evidence, it never dispatches.
        const result = yield* Effect.promise(() =>
          consume(webhookDeadLetterQueueName, [webhookMessage('qmsg_dead', 7)])
        )
        expect(result.explicitAcks).toStrictEqual(['qmsg_dead'])
        expect(result.retryMessages).toStrictEqual([])
        expect(outbound).toHaveLength(0)
        const terminal = yield* Effect.promise(() =>
          rows('select * from webhook_deliveries where status = ?', 'dead_lettered')
        )
        expect(terminal).toHaveLength(1)
        expect(terminal[0]?.id).toBe(WebhookDeliveryId.make('whd_qmsg_dead'))
        expect(terminal[0]?.endpoint_id).toBe(ENDPOINT_ID)
        expect(terminal[0]?.event_type).toBe('api_token.created')
        expect(terminal[0]?.attempts).toBe(7)
        expect(terminal[0]?.response_status).toBeNull()
        expect(terminal[0]?.next_attempt_at).toBeNull()
        expect(readJsonColumn(terminal[0]?.payload)).toEqual({ hello: 'world' })
        const audit = yield* Effect.promise(() =>
          rows(
            'select * from audit_events where event_type = ?',
            'webhook.delivery_dead_lettered'
          )
        )
        expect(audit).toHaveLength(1)
        expect(audit[0]?.workspace_id).toBe(WORKSPACE_ID)
        expect(audit[0]?.target_id).toBe(ENDPOINT_ID)
        const notified = yield* Effect.promise(() =>
          rows('select * from notifications where kind = ?', 'webhook.delivery_failed')
        )
        expect(notified).toHaveLength(1)
        expect(notified[0]?.workspace_id).toBe(WORKSPACE_ID)
        expect(notified[0]?.user_id).toBeNull()
      })
    ))

  it('preserves failures before success and ignores late duplicate results', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('history')
        stubReceiver(() => new Response('retry later', { status: 503 }))
        yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('history', 1)])
        )
        stubReceiver(okAnswer)
        yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('history', 2)])
        )
        stubReceiver(() => new Response('late failure', { status: 503 }))
        const late = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('history', 1)])
        )
        expect(late.explicitAcks).toEqual(['history'])
        const attempts = yield* Effect.promise(() =>
          rows(
            'select * from webhook_delivery_attempts where delivery_id = ? order by attempts',
            WebhookDeliveryId.make('whd_history')
          )
        )
        expect(attempts).toHaveLength(2)
        expect(attempts[0]?.status).toBe('failed')
        expect(attempts[0]?.response_body).toBe('retry later')
        expect(attempts[0]?.failure_reason).toBe('Receiver returned HTTP 503')
        expect(attempts[0]?.duration_ms).toBeTypeOf('number')
        expect(attempts[1]?.status).toBe('delivered')
        const deadLetter = yield* captureWorkerLogs(
          Effect.promise(() =>
            consume(webhookDeadLetterQueueName, [webhookMessage('history', 1)])
          )
        )
        expect(deadLetter.value.explicitAcks).toEqual(['history'])
        expect(deadLetter.events).toContainEqual(
          expect.objectContaining({
            message: 'webhook_dead_letter',
            annotations: expect.objectContaining({ outcome: 'delivered' })
          })
        )
        const summary = yield* Effect.promise(() =>
          row(
            'select * from webhook_deliveries where id = ?',
            WebhookDeliveryId.make('whd_history')
          )
        )
        expect(summary?.status).toBe('delivered')
        expect(summary?.attempts).toBe(2)
        const endpoint = yield* Effect.promise(() =>
          row(
            'select consecutive_failures from webhook_endpoints where id = ?',
            ENDPOINT_ID
          )
        )
        expect(endpoint?.consecutive_failures).toBe(0)
      })
    ))

  it('retries a failed persistence write without losing the successful batch sibling', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('blocked')
        yield* seedDelivery('sibling')
        yield* Effect.promise(() =>
          db()
            .prepare(`CREATE TRIGGER reject_attempt BEFORE INSERT ON webhook_delivery_attempts
            WHEN NEW.delivery_id = 'whd_blocked'
            BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`)
            .run()
        )
        yield* Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            consume(webhookQueueName, [
              webhookMessage('blocked'),
              webhookMessage('sibling')
            ])
          )
          expect(result.explicitAcks).toEqual(['sibling'])
          expect(result.retryMessages).toEqual([{ msgId: 'blocked' }])
          expect(result.retryBatch.retry).toBe(false)
          expect(
            yield* Effect.promise(() =>
              row(
                'select status from webhook_deliveries where id = ?',
                WebhookDeliveryId.make('whd_blocked')
              )
            )
          ).toEqual({ status: 'pending' })
          expect(
            yield* Effect.promise(() =>
              row(
                'select status from webhook_deliveries where id = ?',
                WebhookDeliveryId.make('whd_sibling')
              )
            )
          ).toEqual({ status: 'delivered' })
        }).pipe(
          Effect.ensuring(
            Effect.promise(() => db().prepare('DROP TRIGGER reject_attempt').run())
          )
        )
        const recovered = yield* Effect.promise(() =>
          consume(webhookQueueName, [webhookMessage('blocked', 2)])
        )
        expect(recovered.explicitAcks).toEqual(['blocked'])
        expect(recovered.retryMessages).toEqual([])
        expect(
          yield* Effect.promise(() =>
            row(
              'select status, attempts from webhook_deliveries where id = ?',
              WebhookDeliveryId.make('whd_blocked')
            )
          )
        ).toEqual({ status: 'delivered', attempts: 2 })
      })
    ))

  it('bounds failed dead-letter writes and recovers atomically without duplicate warnings', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('dlq_recover')
        yield* seedDelivery('dlq_exhaust')
        yield* Effect.promise(() =>
          db()
            .prepare(`CREATE TRIGGER reject_terminal_audit BEFORE INSERT ON audit_events
            WHEN NEW.event_type = 'webhook.delivery_dead_lettered'
            BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END`)
            .run()
        )
        yield* Effect.gen(function* () {
          const first = yield* Effect.promise(() =>
            consume(webhookDeadLetterQueueName, [webhookMessage('dlq_recover', 1)])
          )
          expect(first.explicitAcks).toEqual([])
          expect(first.retryMessages).toEqual([{ msgId: 'dlq_recover' }])
          const { value: last, events } = yield* captureWorkerLogs(
            Effect.promise(() =>
              consume(webhookDeadLetterQueueName, [webhookMessage('dlq_exhaust', 2)])
            )
          )
          expect(events).toContainEqual(
            expect.objectContaining({
              message: 'webhook_dead_letter',
              annotations: expect.objectContaining({
                outcome: 'unrecovered',
                skipReason: 'terminal_write_failed'
              })
            })
          )
          expect(last.explicitAcks).toEqual(['dlq_exhaust'])
          expect(last.retryMessages).toEqual([])
          expect(
            yield* Effect.promise(() => rows('select status from webhook_deliveries'))
          ).toEqual([{ status: 'pending' }, { status: 'pending' }])
          expect(
            yield* Effect.promise(() => rows('select * from webhook_delivery_attempts'))
          ).toEqual([])
          expect(
            yield* Effect.promise(() => rows('select * from audit_events'))
          ).toEqual([])
          expect(
            yield* Effect.promise(() => rows('select * from notifications'))
          ).toEqual([])
        }).pipe(
          Effect.ensuring(
            Effect.promise(() =>
              db().prepare('DROP TRIGGER reject_terminal_audit').run()
            )
          )
        )

        for (const attempts of [2, 2]) {
          const recovered = yield* Effect.promise(() =>
            consume(webhookDeadLetterQueueName, [
              webhookMessage('dlq_recover', attempts)
            ])
          )
          expect(recovered.explicitAcks).toEqual(['dlq_recover'])
          expect(recovered.retryMessages).toEqual([])
        }
        expect(outbound).toHaveLength(0)
        expect(
          yield* Effect.promise(() =>
            row(
              'select status from webhook_deliveries where id = ?',
              WebhookDeliveryId.make('whd_dlq_recover')
            )
          )
        ).toEqual({ status: 'dead_lettered' })
        expect(
          yield* Effect.promise(() => rows('select * from webhook_delivery_attempts'))
        ).toHaveLength(1)
        expect(
          yield* Effect.promise(() =>
            rows(
              "select * from audit_events where event_type = 'webhook.delivery_dead_lettered'"
            )
          )
        ).toHaveLength(1)
        expect(
          yield* Effect.promise(() => rows('select * from notifications'))
        ).toHaveLength(1)
      })
    ))

  it('records one terminal audit and notification for concurrent duplicate processing', () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
    Effect.runPromise(
      Effect.gen(function* () {
        yield* seedDelivery('duplicate')
        const responses = Promise.withResolvers<undefined>()
        stubReceiver(() => {
          if (outbound.length === 2) {
            responses.resolve(undefined)
          }
          return responses.promise.then(() => new Response('rejected', { status: 400 }))
        })
        const results = yield* Effect.promise(() => {
          function dispatch() {
            return consume(webhookQueueName, [webhookMessage('duplicate', 1)]).finally(
              () => responses.resolve(undefined)
            )
          }
          return Promise.all([dispatch(), dispatch()])
        }).pipe(Effect.ensuring(Effect.sync(() => responses.resolve(undefined))))
        expect(outbound).toHaveLength(2)
        for (const result of results) {
          expect(result.explicitAcks).toEqual(['duplicate'])
          expect(result.retryMessages).toEqual([])
        }
        expect(
          yield* Effect.promise(() =>
            rows(
              'select * from webhook_delivery_attempts where delivery_id = ?',
              WebhookDeliveryId.make('whd_duplicate')
            )
          )
        ).toHaveLength(1)
        expect(
          yield* Effect.promise(() =>
            rows(
              'select * from audit_events where event_type = ?',
              'webhook.delivery_failed'
            )
          )
        ).toHaveLength(1)
        expect(
          yield* Effect.promise(() =>
            rows(
              'select * from notifications where kind = ?',
              'webhook.delivery_failed'
            )
          )
        ).toHaveLength(1)
        const endpoint = yield* Effect.promise(() =>
          row(
            'select consecutive_failures from webhook_endpoints where id = ?',
            ENDPOINT_ID
          )
        )
        expect(endpoint?.consecutive_failures).toBe(1)
      })
    ))
})
