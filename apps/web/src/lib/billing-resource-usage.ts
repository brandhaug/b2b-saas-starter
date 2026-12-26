import { type ResourceEntitlement } from '@b2b-saas-starter/capabilities/billing/plan-catalog'

/** The restriction notice needs counts even when list permissions hide identifiers. */
export function billingResourceUsage({ used, limit, activeIds }: ResourceEntitlement) {
  return { used, limit, activeCount: activeIds.length }
}

export type BillingResourceUsage = ReturnType<typeof billingResourceUsage>
