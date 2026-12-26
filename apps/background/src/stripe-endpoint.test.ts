import { describe, expect, it } from '@effect/vitest'

import checkoutCompleted from './fixtures/stripe/checkout.session.completed.json'
import subscriptionCreated from './fixtures/stripe/customer.subscription.created.json'
import subscriptionDeleted from './fixtures/stripe/customer.subscription.deleted.json'
import subscriptionUpdated from './fixtures/stripe/customer.subscription.updated.json'
import { providerInputFromPayload } from './stripe-endpoint.ts'

// The fixture is checked-in, trusted JSON; the decoder under test owns the
// real parse, so stringifying here adds no untrusted-input surface.
function payloadOf(fixture: unknown): string {
  // oxlint-disable-next-line effect/noGlobals -- see the comment above
  return JSON.stringify(fixture)
}

describe('providerInputFromPayload', () => {
  it.each([
    'invoice.paid',
    'invoice.payment_succeeded',
    'invoice.payment_failed',
    'invoice.payment_action_required',
    'checkout.session.async_payment_succeeded',
    'checkout.session.async_payment_failed'
  ])('maps %s to provider identities for queued reconciliation', (type) => {
    let object
    if (type.startsWith('invoice.')) {
      object = {
        id: 'in_current',
        customer: 'cus_lifecycle',
        parent: { subscription_details: { subscription: 'sub_lifecycle' } }
      }
    } else {
      object = {
        id: 'cs_async',
        customer: 'cus_lifecycle',
        subscription: 'sub_lifecycle'
      }
    }
    const input = providerInputFromPayload(
      payloadOf({ id: `evt_${type}`, created: 1_788_739_200, type, data: { object } })
    )
    expect(input).toMatchObject({
      providerEventId: `evt_${type}`,
      eventType: type,
      subscription: {
        customerId: 'cus_lifecycle',
        subscriptionId: 'sub_lifecycle'
      }
    })
    expect(input?.planId).toBeUndefined()
  })

  it('maps checkout completion to one authoritative subscription event', () => {
    const input = providerInputFromPayload(payloadOf(checkoutCompleted))
    expect(input?.subscription).toEqual({
      workspaceId: 'wrk_starter',
      customerId: 'cus_seed_starter_lab',
      subscriptionId: 'sub_seed_starter_lab',
      subscriptionItemId: undefined,
      quantity: undefined,
      deleted: undefined,
      detail: {
        source: 'checkout.session.completed',
        providerEventId: 'evt_checkout_completed_seed',
        providerCreatedAt: '2026-09-21T14:13:20.000Z'
      }
    })
  })

  it('does not require checkout plan metadata', () => {
    const input = providerInputFromPayload(
      payloadOf({
        id: 'evt_checkout_without_plan',
        created: 1_790_000_050,
        type: 'checkout.session.completed',
        data: {
          object: {
            id: 'cs_without_plan',
            client_reference_id: 'wrk_starter',
            customer: 'cus_seed_starter_lab',
            subscription: 'sub_seed_starter_lab',
            metadata: { workspaceId: 'wrk_starter' }
          }
        }
      })
    )
    expect(input?.subscription).toMatchObject({
      workspaceId: 'wrk_starter',
      customerId: 'cus_seed_starter_lab',
      subscriptionId: 'sub_seed_starter_lab'
    })
  })

  it('reconciles the seat quantity from a subscription update', () => {
    const input = providerInputFromPayload(payloadOf(subscriptionUpdated))
    // No plan change rides a quantity update — the checkout already set it.
    expect(input?.subscription).toEqual({
      workspaceId: 'wrk_starter',
      customerId: 'cus_seed_starter_lab',
      subscriptionId: 'sub_seed_starter_lab',
      subscriptionItemId: 'si_seed_starter_lab',
      quantity: 6,
      deleted: undefined,
      detail: {
        source: 'customer.subscription.updated',
        providerEventId: 'evt_subscription_updated_seed',
        providerCreatedAt: '2026-09-21T14:13:40.000Z'
      }
    })
  })

  it('maps deletion with provider identities for stale metadata recovery', () => {
    const input = providerInputFromPayload(payloadOf(subscriptionDeleted))
    expect(input?.subscription).toEqual({
      workspaceId: 'wrk_starter',
      customerId: 'cus_seed_starter_lab',
      subscriptionId: 'sub_seed_starter_lab',
      subscriptionItemId: undefined,
      quantity: undefined,
      deleted: true,
      detail: {
        source: 'customer.subscription.deleted',
        providerEventId: 'evt_subscription_deleted_seed',
        providerCreatedAt: '2026-09-21T14:13:50.000Z'
      }
    })
  })

  it('records the first subscription state without a plan change', () => {
    const input = providerInputFromPayload(payloadOf(subscriptionCreated))
    expect(input?.subscription).toMatchObject({
      workspaceId: 'wrk_starter',
      subscriptionItemId: 'si_seed_starter_lab',
      quantity: 4
    })
  })

  it('ignores a valid envelope for an unhandled event type', () => {
    const input = providerInputFromPayload(
      payloadOf({
        id: 'evt_unhandled',
        created: 1_790_000_000,
        type: 'customer.created',
        data: { object: { customer: 'cus_seed_starter_lab' } }
      })
    )
    expect(input).toBeUndefined()
  })

  it('skips invalid JSON', () => {
    expect(providerInputFromPayload('{')).toBeUndefined()
  })

  it('forwards a handled event without workspace metadata for capability resolution', () => {
    const input = providerInputFromPayload(
      payloadOf({
        id: 'evt_subscription_missing_workspace',
        created: 1_790_000_040,
        type: 'customer.subscription.updated',
        data: {
          object: { id: 'sub_x', items: { data: [{ id: 'si_x', quantity: 2 }] } }
        }
      })
    )
    expect(input?.subscription).toMatchObject({
      customerId: undefined,
      subscriptionId: 'sub_x',
      subscriptionItemId: 'si_x',
      quantity: 2
    })
  })

  it('skips provider timestamps outside the supported epoch range', () => {
    for (const created of [1e100, -1, 1.5]) {
      const input = providerInputFromPayload(
        payloadOf({ ...subscriptionCreated, created })
      )
      expect(input).toBeUndefined()
    }
  })

  it('tolerates a malformed body as a skip, not a failure', () => {
    const input = providerInputFromPayload(
      payloadOf({ type: 'checkout.session.completed', data: 'nope' })
    )
    expect(input).toBeUndefined()
  })
})
