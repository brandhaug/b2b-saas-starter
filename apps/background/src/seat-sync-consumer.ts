import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { Billing } from '@b2b-saas-starter/capabilities/billing/billing'
import {
  BillingQueueMessage,
  OPERATOR_RETRY_REASON
} from '@b2b-saas-starter/capabilities/billing/seat-sync'
import { type AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { Effect, type Scope } from 'effect'

import {
  applyProviderEvent,
  billingCapabilitiesEnv,
  reconcileOperatorRetry
} from './billing-runtime.ts'
import {
  annotateMalformed,
  consumerInvocation,
  type DeliveryOutcome,
  type Env,
  readDelivery,
  type QueueDelivery,
  type QueueEnvelope
} from './queue-consumer.ts'

export function processSeatSyncMessage(
  delivery: QueueDelivery<BillingQueueMessage>
): Effect.Effect<
  DeliveryOutcome,
  CapabilityUnavailable,
  Billing | AuditEventLog | Scope.Scope
> {
  return Effect.as(
    Effect.gen(function* () {
      if (delivery.kind === 'malformed') {
        yield* annotateMalformed('skipped')
        return
      }
      const message = delivery.message
      if (message.kind === 'billing.provider_event') {
        const result = yield* applyProviderEvent(message)
        yield* annotateWideEvent({
          outcome: result.outcome,
          stripeEventId: message.providerEventId
        })
        return
      }
      if (message.reason === OPERATOR_RETRY_REASON) {
        return yield* reconcileOperatorRetry(message, 'reconciled')
      }
      yield* annotateWideEvent({
        workspaceId: message.workspaceId,
        reason: message.reason
      })
      const billing = yield* Billing
      const result = yield* billing.syncSeats({
        workspaceId: message.workspaceId,
        reason: message.reason
      })
      yield* annotateWideEvent({ outcome: result.outcome })
      if (result.quantity !== null) {
        yield* annotateWideEvent({ quantity: result.quantity })
      }
    }),
    'ack' satisfies DeliveryOutcome
  )
}

export function deliverSeatSync(
  envelope: QueueEnvelope,
  env: Env
): Effect.Effect<DeliveryOutcome> {
  const delivery = readDelivery(BillingQueueMessage, envelope)
  return consumerInvocation(env, {
    event: 'seat_sync',
    delivery,
    onFailure: 'retry',
    program: processSeatSyncMessage(delivery).pipe(
      Effect.provide(selectCapabilitiesLayer(billingCapabilitiesEnv(env)))
    )
  })
}
