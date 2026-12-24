import { ApiTokenId, WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import { Redacted } from 'effect'
import { describe, expect, it } from '@effect/vitest'

import {
  planById,
  PLANS,
  resourceEntitlement,
  EMPTY_RESOURCE_SELECTION,
  seatUsage,
  STARTER_PLAN
} from '@b2b-saas-starter/billing/plan-catalog'
import {
  subscriptionLinkForStripeEvent,
  verifyStripeSignature
} from '@b2b-saas-starter/billing/stripe'

describe('plan catalog', () => {
  it('resolves known plans and falls back to Starter', () => {
    expect(planById('team').id).toBe('team')
    expect(planById('nope').id).toBe('starter')
    expect(PLANS.map((plan) => plan.id)).toEqual(['starter', 'team', 'enterprise'])
  })

  it('carries a price env var only on self-serve plans', () => {
    expect(planById('team').stripePriceEnv).toBe('STRIPE_PRICE_ID_TEAM')
    expect(planById('starter').stripePriceEnv).toBeNull()
    expect(planById('enterprise').stripePriceEnv).toBeNull()
  })
})

describe('seat pricing catalog', () => {
  it('prices the free plan flat with included seats and keeps it', () => {
    expect(STARTER_PLAN.pricing).toBe('flat')
    expect(STARTER_PLAN.price).toEqual({
      amount: 0,
      currency: 'USD',
      interval: 'month'
    })
    expect(STARTER_PLAN.descriptionKey).toBe('shell_plan_starter_description')
    expect(STARTER_PLAN.limits.seats).toBe(3)
    expect(planById('team').pricing).toBe('per_seat')
    expect(planById('enterprise').pricing).toBe('flat')
  })

  it('flags a flat plan whose members passed its included seats', () => {
    const over = seatUsage(STARTER_PLAN, 4)
    expect(over.overLimit).toBe(true)
    expect(over.included).toBe(3)
    expect(over.used).toBe(4)
    // At the ceiling is fine — the ceiling gates the *next* seat.
    expect(seatUsage(STARTER_PLAN, 3).overLimit).toBe(false)
  })

  it('never flags per-seat or unlimited-flat plans', () => {
    expect(seatUsage(planById('team'), 50).overLimit).toBe(false)
    expect(seatUsage(planById('team'), 50).included).toBeNull()
    expect(seatUsage(planById('enterprise'), 999).overLimit).toBe(false)
  })

  it('preserves excess resources but pauses an over-limit category until selected', () => {
    const ids = [
      ApiTokenId.make('tok_1'),
      ApiTokenId.make('tok_2'),
      ApiTokenId.make('tok_3')
    ]
    const paused = resourceEntitlement(
      STARTER_PLAN,
      'api_token',
      ids,
      EMPTY_RESOURCE_SELECTION
    )
    expect(paused.paused).toBe(true)
    expect(paused.activeIds).toEqual([])
    expect(paused.used).toBe(3)

    const selected = resourceEntitlement(STARTER_PLAN, 'api_token', ids, {
      apiTokenIds: [
        ApiTokenId.make('tok_3'),
        ApiTokenId.make('tok_missing'),
        ApiTokenId.make('tok_1')
      ],
      webhookEndpointIds: []
    })
    expect(selected.paused).toBe(false)
    expect(selected.activeIds).toEqual([
      ApiTokenId.make('tok_3'),
      ApiTokenId.make('tok_1')
    ])
    expect(
      resourceEntitlement(STARTER_PLAN, 'api_token', ids, {
        apiTokenIds: [ApiTokenId.make('tok_1'), ApiTokenId.make('tok_2')],
        webhookEndpointIds: []
      }).paused
    ).toBe(false)
  })

  it('keeps every resource active when the plan has no ceiling', () => {
    const ids = [
      WebhookEndpointId.make('wh_1'),
      WebhookEndpointId.make('wh_2'),
      WebhookEndpointId.make('wh_3')
    ]
    const entitlement = resourceEntitlement(planById('team'), 'webhook_endpoint', ids)
    expect(entitlement.paused).toBe(false)
    expect(entitlement.activeIds).toEqual(ids)
  })
})

describe('stripe subscription event policy', () => {
  it('reads linkage from checkout sessions and seat quantities from subscription events', () => {
    const checkout = subscriptionLinkForStripeEvent('checkout.session.completed', {
      customer: 'cus_1',
      subscription: 'sub_1'
    })
    expect(checkout).toEqual({
      kind: 'link',
      customerId: 'cus_1',
      subscriptionId: 'sub_1'
    })

    const updated = subscriptionLinkForStripeEvent('customer.subscription.updated', {
      id: 'sub_1',
      customer: 'cus_1',
      items: { data: [{ id: 'si_1', quantity: 7 }] }
    })
    expect(updated).toEqual({
      kind: 'quantity',
      customerId: 'cus_1',
      subscriptionId: 'sub_1',
      subscriptionItemId: 'si_1',
      quantity: 7
    })
  })

  it('degrades a quantity-less subscription event to link and reads deletions', () => {
    expect(
      subscriptionLinkForStripeEvent('customer.subscription.created', {
        id: 'sub_2',
        items: { data: [{ id: 'si_2' }] }
      })
    ).toEqual({ kind: 'link', customerId: undefined, subscriptionId: 'sub_2' })
    expect(
      subscriptionLinkForStripeEvent('customer.subscription.deleted', { id: 'sub_2' })
    ).toEqual({ kind: 'deleted' })
    expect(subscriptionLinkForStripeEvent('invoice.paid', {})).toEqual({
      kind: 'link',
      customerId: undefined,
      subscriptionId: undefined
    })
  })
})

describe('stripe signature verification', () => {
  /* oxlint-disable effect/noAsyncFunction -- these tests exercise the real Web Crypto the verifier depends on; faking it would prove nothing */

  /**
   * The fixed clock injected as the verifier's `now`: no real-time
   * dependence, so the tolerance boundary is asserted exactly rather than
   * raced against wall time.
   */
  const nowSeconds = 1_700_000_000

  function fixedNow(): number {
    return nowSeconds * 1000
  }

  async function signedHeader(secret: string, payload: string, timestamp: number) {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    )
    const signed = await crypto.subtle.sign(
      'HMAC',
      key,
      new TextEncoder().encode(`${timestamp}.${payload}`)
    )
    const hex = [...new Uint8Array(signed)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
    return `t=${timestamp},v1=${hex}`
  }

  it('accepts a fresh valid signature and rejects tampering', async () => {
    const payload = '{"type":"checkout.session.completed"}'
    const header = await signedHeader('whsec_test', payload, nowSeconds)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_test'), payload, header },
        fixedNow
      )
    ).toBe(true)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_other'), payload, header },
        fixedNow
      )
    ).toBe(false)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_test'), payload: '{"type":"tampered"}', header },
        fixedNow
      )
    ).toBe(false)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_test'), payload, header: null },
        fixedNow
      )
    ).toBe(false)
  })

  it('rejects malformed headers without touching the MAC', async () => {
    const payload = 'p'
    for (const header of ['', 'garbage', 'v1=abc', 't=123', 't=abc,v1=zz']) {
      expect(
        await verifyStripeSignature({
          secret: Redacted.make('whsec_test'),
          payload,
          header
        })
      ).toBe(false)
    }
  })

  it('accepts a timestamp 300s old and rejects one 301s old', async () => {
    const payload = 'p'
    const atTolerance = await signedHeader('whsec_test', payload, nowSeconds - 300)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_test'), payload, header: atTolerance },
        fixedNow
      )
    ).toBe(true)
    const pastTolerance = await signedHeader('whsec_test', payload, nowSeconds - 301)
    expect(
      await verifyStripeSignature(
        { secret: Redacted.make('whsec_test'), payload, header: pastTolerance },
        fixedNow
      )
    ).toBe(false)
  })
  /* oxlint-enable effect/noAsyncFunction */
})
