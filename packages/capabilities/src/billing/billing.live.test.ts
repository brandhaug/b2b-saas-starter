import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { workspaceSubscriptions } from '@b2b-saas-starter/db/schema/billing'
import { Database } from '@b2b-saas-starter/db/service'
import { eq } from 'drizzle-orm'
import { Effect, Logger, Redacted } from 'effect'
import { workspaceMembers } from '@b2b-saas-starter/db/schema/workspaces'
import { withRequestScope } from '@b2b-saas-starter/logger'
import { diagnosticAnnotations } from '@b2b-saas-starter/logger/sanitization'
import { describe, expect, layer } from '@effect/vitest'

import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { Billing } from './billing.ts'

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('live billing', (it) => {
  describe('live billing', () => {
    it.effect('resolves the workspace plan from the catalog', () =>
      Effect.gen(function* () {
        const plan = yield* inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const billing = yield* Billing
            return yield* billing.currentPlan
          })
        )
        // The fixture rows carry no explicit `planId`, so the catalog's
        // fallback applies.
        expect(plan.id).toBe('starter')
      })
    )

    it.effect('startCheckout fails provider_not_configured with unset env', () =>
      Effect.gen(function* () {
        const error = yield* inWorkspace(
          'live-lab',
          Effect.flip(
            Effect.gen(function* () {
              const billing = yield* Billing
              return yield* billing.startCheckout({
                planId: 'team',
                successUrl: 'https://x.test/s',
                cancelUrl: 'https://x.test/c'
              })
            })
          )
        )
        expect(error.reason).toBe('provider_not_configured')
      })
    )
  })
  describe('live seat sync', () => {
    it.effect('skips seat sync for a workspace with no subscription row', () =>
      Effect.gen(function* () {
        const result = yield* inWorkspace(
          'other-lab',
          Effect.gen(function* () {
            const billing = yield* Billing
            return yield* billing.syncSeats({
              workspaceId: WorkspaceId.make('wrk_other'),
              reason: 'member_added'
            })
          })
        )
        expect(result).toEqual({ outcome: 'no_subscription', quantity: null })
      })
    )

    it.effect('answers provider_not_configured when Stripe is unset', () =>
      Effect.gen(function* () {
        const db = yield* Database
        yield* db.insert(workspaceSubscriptions).values({
          workspaceId: WorkspaceId.make('wrk_live'),
          stripeCustomerId: 'cus_unset_config',
          stripeSubscriptionId: 'sub_unset_config',
          stripeSubscriptionItemId: 'si_unset_config',
          seatQuantity: 0,
          updatedAt: '2026-07-03T09:00:00.000Z'
        })
        const result = yield* inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const billing = yield* Billing
            return yield* billing.syncSeats({
              workspaceId: WorkspaceId.make('wrk_live'),
              reason: 'member_added'
            })
          })
        )
        expect(result).toEqual({ outcome: 'provider_not_configured', quantity: null })
      })
    )

    it.effect('treats a partial Stripe config as provider_not_configured', () =>
      Effect.gen(function* () {
        const db = yield* Database
        yield* db.insert(workspaceSubscriptions).values({
          workspaceId: WorkspaceId.make('wrk_other'),
          stripeCustomerId: 'cus_partial_config',
          stripeSubscriptionId: 'sub_partial_config',
          stripeSubscriptionItemId: 'si_partial_config',
          seatQuantity: 1,
          updatedAt: '2026-07-03T09:00:00.000Z'
        })
        const result = yield* inWorkspace(
          'other-lab',
          Effect.gen(function* () {
            const billing = yield* Billing
            return yield* billing.syncSeats({
              workspaceId: WorkspaceId.make('wrk_other'),
              reason: 'member_added'
            })
          }),
          undefined,
          { billing: { secretKey: Redacted.make('sk_partial_config'), priceIds: {} } }
        )
        expect(result).toEqual({ outcome: 'provider_not_configured', quantity: null })
      })
    )

    it.effect('needs no provider when the seat item is missing or already right', () =>
      Effect.gen(function* () {
        const db = yield* Database
        const workspaceId = WorkspaceId.make('wrk_member_contract')
        const members = yield* db.$count(
          workspaceMembers,
          eq(workspaceMembers.workspaceId, workspaceId)
        )
        yield* db.insert(workspaceSubscriptions).values({
          workspaceId,
          stripeCustomerId: 'cus_seat_item',
          stripeSubscriptionId: 'sub_seat_item',
          seatQuantity: members,
          updatedAt: '2026-07-03T09:00:00.000Z'
        })
        const sync = inWorkspace(
          'member-contract-lab',
          Effect.flatMap(Billing, (billing) =>
            billing.syncSeats({ workspaceId, reason: 'member_added' })
          )
        )
        expect(yield* sync).toEqual({ outcome: 'no_seat_item', quantity: null })
        yield* db
          .update(workspaceSubscriptions)
          .set({ stripeSubscriptionItemId: 'si_seat_item' })
          .where(eq(workspaceSubscriptions.workspaceId, workspaceId))
        expect(yield* sync).toEqual({
          outcome: 'quantity_unchanged',
          quantity: members
        })
      })
    )
  })

  describe('live billing portal', () => {
    const openPortal = Effect.flatMap(Billing, (billing) =>
      billing
        .startPortalSession({ returnUrl: 'https://x.test/billing' })
        .pipe(Effect.flip)
    )

    it.effect('refuses without a provider, and before the first checkout', () =>
      Effect.gen(function* () {
        expect(yield* inWorkspace('capped-lab', openPortal)).toMatchObject({
          reason: 'provider_not_configured'
        })
        expect(
          yield* inWorkspace('capped-lab', openPortal, undefined, {
            billing: {
              secretKey: Redacted.make('sk_portal'),
              priceIds: { team: 'price_team', enterprise: 'price_enterprise' }
            }
          })
        ).toMatchObject({ reason: 'no_billing_profile' })
        expect(
          yield* inWorkspace(
            'capped-lab',
            Effect.flatMap(Billing, (billing) =>
              billing.workspaceDeletionAllowed(WorkspaceId.make('wrk_capped'))
            )
          )
        ).toBe(true)
      })
    )
  })

  describe('live billing wide event', () => {
    it.effect('records the resolved plan once per request', () => {
      const records: Array<unknown> = []
      const capture = Logger.layer([
        Logger.map(Logger.formatStructured, (record) =>
          records.push(diagnosticAnnotations(record.annotations))
        )
      ])
      return inWorkspace(
        'dev-contract-lab',
        Effect.gen(function* () {
          const billing = yield* Billing
          yield* withRequestScope(
            { service: 'web', event: 'billing.plan' },
            billing.currentPlanForWorkspace(WorkspaceId.make('wrk_dev_contract'))
          )
          expect(records).toHaveLength(1)
          expect(records[0]).toMatchObject({
            workspaceId: 'wrk_dev_contract',
            plan: 'team',
            status: 'ok'
          })
        }).pipe(Effect.provide(capture))
      )
    })
  })
})
