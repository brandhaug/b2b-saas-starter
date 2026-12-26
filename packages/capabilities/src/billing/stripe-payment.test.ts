import { Effect, Redacted, Schema } from 'effect'
import { expect, it } from '@effect/vitest'
import { vi } from 'vite-plus/test'
import { emptySubscription } from './billing-state.ts'
import { retrievePaymentEvidence } from './stripe-payment.ts'
import { testItem, testSubscriptionFields } from './provider-test-fixtures.ts'
import { wireHttpClient } from '@b2b-saas-starter/failure/http-client'
import { StripeTimestamp, type StripeSubscriptionResponse } from './stripe.ts'

const subscription: StripeSubscriptionResponse = {
  ...testSubscriptionFields,
  id: 'sub_payment',
  customer: 'cus_payment',
  status: 'past_due',
  latest_invoice: 'in_current',
  metadata: { workspaceId: 'wrk_payment' },
  items: { data: [testItem] }
}
function invoice(id: string, amount: number, paidAt: number | null) {
  let status = 'open'
  if (paidAt !== null) {
    status = 'paid'
  }
  return {
    id,
    customer: 'cus_payment',
    created: Date.parse('2026-09-01T00:00:00.000Z') / 1000,
    amount_paid: amount,
    status,
    parent: { subscription_details: { subscription: subscription.id } },
    status_transitions: { paid_at: paidAt }
  }
}
const paymentAt = Date.parse('2026-09-01T00:00:00.000Z') / 1000
const firstFailure = paymentAt + 86_400

for (const [failedPath, reason] of [
  ['/v1/invoices/in_current', 'stripe invoice.retrieve http:503'],
  ['/v1/invoices', 'stripe invoice.list http:503'],
  ['/v1/events', 'stripe event.list http:503']
] as const) {
  it.effect(`reports ${reason} without exposing payment request paths`, () => {
    function wire(input: string) {
      const { pathname } = new URL(input)
      if (pathname === failedPath) {
        return new Response('private details', { status: 503 })
      }
      if (pathname === '/v1/invoices') {
        return Response.json({ data: [], has_more: false })
      }
      return Response.json(invoice('in_current', 0, null))
    }
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        retrievePaymentEvidence(
          Redacted.make('sk_test'),
          subscription,
          null,
          '2026-09-04T00:00:00.000Z'
        )
      )
      expect(error.reason).toBe(reason)
    }).pipe(Effect.provide(wireHttpClient(wire)))
  })
}

it.effect(
  'recovers the earliest actual failure across provider pages and skips retry history once persisted',
  () => {
    const paths: Array<string> = []
    const wire = vi.fn((input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      paths.push(url.pathname + url.search)
      if (url.pathname === '/v1/invoices') {
        return Promise.resolve(
          Response.json({
            data: [invoice('in_previous', 1200, paymentAt)],
            has_more: false
          })
        )
      }
      if (url.pathname === '/v1/invoices/in_current') {
        return Promise.resolve(Response.json(invoice('in_current', 0, null)))
      }
      const second = url.searchParams.has('starting_after')
      let eventId = 'evt_retry'
      let created = firstFailure + 86_400
      if (second) {
        eventId = 'evt_first'
        created = firstFailure
      }
      return Promise.resolve(
        Response.json({
          has_more: !second,
          data: [
            {
              id: eventId,
              type: 'invoice.payment_failed',
              created,
              data: { object: invoice('in_current', 0, null) }
            }
          ]
        })
      )
    })
    return Effect.gen(function* () {
      const evidence = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        subscription,
        null,
        '2026-09-04T00:00:00.000Z'
      )
      expect(evidence.firstFailedAt).toBe('2026-09-02T00:00:00.000Z')
      const previous = {
        ...emptySubscription(subscription.customer),
        subscriptionId: subscription.id,
        lastPaymentAt: evidence.lastPaymentAt,
        firstFailedAt: evidence.firstFailedAt
      }
      paths.length = 0
      const retry = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        subscription,
        previous,
        '2026-09-05T00:00:00.000Z'
      )
      expect(retry.firstFailedAt).toBe(evidence.firstFailedAt)
      expect(paths.some((path) => path.startsWith('/v1/events'))).toBe(false)
    }).pipe(Effect.provide(wireHttpClient(wire)))
  }
)

it.effect(
  'accepts a settled credit-covered renewal while a zero-value trial establishes no payment history',
  () => {
    let history = true
    const wire = vi.fn((input: string | URL | Request) => {
      const current = invoice('in_current', 0, paymentAt + 86_400)
      const data = [current]
      if (history) {
        data.push(invoice('in_previous', 1200, paymentAt))
      }
      if (new URL(new Request(input).url).pathname === '/v1/invoices') {
        return Promise.resolve(
          Response.json({
            data,
            has_more: false
          })
        )
      }
      return Promise.resolve(Response.json(current))
    })
    return Effect.gen(function* () {
      const paid = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        { ...subscription, status: 'active' },
        null,
        '2026-09-04T00:00:00.000Z'
      )
      // A settled zero-due renewal keeps the established paying history.
      expect(paid.firstFailedAt).toBeNull()
      expect(paid.lastPaymentAt).toBe('2026-09-02T00:00:00.000Z')
      history = false
      const trial = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        { ...subscription, status: 'trialing' },
        null,
        '2026-09-04T00:00:00.000Z'
      )
      expect(trial.lastPaymentAt).toBeNull()
    }).pipe(Effect.provide(wireHttpClient(wire)))
  }
)

