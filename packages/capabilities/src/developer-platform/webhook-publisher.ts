import { narrowFailure } from '@b2b-saas-starter/failure/narrowing'
import {
  ApiTokenId,
  UserId,
  WebhookDeliveryId,
  WebhookEndpointId,
  WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { newCapabilityId } from '../internal/ids.ts'
import { annotateWideEvent, currentTraceparent } from '@b2b-saas-starter/logger'
import { pendingDeliveryStatus } from './webhook-delivery-plan.ts'
import { D1_BOUND_PARAMETER_LIMIT } from '../internal/d1-id-list.ts'
import { batch, Database, RawD1 } from '@b2b-saas-starter/db/service'
import {
  webhookDeliveries,
  webhookEndpoints
} from '@b2b-saas-starter/db/schema/developer-platform'
import { Array as Arr, Context, Effect, Layer, Result, Schema } from 'effect'
import { and, eq } from 'drizzle-orm'
import {
  CapabilityUnavailable,
  orUnavailable,
  tryPromiseOrUnavailable
} from '@b2b-saas-starter/failure/capability'
import { bestEffort } from '../internal/best-effort.ts'
import {
  makeQueuePublisher,
  type QueueSendBinding
} from '../internal/queue-publisher.ts'
import { withTraceparent } from '../internal/traceparent.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import { type WebhookEventType } from './webhook-events.ts'
import { type AuditEventLog } from '../governance/audit-event-log.ts'
import { makeLiveWebhookEnqueueFailure } from './webhook-enqueue-failure.live.ts'

/**
 * Message enqueued per endpoint. The queue consumer in `apps/background`
 * imports this schema, so producer and consumer share one wire shape.
 * `workspaceId` is stamped from the producing request's `WorkspaceContext`
 * and re-verified by `WebhookDispatch.getDispatchTarget` before the
 * endpoint's signing secret is released to the consumer.
 */
export const WebhookQueueMessage = Schema.Struct({
  endpointId: WebhookEndpointId,
  workspaceId: WorkspaceId,
  eventType: Schema.String,
  /** Stable across queue retries and transfer to the dead-letter queue. */
  deliveryId: WebhookDeliveryId,
  // Deliberately an unchecked string, with no W3C pattern. A failed decode at
  // the consumer's queue boundary is treated as a malformed message and acked,
  // so a strict check here would turn a cosmetic trace defect into a silently
  // dropped webhook. The consumer's decoder (`parentSpanFromHeaders`) already
  // ignores a value it cannot parse and starts its own trace instead.
  traceparent: Schema.optionalKey(Schema.String),
  payload: Schema.Json
})
export type WebhookQueueMessage = typeof WebhookQueueMessage.Type

type QueueEntry = {
  readonly body: WebhookQueueMessage
  readonly contentType: 'json'
}

/**
 * Structural subset of Cloudflare's `Queue` binding so this package does not
 * depend on `@cloudflare/workers-types`.
 *
 * Resolving to `void`: the real binding resolves a `QueueSendResponse`, but this
 * package neither reads it nor wants it in the port's contract — enqueueing
 * either happened or rejected, and that is the whole signal the publisher acts
 * on. No worker env types its queue as workers-types' `Queue`; they all declare
 * this port, so nothing is assigned across the two shapes.
 */
export type WebhookQueueBinding = QueueSendBinding<WebhookQueueMessage> & {
  readonly sendBatch: (messages: Iterable<QueueEntry>) => Promise<void>
}

const nullableString = Schema.NullOr(Schema.String)
const workspaceRole = Schema.Literals(['owner', 'admin', 'member'])
export const WebhookEventPayloads = {
  'api_token.created': Schema.Struct({
    id: ApiTokenId,
    name: Schema.String,
    prefix: Schema.String,
    scopes: Schema.Array(Schema.String),
    lastUsedAt: nullableString,
    createdAt: Schema.String,
    expiresAt: nullableString,
    replacedByTokenId: Schema.NullOr(ApiTokenId)
  }),
  'api_token.revoked': Schema.Struct({ tokenId: ApiTokenId }),
  'webhook_endpoint.created': Schema.Struct({
    id: WebhookEndpointId,
    url: Schema.String,
    enabled: Schema.Boolean,
    events: Schema.Array(Schema.String),
    successRate: Schema.Finite
  }),
  'workspace_member.added': Schema.Struct({
    userId: UserId,
    role: workspaceRole
  }),
  'workspace_member.removed': Schema.Struct({
    userId: UserId,
    reason: Schema.optionalKey(Schema.String)
  }),
  'workspace_member.role_changed': Schema.Struct({
    userId: UserId,
    role: workspaceRole
  }),
  'workspace_invitation.accepted': Schema.Struct({
    invitationId: Schema.String,
    userId: UserId,
    role: workspaceRole
  }),
  'billing.plan_changed': Schema.Struct({
    planId: Schema.String,
    previousPlanId: nullableString
  })
} satisfies Readonly<Record<WebhookEventType, Schema.Schema<unknown>>>
export type WebhookPayload = {
  readonly [K in WebhookEventType]: (typeof WebhookEventPayloads)[K]['Type']
}
export type PublishWebhookEventInput = {
  readonly [K in WebhookEventType]: {
    readonly eventType: K
    readonly payload: WebhookPayload[K]
  }
}[WebhookEventType]

const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

function sanitizeWebhookPayload(
  input: PublishWebhookEventInput
): Effect.Effect<Schema.Json, CapabilityUnavailable> {
  const schema = WebhookEventPayloads[input.eventType]
  return Schema.decodeEffect(schema)(input.payload).pipe(
    Effect.flatMap(decodeJson),
    narrowFailure(
      () =>
        new CapabilityUnavailable({
          capability: 'webhook-publisher',
          reason: 'payload_schema_invalid'
        })
    )
  )
}

/**
 * One addressed message for {@link WebhookPublisher.enqueue}: the operator
 * surface (replay, test send) already knows the exact endpoint, delivery row,
 * and payload, so there is nothing to fan out — the publisher only adds the
 * trace context and sends.
 */
type EnqueueWebhookMessageInput = {
  readonly endpointId: WebhookEndpointId
  readonly workspaceId: WorkspaceId
  readonly eventType: string
  readonly deliveryId: WebhookDeliveryId
  readonly payload: Schema.Json
}

export type WebhookPublisherInterface = {
  readonly publish: (
    input: PublishWebhookEventInput
  ) => Effect.Effect<void, CapabilityUnavailable, WorkspaceContext>
  readonly publishForWorkspace: (
    workspaceId: WorkspaceId,
    input: PublishWebhookEventInput
  ) => Effect.Effect<void, CapabilityUnavailable>

  /**
   * Sends one pre-addressed message (replay, test send). Unlike `publish`
   * there is no subscription filter to apply and no workspace to resolve —
   * the caller hands over the message it already assembled, so the interface
   * carries no `WorkspaceContext` requirement the queue path could not honor.
   */
  readonly enqueue: (
    input: EnqueueWebhookMessageInput
  ) => Effect.Effect<void, CapabilityUnavailable>
}

export class WebhookPublisher extends Context.Service<
  WebhookPublisher,
  WebhookPublisherInterface
>()('@b2b-saas-starter/capabilities/WebhookPublisher') {}

/**
 * Best-effort fan-out to subscribed endpoints: a queue outage annotates the
 * wide event but never fails the mutation that produced the event. The
 * mutating capabilities call this with the publisher they were built with, so
 * `WebhookPublisher` never appears in any capability's interface — fan-out is
 * implementation detail below the seam, identical for every surface (REST,
 * MCP bearer flows, and the web app's session surface).
 */
export function publishWebhookEventWith(
  publisher: WebhookPublisherInterface,
  input: PublishWebhookEventInput
): Effect.Effect<void, never, WorkspaceContext> {
  return Effect.asVoid(
    bestEffort(publisher.publish(input), (failure) => ({
      webhookPublish: 'failed',
      webhookPublishReason: failure.reason
    }))
  )
}

export function publishWebhookEventForWorkspaceWith(
  publisher: WebhookPublisherInterface,
  workspaceId: WorkspaceId,
  input: PublishWebhookEventInput
): Effect.Effect<void, never> {
  return Effect.asVoid(
    bestEffort(publisher.publishForWorkspace(workspaceId, input), (failure) => ({
      webhookPublish: 'failed',
      webhookPublishReason: failure.reason
    }))
  )
}

const QUEUE_BATCH_LIMIT = 100
const QUEUE_BATCH_BYTES = 256_000
// Queues adds up to ~100 bytes per message. Leave room for framing too.
const MESSAGE_OVERHEAD = 128
const encodeQueueBody = Schema.encodeSync(Schema.fromJsonString(WebhookQueueMessage))
const utf8 = new TextEncoder()

function* queueBatches(
  messages: ReadonlyArray<{ readonly body: WebhookQueueMessage }>
) {
  let chunk: Array<QueueEntry> = []
  let bytes = 0
  for (const { body } of messages) {
    const size = utf8.encode(encodeQueueBody(body)).byteLength + MESSAGE_OVERHEAD
    if (
      chunk.length === QUEUE_BATCH_LIMIT ||
      (chunk.length > 0 && bytes + size > QUEUE_BATCH_BYTES)
    ) {
      yield chunk
      chunk = []
      bytes = 0
    }
    chunk.push({ body, contentType: 'json' })
    bytes += size
  }
  if (chunk.length > 0) {
    yield chunk
  }
}

const unavailable = orUnavailable('webhook-publisher')

export function LiveWebhookPublisher(
  queue?: WebhookQueueBinding
): Layer.Layer<WebhookPublisher, never, Database | RawD1 | AuditEventLog> {
  return Layer.effect(WebhookPublisher)(
    Effect.gen(function* () {
      const d1 = yield* RawD1
      const db = yield* Database
      const recordEnqueueFailure = yield* makeLiveWebhookEnqueueFailure

      const publishForWorkspace = Effect.fn('WebhookPublisher.publishForWorkspace')(
        function* (workspaceId: WorkspaceId, input: PublishWebhookEventInput) {
          // Provider-light: without a queue binding the publisher no-ops
          // instead of failing the app.
          if (!queue) {
            return
          }
          // Stamp the producing request's trace context onto the message so
          // the background consumer continues this trace instead of starting
          // an unrelated one. Absent outside a span (tests, direct calls).
          const traceparent = yield* currentTraceparent
          const endpoints = yield* unavailable(
            db
              .select({
                id: webhookEndpoints.id,
                events: webhookEndpoints.events
              })
              .from(webhookEndpoints)
              .where(
                and(
                  eq(webhookEndpoints.workspaceId, workspaceId),
                  eq(webhookEndpoints.enabled, true)
                )
              )
          )
          const subscribed = endpoints.filter((endpoint) =>
            endpoint.events.some((event) => event === input.eventType)
          )
          if (subscribed.length === 0) {
            return
          }
          const payload = yield* sanitizeWebhookPayload(input)
          const messages = yield* Effect.forEach(subscribed, (endpoint) =>
            Effect.gen(function* () {
              return {
                body: withTraceparent(
                  {
                    endpointId: endpoint.id,
                    deliveryId: yield* newCapabilityId('whd').pipe(
                      Effect.map((id) => WebhookDeliveryId.make(id))
                    ),
                    workspaceId,
                    eventType: input.eventType,
                    payload
                  },
                  traceparent
                )
              }
            })
          )
          // Reserve all identities before any send. D1 limits bindings per
          // statement, while batch commits the entire fan-out atomically.
          const rows = messages.map(
            ({ body }): typeof webhookDeliveries.$inferInsert => ({
              id: body.deliveryId,
              endpointId: body.endpointId,
              eventType: body.eventType,
              payload: body.payload,
              status: pendingDeliveryStatus
            })
          )
          function insert(chunk: Array<typeof webhookDeliveries.$inferInsert>) {
            return db.insert(webhookDeliveries).values(chunk)
          }
          const bindingsPerRow = insert(rows.slice(0, 1)).toSQL().params.length
          const chunks = Arr.chunksOf(
            rows,
            Math.floor(D1_BOUND_PARAMETER_LIMIT / bindingsPerRow)
          )
          yield* unavailable(
            batch(chunks.map(insert)).pipe(Effect.provideService(RawD1, d1))
          )
          let failure: CapabilityUnavailable | undefined
          for (const chunk of queueBatches(messages)) {
            const enqueued = yield* Effect.result(
              tryPromiseOrUnavailable('webhook-publisher', () => queue.sendBatch(chunk))
            )
            if (Result.isFailure(enqueued)) {
              yield* annotateWideEvent({
                reason: 'webhook_enqueue_confirmation_failed'
              })
              yield* recordEnqueueFailure(chunk).pipe(
                Effect.catchTag('CapabilityUnavailable', () =>
                  Effect.logError('webhook.enqueue.evidence_failed').pipe(
                    Effect.annotateLogs({
                      event: 'webhook.enqueue.evidence_failed',
                      errorTag: 'CapabilityUnavailable'
                    })
                  )
                )
              )
              failure = enqueued.failure
            }
          }
          if (failure) {
            return yield* failure
          }
        }
      )

      return {
        publish: Effect.fn('WebhookPublisher.publish')(function* (input) {
          // Provider-light: without a queue binding the publisher no-ops
          // instead of failing the app.
          if (!queue) {
            return
          }
          const ctx = yield* WorkspaceContext
          yield* publishForWorkspace(ctx.workspace.id, input)
        }),
        publishForWorkspace,
        enqueue: (message) => {
          if (!queue) {
            return Effect.fail(
              new CapabilityUnavailable({
                capability: 'webhook-publisher',
                reason: 'not_configured; nothing enqueued'
              })
            )
          }
          return makeQueuePublisher(
            'webhook-publisher',
            queue,
            (input: EnqueueWebhookMessageInput) => ({
              endpointId: input.endpointId,
              workspaceId: input.workspaceId,
              eventType: input.eventType,
              payload: input.payload,
              deliveryId: input.deliveryId
            })
          )(message).pipe(
            narrowFailure(
              () =>
                new CapabilityUnavailable({
                  capability: 'webhook-publisher',
                  reason: 'enqueue_not_confirmed'
                })
            )
          )
        }
      }
    })
  )
}
