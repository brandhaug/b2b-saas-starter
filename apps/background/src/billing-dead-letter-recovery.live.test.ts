import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { eq } from 'drizzle-orm'
import { WideEventLoggerLive } from '@b2b-saas-starter/logger'
import { captureWorkerLogs } from './test/worker-logs.ts'
import { deliverSeatSync } from './seat-sync-consumer.ts'
import { reconcileBillingEffect } from './billing-reconciliation.ts'
import { operatorRetryMessage } from './test/billing.ts'
import {
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { billingSynchronization } from '@b2b-saas-starter/db/schema/billing'
import { Database } from '@b2b-saas-starter/db/service'
import { wireHttpClient } from '@b2b-saas-starter/failure/http-client'
import { expect, layer } from '@effect/vitest'
import { Effect, Layer } from 'effect'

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

    it.effect(
      'records one audit per operator request across primary and dead-letter redeliveries',
      () =>
        Effect.gen(function* () {
          const DB = yield* TestD1
          const db = yield* Database
          const env = {
            DB,
            STRIPE_SECRET_KEY: 'sk_test_x',
            STRIPE_PRICE_ID_TEAM: 'price_team_x'
          }
          const body = { ...operatorRetryMessage, workspaceId: 'wrk_live' }
          function readRequests() {
            return db
              .select({ id: auditEvents.id })
              .from(auditEvents)
              .where(eq(auditEvents.eventType, 'billing.sync_retry_requested'))
          }
          const provider = wireHttpClient(() =>
            Response.json({ data: [], has_more: false })
          )
          expect(
            yield* deliverSeatSync({ id: 'primary', body, attempts: 1 }, env).pipe(
              Effect.provide(provider)
            )
          ).toBe('ack')
          expect(
            yield* recoverBillingDeadLetter(
              { id: 'retry', body, attempts: 1 },
              env
            ).pipe(Effect.provide(provider))
          ).toBe('ack')
          expect(yield* readRequests()).toHaveLength(1)
          expect(
            yield* recoverBillingDeadLetter(
              {
                id: 'next',
                body: { ...body, operatorRequestId: 'request-two' },
                attempts: 1
              },
              env
            ).pipe(Effect.provide(provider))
          ).toBe('ack')
          expect(yield* readRequests()).toHaveLength(2)
        })
    )
  }
)

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('billing reconciliation', (it) => {
  it.effect(
    'emits a sanitized summary for an empty pass and conflicting customers',
    () =>
      Effect.gen(function* () {
        const DB = yield* TestD1
        const db = yield* Database
        const pass = captureWorkerLogs(
          reconcileBillingEffect(
            {
              DB,
              STRIPE_SECRET_KEY: 'sk_test_x',
              STRIPE_PRICE_ID_TEAM: 'price_team_x'
            },
            0
          ).pipe(
            Effect.provide(
              Layer.merge(
                wireHttpClient(() =>
                  Response.json({
                    data: [{ id: 'cus_a' }, { id: 'cus_b' }],
                    has_more: false
                  })
                ),
                WideEventLoggerLive
              )
            )
          )
        )
        expect((yield* pass).events).toMatchObject([
          {
            message: 'billing_reconciliation',
            annotations: {
              outcome: 'completed',
              count: 0,
              billingDriftCount: 0,
              billingConflictCount: 0,
              billingDelayedCount: 0
            }
          }
        ])
        yield* db.insert(billingSynchronization).values({
          workspaceId: WorkspaceId.make('wrk_live'),
          status: 'pending',
          updatedAt: '1970-01-01T00:00:00.000Z'
        })
        expect((yield* pass).events).toMatchObject([
          {
            message: 'billing_reconciliation',
            annotations: {
              outcome: 'completed',
              count: 1,
              billingDriftCount: 1,
              billingConflictCount: 1,
              billingDelayedCount: 0
            }
          }
        ])
        expect(
          yield* db
            .select({ status: billingSynchronization.status })
            .from(billingSynchronization)
        ).toEqual([{ status: 'conflict' }])
      })
  )
})
