import {
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { billingSynchronization } from '@b2b-saas-starter/db/schema/billing'
import { Database } from '@b2b-saas-starter/db/service'
import { wireHttpClient } from '@b2b-saas-starter/failure/http-client'
import { expect, layer } from '@effect/vitest'
import { Effect } from 'effect'

import { recoverBillingDeadLetter } from './billing-dead-letter-consumer.ts'

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'recoverBillingDeadLetter',
  (it) => {
    it.effect('acks a recovered dead letter', () =>
      Effect.gen(function* () {
        const DB = yield* TestD1
        const requested: Array<string> = []
        const outcome = yield* recoverBillingDeadLetter(
          {
            id: 'billing-dlq-ok',
            body: {
              kind: 'billing.seat_sync',
              workspaceId: 'wrk_live',
              reason: 'member_added'
            },
            attempts: 1
          },
          { DB, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRICE_ID_TEAM: 'price_team_x' }
        ).pipe(
          // Stripe holds no customer for the workspace, so there is no drift.
          Effect.provide(
            wireHttpClient((url) => {
              requested.push(new URL(url).pathname)
              return Response.json({ data: [], has_more: false })
            })
          )
        )
        expect(outcome).toBe('ack')
        expect(requested).toEqual(['/v1/customers/search'])
        const db = yield* Database
        const synchronizations = yield* db
          .select({
            workspaceId: billingSynchronization.workspaceId,
            status: billingSynchronization.status
          })
          .from(billingSynchronization)
        expect(synchronizations).toEqual([
          { workspaceId: 'wrk_live', status: 'current' }
        ])
      })
    )
  }
)
