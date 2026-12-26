import { UserId } from '@b2b-saas-starter/db/ids'
import {
  billingCheckoutClaims,
  billingSynchronization,
  workspaceSubscriptions
} from '@b2b-saas-starter/db/schema/billing'
import { Database } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, Redacted } from 'effect'
import { eq } from 'drizzle-orm'
import { expect, layer } from '@effect/vitest'

import { Billing } from './billing.ts'
import {
  auditsOf,
  baseClaim,
  reset,
  stripeFixture,
  withStripe,
  workspaceId
} from './checkout-test-fixtures.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'

const bindings = {
  billing: {
    secretKey: Redacted.make('sk_test_checkout'),
    priceIds: { team: 'price_team' }
  }
}

const actor = { userId: UserId.make('usr_owner') }

function syncRow(updatedAt: string): typeof billingSynchronization.$inferInsert {
  return {
    workspaceId,
    status: 'pending',
    updatedAt
  }
}

const seedPendingClaim = Effect.fn('checkoutRecovery.seedPendingClaim')(function* (
  id: string,
  ageHours = 0
) {
  yield* reset
  const db = yield* Database
  const now = yield* DateTime.now
  const createdAt = DateTime.formatIso(DateTime.add(now, { hours: -ageHours }))
  yield* db.insert(billingSynchronization).values(syncRow(DateTime.formatIso(now)))
  yield* db.insert(billingCheckoutClaims).values(
    baseClaim({
      id,
      idempotencyKey: `billing-checkout:${id}`,
      status: 'pending',
      stripeSessionId: null,
      checkoutUrl: null,
      createdAt,
      updatedAt: createdAt
    })
  )
  return db
})
layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('checkout recovery', (it) => {
  it.effect(
    'uses an operator customer and session hint to recover a pending claim when lists are inconclusive',
    () => {
      const fixture = stripeFixture({ checkoutListHasMore: true })
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const db = yield* seedPendingClaim('claim_operator')
            fixture.state.recoverySessions.push({
              id: 'cs_operator',
              url: 'https://checkout.stripe.com/c/pay/operator',
              status: 'open',
              expires_at: 4_000_000_000,
              customer: 'cus_checkout',
              subscription: null,
              metadata: { workspaceId, claimId: 'claim_operator' }
            })

            const billing = yield* Billing
            const result = yield* billing.reconcileWorkspace({
              workspaceId,
              recovery: {
                customerId: 'cus_checkout',
                checkoutSessionId: 'cs_operator'
              }
            })
            expect(result).toEqual({
              workspaceId,
              outcome: 'delayed',
              drift: ['checkout_pending']
            })
            expect(fixture.state.checkoutCreates).toBe(0)
            expect(fixture.state.checkoutListReads).toBe(0)
            const claim = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.id, 'claim_operator')))[0]
            expect(claim?.status).toBe('created')
            expect(claim?.stripeSessionId).toBe('cs_operator')
            expect(yield* auditsOf('billing.checkout_started')).toMatchObject([
              {
                actorUserId: null,
                actorType: 'system',
                metadata: {
                  checkoutSessionId: 'cs_operator',
                  reason: 'checkout_recovered'
                }
              }
            ])
            expect(
              yield* db
                .select()
                .from(workspaceSubscriptions)
                .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
            ).toHaveLength(0)
          }),
          actor,
          bindings
        )
      )
    }
  )

  it.effect(
    'keeps a mismatched session metadata hint as durable conflict evidence',
    () => {
      const fixture = stripeFixture()
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const db = yield* seedPendingClaim('claim_operator')
            fixture.state.recoverySessions.push({
              id: 'cs_foreign_workspace',
              url: 'https://checkout.stripe.com/c/pay/foreign',
              status: 'complete',
              expires_at: 4_000_000_000,
              customer: 'cus_checkout',
              subscription: 'sub_foreign',
              metadata: { workspaceId: 'wrk_other', claimId: 'claim_operator' }
            })

            const billing = yield* Billing
            const result = yield* billing.reconcileWorkspace({
              workspaceId,
              recovery: {
                customerId: 'cus_checkout',
                checkoutSessionId: 'cs_foreign_workspace'
              }
            })
            expect(result).toEqual({
              workspaceId,
              outcome: 'conflict',
              drift: ['checkout_recovery_required']
            })
            expect(fixture.state.checkoutCreates).toBe(0)
            const claim = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.id, 'claim_operator')))[0]
            expect(claim?.status).toBe('pending')
            expect(
              (yield* db
                .select()
                .from(billingSynchronization)
                .where(eq(billingSynchronization.workspaceId, workspaceId)))[0]
            ).toMatchObject({
              status: 'conflict',
              failureReason: 'checkout_recovery_required'
            })
          }),
          actor,
          bindings
        )
      )
    }
  )

  it.effect('keeps a foreign customer hint from linking or granting a claim', () => {
    const fixture = stripeFixture()
    return withStripe(
      fixture,
      inWorkspace(
        'live-lab',
        Effect.gen(function* () {
          const db = yield* seedPendingClaim('claim_operator')
          fixture.state.recoverySessions.push({
            id: 'cs_foreign_customer',
            url: 'https://checkout.stripe.com/c/pay/foreign-customer',
            status: 'complete',
            expires_at: 4_000_000_000,
            customer: 'cus_other',
            subscription: 'sub_other',
            metadata: { workspaceId, claimId: 'claim_operator' }
          })

          const billing = yield* Billing
          const result = yield* billing.reconcileWorkspace({
            workspaceId,
            recovery: {
              customerId: 'cus_checkout',
              checkoutSessionId: 'cs_foreign_customer'
            }
          })
          expect(result).toEqual({
            workspaceId,
            outcome: 'conflict',
            drift: ['customer_ownership_conflict']
          })
          expect(fixture.state.checkoutCreates).toBe(0)
          const claim = (yield* db
            .select()
            .from(billingCheckoutClaims)
            .where(eq(billingCheckoutClaims.id, 'claim_operator')))[0]
          expect(claim?.status).toBe('pending')
          expect(
            (yield* db
              .select()
              .from(billingSynchronization)
              .where(eq(billingSynchronization.workspaceId, workspaceId)))[0]
          ).toMatchObject({
            status: 'conflict',
            failureReason: 'customer_ownership_conflict'
          })
        }),
        actor,
        bindings
      )
    )
  })

  it.effect(
    'uses the complete customer list when an old claim has no known customer',
    () => {
      const fixture = stripeFixture({
        customersSince: [{ id: 'cus_checkout', metadata: { workspaceId } }]
      })
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const db = yield* seedPendingClaim('claim_old', 24)
            fixture.state.recoverySessions.push({
              id: 'cs_old',
              url: 'https://checkout.stripe.com/c/pay/old',
              status: 'open',
              expires_at: 4_000_000_000,
              customer: 'cus_checkout',
              subscription: null,
              metadata: { workspaceId, claimId: 'claim_old' }
            })

            const billing = yield* Billing
            const result = yield* billing.reconcileWorkspace({ workspaceId })
            expect(result).toEqual({
              workspaceId,
              outcome: 'delayed',
              drift: ['checkout_pending']
            })
            expect(fixture.state.customerListReads).toBe(1)
            expect(fixture.state.checkoutListReads).toBe(1)
            expect(fixture.state.checkoutCreates).toBe(0)
            const claim = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.id, 'claim_old')))[0]
            expect(claim?.status).toBe('created')
            expect(claim?.stripeSessionId).toBe('cs_old')
          }),
          actor,
          bindings
        )
      )
    }
  )
})
