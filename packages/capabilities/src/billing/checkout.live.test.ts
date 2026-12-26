import { UserId } from '@b2b-saas-starter/db/ids'
import {
  billingCheckoutClaims,
  billingProviderEvents,
  billingSynchronization,
  workspaceSubscriptions
} from '@b2b-saas-starter/db/schema/billing'
import { workspaceMembers } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, Fiber } from 'effect'
import * as TestClock from 'effect/testing/TestClock'
import { eq } from 'drizzle-orm'
import { expect, layer } from '@effect/vitest'

import { wireHttpClient } from '@b2b-saas-starter/failure/http-client'
import { contendForLease, gateStripeRequest } from './provider-test-fixtures.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { Billing } from './billing.ts'

import {
  auditsOf,
  baseClaim,
  checkoutInput,
  durable,
  reset,
  secretKey,
  stripeFixture,
  withStripe,
  workspaceId
} from './checkout-test-fixtures.ts'

const addMember = Effect.gen(function* () {
  const db = yield* Database
  yield* db.insert(workspaceMembers).values({
    id: 'mem_live_joiner_checkout',
    workspaceId,
    userId: UserId.make('usr_joiner'),
    role: 'member'
  })
})
layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('durable checkout', (it) => {
  it.effect(
    'serializes same-plan attempts and returns one hosted URL',
    () => {
      const fixture = stripeFixture()
      const gate = gateStripeRequest('/v1/checkout/sessions', fixture.fetch)
      return Effect.gen(function* () {
        yield* reset
        const results = yield* contendForLease(
          durable((checkout) => checkout(checkoutInput())),
          gate
        )
        expect(results.map((result) => result.url)).toEqual([
          'https://checkout.stripe.com/c/pay/checkout',
          'https://checkout.stripe.com/c/pay/checkout'
        ])
        expect(fixture.state.checkoutCreates).toBe(1)
        expect(fixture.state.customerCreates).toBe(1)
        expect(yield* auditsOf('billing.checkout_started')).toHaveLength(1)
      }).pipe(Effect.provide(wireHttpClient(gate.fetch)))
    },
    20_000
  )

  it.effect('rejects a competing plan while the original claim is open', () => {
    const fixture = stripeFixture()
    return withStripe(
      fixture,
      Effect.gen(function* () {
        yield* reset
        yield* durable((checkout) => checkout(checkoutInput()))
        const error = yield* Effect.flip(
          durable((checkout) =>
            checkout(
              checkoutInput({ planId: 'enterprise', priceId: 'price_enterprise' })
            )
          )
        )
        expect(error).toMatchObject({ reason: 'checkout_in_progress' })
        expect(fixture.state.checkoutCreates).toBe(1)
      })
    )
  })

  it.effect(
    'retries provider success with the claim values after a finalization failure',
    () => {
      const fixture = stripeFixture()
      return withStripe(
        fixture,
        durable(
          (checkout, db) =>
            Effect.gen(function* () {
              yield* reset
              const first = checkoutInput({
                quantity: 2,
                successUrl: 'https://example.test/original-success',
                cancelUrl: 'https://example.test/original-cancel'
              })
              yield* Effect.flip(checkout(first))
              const second = yield* checkout(
                checkoutInput({
                  quantity: 99,
                  successUrl: 'https://attacker.example/success',
                  cancelUrl: 'https://attacker.example/cancel'
                })
              )
              expect(second.url).toBe('https://checkout.stripe.com/c/pay/checkout')
              expect(fixture.state.checkoutCreates).toBe(2)
              const secondBody = new URLSearchParams(fixture.state.checkoutBodies[1])
              expect(secondBody.get('line_items[0][quantity]')).toBe('2')
              expect(secondBody.get('success_url')).toBe(
                'https://example.test/original-success'
              )
              expect(secondBody.get('cancel_url')).toBe(
                'https://example.test/original-cancel'
              )
              const [claim] = yield* db
                .select()
                .from(billingCheckoutClaims)
                .where(eq(billingCheckoutClaims.workspaceId, workspaceId))
              expect(claim?.idempotencyKey).toMatch(/^billing-checkout:.+/)
              expect(fixture.state.checkoutIdempotencyKeys).toEqual([
                claim?.idempotencyKey,
                claim?.idempotencyKey
              ])
            }),
          { failFinalization: true }
        )
      )
    }
  )

  it.effect(
    'recovers a provider-created session by claim metadata without a duplicate POST',
    () => {
      const fixture = stripeFixture({ exposeCreatedSessionOnList: true })
      return withStripe(
        fixture,
        durable(
          (checkout, db) =>
            Effect.gen(function* () {
              yield* reset
              yield* Effect.flip(checkout(checkoutInput()))
              expect(fixture.state.checkoutCreates).toBe(1)
              expect(fixture.state.recoverySessions).toHaveLength(1)

              const retry = yield* checkout(
                checkoutInput({
                  quantity: 99,
                  successUrl: 'https://attacker.example/success',
                  cancelUrl: 'https://attacker.example/cancel'
                })
              )
              expect(retry.url).toBe('https://checkout.stripe.com/c/pay/checkout')
              expect(fixture.state.checkoutCreates).toBe(1)
              expect(fixture.state.checkoutListReads).toBe(1)
              const claim = (yield* db
                .select()
                .from(billingCheckoutClaims)
                .where(eq(billingCheckoutClaims.workspaceId, workspaceId)))[0]
              expect(claim?.status).toBe('created')
              expect(claim?.stripeSessionId).toBe('cs_checkout')
              expect(claim?.quantity).toBe(1)
              expect(claim?.successUrl).toBe('https://example.test/success')
            }),
          { failFinalization: true }
        )
      )
    }
  )

  it.effect(
    'opens the portal for an existing subscription and a completed checkout',
    () => {
      const existingFixture = stripeFixture()
      const existing = withStripe(
        existingFixture,
        durable((checkout, db) =>
          Effect.gen(function* () {
            yield* reset
            yield* db.insert(workspaceSubscriptions).values({
              workspaceId,
              stripeCustomerId: 'cus_checkout',
              stripeSubscriptionId: 'sub_existing',
              stripeSubscriptionItemId: 'si_existing',
              seatQuantity: 1,
              updatedAt: '2026-09-07T00:00:00.000Z'
            })
            const result = yield* checkout(checkoutInput())
            expect(result.url).toContain('billing.stripe.com')
            expect(existingFixture.state.checkoutCreates).toBe(0)
            expect(existingFixture.state.portalCreates).toBe(1)
          })
        )
      )
      const completedFixture = stripeFixture({
        checkoutStatus: 'complete',
        checkoutSubscription: 'sub_completed',
        checkoutUrl: null,
        customerSubscriptions: [
          {
            id: 'sub_completed',
            customer: 'cus_checkout',
            status: 'active',
            itemId: 'si_completed',
            quantity: 1
          }
        ]
      })
      const completed = withStripe(
        completedFixture,
        durable((checkout, db) =>
          Effect.gen(function* () {
            yield* reset
            yield* db.insert(billingCheckoutClaims).values(baseClaim())
            const result = yield* checkout(checkoutInput())
            expect(result.url).toContain('billing.stripe.com')
            expect(completedFixture.state.checkoutCreates).toBe(0)
            expect(completedFixture.state.portalCreates).toBe(1)
            const claim = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.id, 'claim_existing')))[0]
            expect(claim?.status).toBe('completed')
          })
        )
      )
      return Effect.gen(function* () {
        yield* existing
        yield* completed
      })
    }
  )

  it.effect(
    'keeps an expired uncertain session claim open without creating a duplicate',
    () => {
      const fixture = stripeFixture({
        checkoutStatus: 'open',
        checkoutExpiresAt: 1_700_000_000
      })
      return withStripe(
        fixture,
        durable((checkout, db) =>
          Effect.gen(function* () {
            yield* reset
            yield* db.insert(billingCheckoutClaims).values(baseClaim())
            const result = yield* checkout(checkoutInput())
            expect(result.url).toBe('https://checkout.stripe.com/c/pay/claim')
            expect(fixture.state.checkoutCreates).toBe(0)
            const rows = yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.workspaceId, workspaceId))
            expect(rows).toHaveLength(1)
            expect(rows[0]?.status).toBe('created')
          })
        )
      )
    }
  )

  it.effect(
    'retires an expired session with no URL before creating the next claim',
    () => {
      const fixture = stripeFixture({
        checkoutStatus: 'expired',
        checkoutUrl: null
      })
      return withStripe(
        fixture,
        durable((checkout, db) =>
          Effect.gen(function* () {
            yield* reset
            yield* db.insert(billingCheckoutClaims).values(baseClaim())
            const result = yield* checkout(checkoutInput())
            expect(result.url).toBe('https://checkout.stripe.com/c/pay/checkout')
            expect(fixture.state.checkoutCreates).toBe(1)
            const claims = yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.workspaceId, workspaceId))
            expect(claims).toHaveLength(2)
            expect(claims.find((claim) => claim.id === 'claim_existing')?.status).toBe(
              'expired'
            )
            expect(claims.filter((claim) => claim.status === 'created')).toHaveLength(1)
          })
        )
      )
    }
  )

  it.effect(
    'allows a new checkout after a completed claim and later subscription cancellation',
    () => {
      const fixture = stripeFixture({
        checkoutStatus: 'complete',
        checkoutSubscription: 'sub_existing',
        checkoutUrl: null
      })
      return withStripe(
        fixture,
        durable((checkout, db) =>
          Effect.gen(function* () {
            yield* reset
            yield* db.insert(workspaceSubscriptions).values({
              workspaceId,
              stripeCustomerId: 'cus_checkout',
              stripeSubscriptionId: 'sub_existing',
              stripeSubscriptionItemId: 'si_existing',
              seatQuantity: 1,
              updatedAt: '2026-09-07T00:00:00.000Z'
            })
            yield* db.insert(billingCheckoutClaims).values(baseClaim())

            const portal = yield* checkout(checkoutInput())
            expect(portal.url).toContain('billing.stripe.com')
            const completedClaim = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.id, 'claim_existing')))[0]
            expect(completedClaim?.status).toBe('completed')

            fixture.state.checkoutStatus = 'open'
            fixture.state.subscriptionStatus = 'canceled'
            fixture.state.customerSubscriptions = []
            const next = yield* checkout(checkoutInput())
            expect(next.url).toBe('https://checkout.stripe.com/c/pay/checkout')
            expect(fixture.state.checkoutCreates).toBe(1)
            expect(fixture.state.portalCreates).toBe(1)
          })
        )
      )
    }
  )

  it.effect('rejects checkout when the provider customer metadata is missing', () => {
    const fixture = stripeFixture({ customerMetadata: null })
    return withStripe(
      fixture,
      durable((checkout) =>
        Effect.gen(function* () {
          yield* reset
          const error = yield* Effect.flip(checkout(checkoutInput()))
          expect(error).toMatchObject({ reason: 'customer_ownership_conflict' })
          expect(fixture.state.checkoutCreates).toBe(0)
          expect(fixture.state.portalCreates).toBe(0)
        })
      )
    )
  })

  it.effect(
    'rejects the public portal when customer ownership metadata mismatches',
    () => {
      const fixture = stripeFixture({ customerMetadata: { workspaceId: 'wrk_other' } })
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            yield* reset
            const db = yield* Database
            yield* db.insert(workspaceSubscriptions).values({
              workspaceId,
              stripeCustomerId: 'cus_checkout',
              stripeSubscriptionId: 'sub_existing',
              stripeSubscriptionItemId: 'si_existing',
              seatQuantity: 1,
              updatedAt: '2026-09-07T00:00:00.000Z'
            })
            const billing = yield* Billing
            const error = yield* Effect.flip(
              billing.startPortalSession({ returnUrl: 'https://example.test/billing' })
            )
            expect(error).toMatchObject({ reason: 'customer_ownership_conflict' })
            expect(fixture.state.portalCreates).toBe(0)
          }),
          { userId: UserId.make('usr_owner') },
          { billing: { secretKey, priceIds: { team: 'price_team' } } }
        )
      )
    }
  )

  it.effect(
    'rejects checkout and portal when Stripe reports multiple active subscriptions',
    () => {
      const fixture = stripeFixture({
        customerSubscriptions: [
          { id: 'sub_one', customer: 'cus_checkout', status: 'active' },
          { id: 'sub_two', customer: 'cus_checkout', status: 'trialing' }
        ]
      })
      return withStripe(
        fixture,
        Effect.gen(function* () {
          yield* durable((checkout, db) =>
            Effect.gen(function* () {
              yield* reset
              yield* db.insert(workspaceSubscriptions).values({
                workspaceId,
                stripeCustomerId: 'cus_checkout',
                stripeSubscriptionId: 'sub_existing',
                stripeSubscriptionItemId: 'si_existing',
                seatQuantity: 1,
                updatedAt: '2026-09-07T00:00:00.000Z'
              })
              const error = yield* Effect.flip(checkout(checkoutInput()))
              expect(error).toMatchObject({ reason: 'multiple_subscriptions' })
            })
          )
          expect(fixture.state.checkoutCreates).toBe(0)

          yield* inWorkspace(
            'live-lab',
            Effect.gen(function* () {
              yield* reset
              const db = yield* Database
              yield* db.insert(workspaceSubscriptions).values({
                workspaceId,
                stripeCustomerId: 'cus_checkout',
                stripeSubscriptionId: 'sub_existing',
                stripeSubscriptionItemId: 'si_existing',
                seatQuantity: 1,
                updatedAt: '2026-09-07T00:00:00.000Z'
              })
              const billing = yield* Billing
              const error = yield* Effect.flip(
                billing.startPortalSession({
                  returnUrl: 'https://example.test/billing'
                })
              )
              expect(error).toMatchObject({ reason: 'multiple_subscriptions' })
            }),
            { userId: UserId.make('usr_owner') },
            { billing: { secretKey, priceIds: { team: 'price_team' } } }
          )
          expect(fixture.state.portalCreates).toBe(0)
        })
      )
    }
  )

  it.effect(
    'keeps a known-customer handoff delayed and retries it after the fifteen-minute signal window',
    () => {
      const fixture = stripeFixture({ checkoutCreateFailure: true })
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            yield* reset
            const db = yield* Database
            const now = DateTime.formatIso(yield* DateTime.now)
            yield* db.insert(workspaceSubscriptions).values({
              workspaceId,
              stripeCustomerId: 'cus_checkout',
              stripeSubscriptionId: null,
              stripeSubscriptionItemId: null,
              seatQuantity: 0,
              updatedAt: now
            })
            yield* db.insert(billingSynchronization).values({
              workspaceId,
              status: 'pending',
              updatedAt: now
            })
            const billing = yield* Billing
            const firstFailure = yield* Effect.flip(
              billing.startCheckout({
                planId: 'team',
                successUrl: 'https://example.test/success',
                cancelUrl: 'https://example.test/cancel'
              })
            )
            expect(firstFailure.reason).toBe('stripe request failed')
            expect(fixture.state.checkoutCreates).toBe(0)

            const pending = (yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.workspaceId, workspaceId)))[0]
            expect(pending?.stripeSessionId).toBeNull()
            expect(pending?.failureReason).toBe('stripe request failed')

            const delayed = yield* billing.reconcileWorkspace({ workspaceId })
            expect(delayed).toEqual({
              workspaceId,
              outcome: 'delayed',
              drift: ['checkout_pending']
            })
            const firstSync = (yield* db
              .select()
              .from(billingSynchronization)
              .where(eq(billingSynchronization.workspaceId, workspaceId)))[0]
            expect(firstSync?.status).toBe('delayed')
            expect(firstSync?.failureReason).toBe('checkout_pending')
            expect(firstSync?.unresolvedSince).toBeTruthy()
            const unresolvedSince = firstSync?.unresolvedSince

            yield* TestClock.adjust('15 minutes')
            const retried = yield* billing.reconcileBatch({ limit: 1 })
            expect(retried).toEqual([
              { workspaceId, outcome: 'delayed', drift: ['checkout_pending'] }
            ])
            const secondSync = (yield* db
              .select()
              .from(billingSynchronization)
              .where(eq(billingSynchronization.workspaceId, workspaceId)))[0]
            expect(secondSync?.failureCount).toBe(3)
            expect(secondSync?.unresolvedSince).toBe(unresolvedSince)
            expect(secondSync?.nextAttemptAt).toBeTruthy()
            const event = {
              providerEventId: 'evt_handoff',
              workspaceId,
              eventType: 'checkout.session.completed',
              subscription: { customerId: 'cus_checkout' }
            }
            const evidence = db
              .select()
              .from(billingProviderEvents)
              .where(eq(billingProviderEvents.providerEventId, event.providerEventId))
            expect((yield* billing.processProviderEvent(event)).outcome).toBe('delayed')
            expect((yield* evidence)[0]).toMatchObject({
              status: 'failed',
              failureReason: 'checkout_pending'
            })
            fixture.state.customerSubscriptions.push({
              id: 'sub_sync',
              customer: 'cus_checkout',
              status: 'active',
              itemId: 'si_sync',
              quantity: 1
            })
            expect((yield* billing.processProviderEvent(event)).outcome).toBe('applied')
            expect((yield* evidence)[0]?.status).toBe('completed')
            expect((yield* billing.synchronizationStatus).status).toBe('delayed')
          }),
          { userId: UserId.make('usr_owner') },
          { billing: { secretKey, priceIds: { team: 'price_team' } } }
        )
      )
    }
  )

  it.effect('converges seats when membership changes during the checkout POST', () => {
    const fixture = stripeFixture()
    const gate = gateStripeRequest('/v1/checkout/sessions', fixture.fetch)
    return inWorkspace(
      'live-lab',
      Effect.scoped(
        Effect.gen(function* () {
          yield* reset
          const billing = yield* Billing
          const checkout = yield* Effect.forkScoped(
            billing.startCheckout({
              planId: 'team',
              successUrl: 'https://example.test/success',
              cancelUrl: 'https://example.test/cancel'
            })
          )
          yield* gate.started
          yield* addMember
          yield* gate.release
          yield* Fiber.join(checkout)
          expect(fixture.state.checkoutBodies).toHaveLength(1)
          expect(
            new URLSearchParams(fixture.state.checkoutBodies[0]).get(
              'line_items[0][quantity]'
            )
          ).toBe('1')
          fixture.state.customerSubscriptions.push({
            id: 'sub_sync',
            customer: 'cus_checkout',
            status: 'active',
            itemId: 'si_sync',
            quantity: 1
          })
          expect(
            yield* billing.syncSeats({ workspaceId, reason: 'member_added' })
          ).toEqual({ outcome: 'synced', quantity: 2 })
          expect(fixture.state.seatQuantities).toEqual([2])
        }).pipe(Effect.ensuring(gate.release))
      ),
      undefined,
      { billing: { secretKey, priceIds: { team: 'price_team' } } }
    ).pipe(Effect.provide(wireHttpClient(gate.fetch)))
  })

  it.effect('audits checkout, seat changes and portal sessions through Billing', () => {
    const fixture = stripeFixture()
    return withStripe(
      fixture,
      inWorkspace(
        'live-lab',
        Effect.gen(function* () {
          yield* reset
          const db = yield* Database
          const billing = yield* Billing
          const [checkout] = yield* Effect.all(
            [
              billing.startCheckout({
                planId: 'team',
                successUrl: 'https://example.test/success',
                cancelUrl: 'https://example.test/cancel'
              }),
              db.insert(workspaceMembers).values({
                id: 'mem_live_reconcile_joiner',
                workspaceId,
                userId: UserId.make('usr_joiner'),
                role: 'member'
              })
            ],
            { concurrency: 'unbounded' }
          )
          expect(checkout.url).toContain('checkout.stripe.com')
          expect(yield* auditsOf('billing.checkout_started')).toMatchObject([
            {
              actorUserId: 'usr_owner',
              actorType: 'user',
              targetId: workspaceId,
              metadata: { planId: 'team', checkoutSessionId: 'cs_checkout' }
            }
          ])
          fixture.state.customerSubscriptions.push({
            id: 'sub_sync',
            customer: 'cus_checkout',
            status: 'active',
            itemId: 'si_sync',
            quantity: 1
          })
          const synced = yield* billing.syncSeats({
            workspaceId,
            reason: 'checkout_test'
          })
          expect(synced.outcome).toBe('synced')
          expect(synced.quantity).toBe(2)
          expect(fixture.state.seatQuantities).toEqual([2])
          expect(yield* auditsOf('billing.seats_changed')).toMatchObject([
            {
              actorUserId: null,
              actorType: 'system',
              targetId: workspaceId,
              metadata: { quantity: 2, reason: 'checkout_test' }
            }
          ])
          const portal = yield* billing.startPortalSession({
            returnUrl: 'https://example.test/billing'
          })
          expect(portal.url).toContain('billing.stripe.com')
          expect(yield* auditsOf('billing.portal_opened')).toMatchObject([
            {
              actorUserId: 'usr_owner',
              actorType: 'user',
              targetId: workspaceId,
              metadata: { customerId: 'cus_checkout' }
            }
          ])
        }),
        { userId: UserId.make('usr_owner') },
        { billing: { secretKey, priceIds: { team: 'price_team' } } }
      )
    )
  })
  it.effect(
    'refuses annual-only checkout before calling Stripe but keeps portal access',
    () => {
      const fixture = stripeFixture()
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            yield* reset
            const billing = yield* Billing
            expect(yield* billing.configured).toBe(false)
            expect(
              (yield* Effect.flip(
                billing.startCheckout({
                  planId: 'team',
                  interval: 'year',
                  successUrl: 'https://example.test/success',
                  cancelUrl: 'https://example.test/cancel'
                })
              )).reason
            ).toBe('provider_not_configured')
            expect(fixture.fetch).not.toHaveBeenCalled()
            const db = yield* Database
            yield* db.insert(workspaceSubscriptions).values({
              workspaceId,
              stripeCustomerId: 'cus_checkout',
              updatedAt: DateTime.formatIso(yield* DateTime.now)
            })
            expect(
              (yield* billing.startPortalSession({
                returnUrl: 'https://example.test/billing'
              })).url
            ).toContain('billing.stripe.com')
          }),
          undefined,
          { billing: { secretKey, annualPriceIds: { team: 'price_team_annual' } } }
        )
      )
    }
  )

  it.effect(
    'creates annual checkout with current seats and fences monthly competition',
    () => {
      const fixture = stripeFixture()
      return withStripe(
        fixture,
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            yield* reset
            yield* addMember
            const billing = yield* Billing
            yield* billing.startCheckout({
              planId: 'team',
              interval: 'year',
              successUrl: 'https://example.test/success',
              cancelUrl: 'https://example.test/cancel'
            })
            const body = new URLSearchParams(fixture.state.checkoutBodies[0])
            expect(body.get('line_items[0][price]')).toBe('price_team_annual')
            expect(body.get('line_items[0][quantity]')).toBe('2')
            const db = yield* Database
            const claims = yield* db
              .select()
              .from(billingCheckoutClaims)
              .where(eq(billingCheckoutClaims.workspaceId, workspaceId))
            expect(claims[0]?.priceId).toBe('price_team_annual')
            expect(claims[0]?.quantity).toBe(2)
            const error = yield* Effect.flip(
              billing.startCheckout({
                planId: 'team',
                interval: 'month',
                successUrl: 'https://example.test/success',
                cancelUrl: 'https://example.test/cancel'
              })
            )
            expect(error.reason).toBe('checkout_in_progress')
            expect(fixture.state.checkoutCreates).toBe(1)
          }),
          undefined,
          {
            billing: {
              secretKey,
              priceIds: { team: 'price_team' },
              annualPriceIds: { team: 'price_team_annual' }
            }
          }
        )
      )
    }
  )
})
