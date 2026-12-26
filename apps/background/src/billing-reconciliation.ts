import { annotateWideEvent, withTriggerScope } from '@b2b-saas-starter/logger'
import { Billing } from '@b2b-saas-starter/capabilities/billing/billing'
import {
  billingConfigured,
  billingOptionsFromEnv
} from '@b2b-saas-starter/capabilities/billing/billing-config'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { Effect } from 'effect'

import { billingCapabilitiesEnv } from './billing-runtime.ts'
import { type Env } from './queue-consumer.ts'

const RECONCILIATION_LIMIT = 25

export function reconcileBillingEffect(env: Env, scheduledTime: number) {
  const options = billingOptionsFromEnv(env)
  if (options === undefined || !billingConfigured(options)) {
    return Effect.void
  }
  return withTriggerScope(
    {
      service: 'background',
      event: 'billing_reconciliation',
      env,
      metadata: { scheduledTime }
    },
    Effect.gen(function* () {
      const billing = yield* Billing
      const results = yield* billing.reconcileBatch({ limit: RECONCILIATION_LIMIT })
      yield* annotateWideEvent({
        outcome: 'completed',
        count: results.length,
        billingDriftCount: results.filter((result) => result.drift.length > 0).length,
        billingConflictCount: results.filter((result) => result.outcome === 'conflict')
          .length,
        billingDelayedCount: results.filter((result) => result.outcome === 'delayed')
          .length
      })
    }).pipe(
      Effect.provide(selectCapabilitiesLayer(billingCapabilitiesEnv(env, options)))
    )
  )
}
