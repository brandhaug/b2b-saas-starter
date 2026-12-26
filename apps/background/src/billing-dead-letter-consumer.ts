import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { type AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import {
  OPERATOR_RETRY_REASON,
  BillingQueueMessage
} from '@b2b-saas-starter/capabilities/billing/seat-sync'
import { Billing } from '@b2b-saas-starter/capabilities/billing/billing'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { Effect, type Scope } from 'effect'

import { billingDlqConsumerSettings } from '@b2b-saas-starter/infra'
import {
  applyProviderEvent,
  billingCapabilitiesEnv,
  reconcileOperatorRetry
} from './billing-runtime.ts'
import { finalQueueAttempt } from './monitoring.ts'
import {
  annotateMalformed,
  consumerInvocation,
  readDelivery,
  type DeliveryOutcome,
  type Env,
  type QueueDelivery,
  type QueueEnvelope
} from './queue-consumer.ts'

export function processBillingDeadLetterMessage(
  delivery: QueueDelivery<BillingQueueMessage>
): Effect.Effect<
  DeliveryOutcome,
  CapabilityUnavailable,
  Billing | AuditEventLog | Scope.Scope
> {
  return Effect.as(
    Effect.gen(function* () {
      if (delivery.kind === 'malformed') {
        yield* annotateMalformed('terminal')
        return
      }
      if (delivery.message.kind === 'billing.provider_event') {
        const message = delivery.message
        const result = yield* applyProviderEvent(message)
        yield* annotateWideEvent({
          outcome: 'terminal',
          stripeEventId: message.providerEventId,
          billingOutcome: result.outcome
        })
        return
      }
      if (delivery.message.reason === OPERATOR_RETRY_REASON) {
        return yield* reconcileOperatorRetry(delivery.message, 'terminal')
      }
      const billing = yield* Billing
      const result = yield* billing.reconcileWorkspace({
        workspaceId: delivery.message.workspaceId
      })
      yield* annotateWideEvent({
        outcome: 'terminal',
        workspaceId: delivery.message.workspaceId,
        billingOutcome: result.outcome,
        billingDriftCount: result.drift.length
      })
    }),
    'ack' satisfies DeliveryOutcome
  )
}

function boundedRecoveryOutcome(attempts: number): DeliveryOutcome {
  if (finalQueueAttempt(attempts, billingDlqConsumerSettings)) {
    return 'ack'
  }
  return 'retry'
}

export function recoverBillingDeadLetter(
  envelope: QueueEnvelope,
  env: Env
): Effect.Effect<DeliveryOutcome> {
  const delivery = readDelivery(BillingQueueMessage, envelope)
  const program: Effect.Effect<DeliveryOutcome, never, Scope.Scope> =
    processBillingDeadLetterMessage(delivery).pipe(
      Effect.provide(selectCapabilitiesLayer(billingCapabilitiesEnv(env))),
      Effect.catchTag(
        'CapabilityUnavailable',
        (): Effect.Effect<DeliveryOutcome, never, Scope.Scope> => {
          if (boundedRecoveryOutcome(delivery.attempts) === 'retry') {
            return annotateWideEvent({
              outcome: 'retry',
              skipReason: 'recovery_failed'
            }).pipe(Effect.as<'retry'>('retry'))
          }
          return annotateWideEvent({
            outcome: 'unrecovered',
            skipReason: 'recovery_failed'
          }).pipe(Effect.as<'ack'>('ack'))
        }
      )
    )
  return consumerInvocation(env, {
    event: 'billing_dead_letter',
    delivery,
    onFailure: boundedRecoveryOutcome,
    program
  })
}
