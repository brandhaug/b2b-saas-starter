import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import {
  Billing,
  type ProcessProviderEventInput
} from '@b2b-saas-starter/capabilities/billing/billing'
import {
  subscriptionLinkForStripeEvent,
  verifyStripeSignature
} from '@b2b-saas-starter/capabilities/billing/stripe'
import { publishProviderEvent } from '@b2b-saas-starter/capabilities/billing/seat-sync'
import {
  billingConfigured,
  billingOptionsFromEnv
} from '@b2b-saas-starter/capabilities/billing/billing-config'
import { hasValue } from '@b2b-saas-starter/env/server'
import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { Effect, Redacted, Result, Schema } from 'effect'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { billingCapabilitiesEnv } from './billing-runtime.ts'
import { runHttpInvocation, type Env } from './queue-consumer.ts'

/**
 * The subset of a Stripe event body this worker understands. Everything else
 * decodes fine and is ignored — an unknown event type is not an error, the
 * same leniency the webhook delivery reader applies. The `items` array is the
 * subscription's line items; the starter bills exactly one (the seat price),
 * so the policy reads only its first entry.
 */
const StripeEventBody = Schema.Struct({
  // Keep Stripe's delivery identity and provider timestamp at the boundary.
  // They are required for idempotent processing and for operators to join a
  // durable provider-event row back to Stripe's dashboard.
  id: Schema.String,
  created: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000 })
  ),
  type: Schema.String,
  data: Schema.Struct({
    object: Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      // Checkout sets this to the workspace id, like `metadata.workspaceId`.
      client_reference_id: Schema.optionalKey(WorkspaceId),
      customer: Schema.optionalKey(Schema.String),
      subscription: Schema.optionalKey(Schema.NullOr(Schema.String)),
      parent: Schema.optionalKey(
        Schema.NullOr(
          Schema.Struct({
            subscription_details: Schema.optionalKey(
              Schema.NullOr(Schema.Struct({ subscription: Schema.String }))
            )
          })
        )
      ),
      metadata: Schema.optionalKey(
        Schema.Struct({
          workspaceId: Schema.optionalKey(WorkspaceId),
          planId: Schema.optionalKey(Schema.String)
        })
      ),
      items: Schema.optionalKey(
        Schema.Struct({
          data: Schema.Array(
            Schema.Struct({
              id: Schema.optionalKey(Schema.String),
              quantity: Schema.optionalKey(Schema.Finite)
            })
          )
        })
      )
    })
  })
})
// One codec for the raw-body boundary: JSON parse and shape decode in one
// total step, so malformed input is a `Result` failure rather than a throw.
const decodeStripeEvent = Schema.decodeUnknownResult(
  Schema.fromJsonString(StripeEventBody)
)

export function providerInputFromPayload(
  payload: string
): ProcessProviderEventInput | undefined {
  const decoded = decodeStripeEvent(payload)
  if (Result.isFailure(decoded)) {
    return undefined
  }
  const event = decoded.success
  const object = event.data.object
  const metadata = object.metadata ?? {}
  // oxlint-disable-next-line effect/noGlobals -- provider timestamps arrive as epoch seconds, and Date is the boundary codec here
  const providerCreatedAt = new Date(event.created * 1000).toISOString()
  const detail = {
    source: event.type,
    providerEventId: event.id,
    providerCreatedAt
  }
  const link = subscriptionLinkForStripeEvent(event.type, {
    ...object,
    subscription: object.subscription ?? undefined
  })
  if (!link) {
    return undefined
  }
  const workspaceId = metadata.workspaceId ?? object.client_reference_id
  let subscription: NonNullable<ProcessProviderEventInput['subscription']>
  if (link.kind === 'deleted') {
    subscription = {
      workspaceId,
      customerId: object.customer,
      subscriptionId: object.id,
      deleted: true,
      detail
    }
  } else if (link.kind === 'quantity') {
    subscription = {
      workspaceId,
      customerId: link.customerId,
      subscriptionId: link.subscriptionId,
      subscriptionItemId: link.subscriptionItemId,
      quantity: link.quantity,
      detail
    }
  } else {
    subscription = {
      workspaceId,
      customerId: link.customerId,
      subscriptionId: link.subscriptionId,
      detail
    }
  }
  return {
    providerEventId: event.id,
    eventType: event.type,
    providerCreatedAt,
    workspaceId,
    subscription,
    detail
  }
}

/**
 * Inbound Stripe webhooks (see docs/integrations/stripe-billing.mdx). The
 * route verifies Stripe's signature scheme against `STRIPE_WEBHOOK_SECRET`
 * before persisting routing evidence and enqueueing reconciliation. Missing
 * billing configuration or bindings return 503. Persistence and enqueue
 * failures return 500 so Stripe schedules a redelivery.
 */
export function handleStripeRequest(request: Request, env: Env): Promise<Response> {
  return runHttpInvocation(
    { service: 'background', event: 'stripe_webhook_ingest', request, env },
    processStripeRequest(request, env).pipe(
      Effect.tapCause(() => annotateWideEvent({ statusCode: 500 }))
    )
  ).catch(() => Response.json({ error: 'processing_failed' }, { status: 500 }))
}

/**
 * The ingest program `handleStripeRequest` runs; its failures become the
 * handler's 500. Tests drive it directly to provide a fixture transport.
 */
export const processStripeRequest = Effect.fn('Stripe.ingest')(function* (
  request: Request,
  env: Env
) {
  const { pathname } = new URL(request.url)
  if (pathname !== '/webhooks/stripe') {
    return new Response('Not found', { status: 404 })
  }
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }
  if (!hasValue(env.STRIPE_WEBHOOK_SECRET)) {
    return Response.json({ error: 'billing_not_configured' }, { status: 503 })
  }
  const secret = Redacted.make(env.STRIPE_WEBHOOK_SECRET)
  const billing = billingOptionsFromEnv(env)
  if (
    !billingConfigured(billing ?? {}) ||
    env.DB === undefined ||
    env.BILLING_QUEUE === undefined
  ) {
    return Response.json({ error: 'billing_not_ready' }, { status: 503 })
  }
  const billingQueue = env.BILLING_QUEUE
  const payload = yield* Effect.promise(() => request.text())
  const valid = yield* Effect.promise(() =>
    verifyStripeSignature({
      secret,
      payload,
      header: request.headers.get('stripe-signature')
    })
  )
  if (!valid) {
    return Response.json({ error: 'invalid_signature' }, { status: 400 })
  }
  const input = providerInputFromPayload(payload)
  if (input === undefined) {
    return new Response(null, { status: 200 })
  }
  const program = Effect.gen(function* () {
    const billingService = yield* Billing
    yield* billingService.recordProviderEvent(input)
    yield* publishProviderEvent(billingQueue, input)
  }).pipe(Effect.provide(selectCapabilitiesLayer(billingCapabilitiesEnv(env, billing))))
  yield* program
  return new Response(null, { status: 200 })
})
