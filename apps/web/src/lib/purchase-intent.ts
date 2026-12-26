import { billingIntervals } from '@b2b-saas-starter/db/enums'
import { Schema, Option } from 'effect'

/** Prices, quantities and authority stay server-owned. */
export const PurchaseIntent = Schema.Struct({
  planId: Schema.Literal('team'),
  interval: Schema.Literals(billingIntervals)
})
export type PurchaseIntent = typeof PurchaseIntent.Type

const decodeIntent = Schema.decodeUnknownOption(PurchaseIntent)
export function purchaseIntent(
  plan: string | undefined,
  interval: string | undefined = 'month'
): PurchaseIntent | null {
  return Option.getOrNull(decodeIntent({ planId: plan, interval }))
}

const decodeSearch = Schema.decodeUnknownOption(
  Schema.Struct({
    plan: Schema.optional(Schema.String),
    interval: Schema.optional(PurchaseIntent.fields.interval)
  })
)

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Router search is untrusted, including non-string intervals.
export function purchaseSearch(search: unknown): {
  plan?: string | undefined
  interval?: string | undefined
} {
  return Option.getOrElse(decodeSearch(search), () => ({}))
}

export function intervalSearch(interval: PurchaseIntent['interval']) {
  return interval === 'year' ? { interval } : {}
}

export function purchaseReturnSearch(intent: PurchaseIntent) {
  return new URLSearchParams({
    purchase: intent.planId,
    ...intervalSearch(intent.interval)
  }).toString()
}
