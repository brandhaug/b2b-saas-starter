import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { Billing } from '@b2b-saas-starter/capabilities/billing/billing'
import {
  billingOptionsFromEnv,
  type BillingOptions
} from '@b2b-saas-starter/capabilities/billing/billing-config'
import {
  OPERATOR_RETRY_REASON,
  type SeatSyncQueueMessage,
  type StripeProviderEventQueueMessage
} from '@b2b-saas-starter/capabilities/billing/seat-sync'
import { starterEnv, type StarterEnv } from '@b2b-saas-starter/capabilities/runtime'
import { Effect } from 'effect'

import { type Env } from './queue-consumer.ts'

/**
 * The env a billing-facing capabilities layer is built from: the projected
 * bindings plus the Stripe bag, because `starterEnv` projects bindings only.
 * Absent options are the honest no-op — `syncSeats` answers
 * `provider_not_configured` instead of failing (CLAUDE.md rule 3). Callers
 * that already resolved the options (the reconciliation pass gates on them,
 * the Stripe endpoint verified them) pass theirs in rather than re-reading.
 */
export function billingCapabilitiesEnv(
  env: Env,
  billing: BillingOptions | undefined = billingOptionsFromEnv(env)
): StarterEnv {
  return {
    ...starterEnv(env),
    billing
  }
}

export function applyProviderEvent(message: StripeProviderEventQueueMessage) {
  return Effect.flatMap(Billing, (billing) =>
    billing.processProviderEvent({
      providerEventId: message.providerEventId,
      eventType: message.eventType,
      providerCreatedAt: message.providerCreatedAt,
      workspaceId: message.workspaceId,
      subscription: message.subscription,
      detail: {
        source: message.eventType,
        providerEventId: message.providerEventId,
        providerCreatedAt: message.providerCreatedAt ?? ''
      }
    })
  )
}

export const reconcileOperatorRetry = Effect.fn(
  'BillingConsumer.reconcileOperatorRetry'
)(function* (message: SeatSyncQueueMessage, outcome: 'reconciled' | 'terminal') {
  const { workspaceId, recovery } = message
  const operatorId = message.operatorId?.trim()
  const operatorRequestId = message.operatorRequestId?.trim()
  yield* annotateWideEvent({ workspaceId, reason: OPERATOR_RETRY_REASON })
  if (!operatorId || !operatorRequestId) {
    let skipReason = 'operator_identity_missing'
    if (operatorId) {
      skipReason = 'operator_request_id_missing'
    }
    yield* annotateWideEvent({ outcome: 'skipped', skipReason })
    return
  }
  const billing = yield* Billing
  const result = yield* billing.reconcileWorkspace({
    workspaceId,
    reason: OPERATOR_RETRY_REASON,
    ...(recovery !== undefined && { recovery })
  })
  // Only settled reconciliations belong in the audit. The request ID also
  // deduplicates a redelivery after the write commits but before the queue ack.
  const audit = yield* AuditEventLog
  yield* audit.record({
    workspaceId,
    actorUserId: null,
    actorType: 'system',
    eventType: 'billing.sync_retry_requested',
    targetType: 'workspace',
    targetId: workspaceId,
    operatorRequestId,
    metadata: { operatorId, reason: OPERATOR_RETRY_REASON, ...recovery }
  })
  yield* annotateWideEvent({
    outcome,
    billingOutcome: result.outcome,
    billingDriftCount: result.drift.length
  })
})