it.effect(
  'rebuilds paying history past a full zero-due page and keeps the latest settlement monotonic',
  () => {
    const paths: Array<string> = []
    const wire = vi.fn((input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      paths.push(url.pathname + url.search)
      if (url.pathname === '/v1/invoices') {
        const second = url.searchParams.has('starting_after')
        let data = Array.from({ length: 100 }, (_, i) =>
          invoice(`in_credit_${i}`, 0, paymentAt + 2 * 86_400)
        )
        if (second) {
          data = [invoice('in_positive', 1200, paymentAt)]
        }
        return Promise.resolve(
          Response.json({
            data,
            has_more: !second
          })
        )
      }
      if (url.pathname === '/v1/events') {
        return Promise.resolve(Response.json({ data: [], has_more: false }))
      }
      return Promise.resolve(
        Response.json({ ...invoice('in_current', 0, null), status: 'draft' })
      )
    })
    return Effect.gen(function* () {
      const active = {
        ...subscription,
        status: 'active'
      } satisfies StripeSubscriptionResponse
      const rebuilt = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        active,
        null,
        '2026-09-05T00:00:00.000Z'
      )
      expect(rebuilt.firstFailedAt).toBeNull()
      expect(rebuilt.lastPaymentAt).toBe('2026-09-03T00:00:00.000Z')
      expect(paths.some((path) => path.includes('starting_after=in_credit_99'))).toBe(
        true
      )
      const retained = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        active,
        {
          ...emptySubscription(subscription.customer),
          subscriptionId: subscription.id,
          lastPaymentAt: '2026-09-04T00:00:00.000Z'
        },
        '2026-09-05T00:00:00.000Z'
      )
      expect(retained.lastPaymentAt).toBe('2026-09-04T00:00:00.000Z')
    }).pipe(Effect.provide(wireHttpClient(wire)))
  }
)

it.effect(
  'finds a new failure episode after a missed credit settlement with another latest invoice',
  () => {
    const wire = vi.fn((input: string | URL | Request) => {
      const url = new URL(new Request(input).url)
      if (url.pathname === '/v1/invoices') {
        return Promise.resolve(
          Response.json({
            data: [
              invoice('in_positive', 1200, paymentAt),
              invoice('in_credit', 0, paymentAt + 3 * 86_400)
            ],
            has_more: false
          })
        )
      }
      if (url.pathname === '/v1/events') {
        return Promise.resolve(
          Response.json({
            data: [
              {
                id: 'evt_unrelated',
                type: 'invoice.payment_failed',
                created: paymentAt + 3 * 86_400 + 1,
                data: { object: { id: 'in_other_subscription' } }
              },
              {
                id: 'evt_new_failure',
                type: 'invoice.payment_failed',
                created: paymentAt + 4 * 86_400,
                data: { object: { id: 'in_current' } }
              }
            ],
            has_more: false
          })
        )
      }
      return Promise.resolve(Response.json(invoice('in_current', 0, null)))
    })
    return Effect.gen(function* () {
      const evidence = yield* retrievePaymentEvidence(
        Redacted.make('sk_test'),
        subscription,
        {
          ...emptySubscription(subscription.customer),
          subscriptionId: subscription.id,
          lastPaymentAt: '2026-09-01T00:00:00.000Z',
          firstFailedAt: '2026-09-02T00:00:00.000Z'
        },
        '2026-09-06T00:00:00.000Z'
      )
      expect(evidence.lastPaymentAt).toBe('2026-09-04T00:00:00.000Z')
      expect(evidence.firstFailedAt).toBe('2026-09-05T00:00:00.000Z')
    }).pipe(Effect.provide(wireHttpClient(wire)))
  }
)

it.effect('fails visibly when a paid-history page cannot advance', () => {
  const wire = vi.fn(() => Promise.resolve(Response.json({ data: [], has_more: true })))
  return Effect.gen(function* () {
    const error = yield* Effect.flip(
      retrievePaymentEvidence(
        Redacted.make('sk_test'),
        subscription,
        null,
        '2026-09-06T00:00:00.000Z'
      )
    )
    expect(error.reason).toBe('payment_history_incomplete')
  }).pipe(Effect.provide(wireHttpClient(wire)))
})

const decodeTimestamp = Schema.decodeUnknownResult(StripeTimestamp)

it('bounds provider timestamps before conversion or grace arithmetic', () => {
  expect(decodeTimestamp(253_402_300_799)._tag).toBe('Success')
  for (const seconds of [
    -1,
    253_402_300_800,
    8_640_000_000_000,
    Number.MAX_SAFE_INTEGER
  ]) {
    expect(decodeTimestamp(seconds)._tag).toBe('Failure')
  }
})
