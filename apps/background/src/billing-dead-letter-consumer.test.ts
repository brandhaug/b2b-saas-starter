import { withTriggerScope, WideEventLoggerLive } from '@b2b-saas-starter/logger'
import { captureWorkerLogs } from './test/worker-logs.ts'
import { processSeatSyncMessage } from './seat-sync-consumer.ts'
import { type ReconcileWorkspaceInput } from '@b2b-saas-starter/capabilities/billing/billing'
import { type RecordAuditEventInput } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import {
  stubBilling,
  stubAudit,
  failingBillingEnv,
  operatorRetryMessage
} from './test/billing.ts'
import { BillingQueueMessage } from '@b2b-saas-starter/capabilities/billing/seat-sync'
import { Effect, Layer, Logger } from 'effect'
import { describe, expect, it } from '@effect/vitest'

import {
  processBillingDeadLetterMessage,
  recoverBillingDeadLetter
} from './billing-dead-letter-consumer.ts'
import { readDelivery } from './queue-consumer.ts'

function recoveryLayer(
  reconciles: Array<ReconcileWorkspaceInput>,
  providerEvents: Array<string> = [],
  audit: Array<RecordAuditEventInput> = []
) {
  return Layer.merge(
    stubBilling({
      reconciles,
      providerEvents,
      configured: true,
      reconciliation: 'repaired'
    }),
    stubAudit(audit)
  )
}
describe('processBillingDeadLetterMessage', () => {
  it.effect('reconciles an exhausted message before acknowledging it', () =>
    Effect.gen(function* () {
      const calls: Array<ReconcileWorkspaceInput> = []
      const delivery = readDelivery(BillingQueueMessage, {
        id: 'billing-dlq-1',
        attempts: 1,
        body: seatSyncBody
      })
      const outcome = yield* processBillingDeadLetterMessage(delivery).pipe(
        Effect.provide(recoveryLayer(calls))
      )
      expect(outcome).toBe('ack')
      expect(calls).toEqual([{ workspaceId: 'wrk_starter' }])
    })
  )

  it.effect(
    'keeps operator evidence on an exhausted retry and requires both identities',
    () =>
      Effect.gen(function* () {
        const calls: Array<ReconcileWorkspaceInput> = []
        const audit: Array<RecordAuditEventInput> = []
        const recovery = { customerId: 'cus_dlq', checkoutSessionId: 'cs_dlq' }
        const body = { ...operatorRetryMessage, recovery }
        function recover(input: unknown) {
          return processBillingDeadLetterMessage(
            readDelivery(BillingQueueMessage, { id: 'dlq', body: input, attempts: 1 })
          ).pipe(Effect.provide(recoveryLayer(calls, [], audit)))
        }
        expect(
          yield* recover({
            ...seatSyncBody,
            reason: 'operator_retry',
            operatorId: body.operatorId
          })
        ).toBe('ack')
        expect(
          yield* recover({
            ...seatSyncBody,
            reason: 'operator_retry',
            operatorRequestId: body.operatorRequestId
          })
        ).toBe('ack')
        expect(yield* recover({ ...body, operatorId: '  ' })).toBe('ack')
        expect(yield* recover({ ...body, operatorRequestId: '  ' })).toBe('ack')
        expect(calls).toEqual([])
        expect(audit).toEqual([])
        expect(yield* recover(body)).toBe('ack')
        expect(calls).toEqual([
          { workspaceId: body.workspaceId, reason: 'operator_retry', recovery }
        ])
        expect(audit).toMatchObject([
          {
            operatorRequestId: body.operatorRequestId,
            eventType: 'billing.sync_retry_requested',
            workspaceId: body.workspaceId,
            metadata: {
              ...recovery,
              reason: 'operator_retry',
              operatorId: body.operatorId
            }
          }
        ])
      })
  )

  it.effect('acknowledges malformed dead letters without provider work', () =>
    Effect.gen(function* () {
      const calls: Array<ReconcileWorkspaceInput> = []
      const delivery = readDelivery(BillingQueueMessage, {
        id: 'billing-dlq-2',
        attempts: 1,
        body: { malformed: true }
      })
      const outcome = yield* processBillingDeadLetterMessage(delivery).pipe(
        Effect.provide(recoveryLayer(calls))
      )
      expect(outcome).toBe('ack')
      expect(calls).toEqual([])
    })
  )

  it.effect('processes a provider event dead letter before acknowledging', () =>
    Effect.gen(function* () {
      const calls: Array<ReconcileWorkspaceInput> = []
      const providerEvents: Array<string> = []
      const delivery = readDelivery(BillingQueueMessage, {
        id: 'billing-dlq-provider',
        attempts: 1,
        body: {
          kind: 'billing.provider_event',
          providerEventId: 'evt_dlq',
          eventType: 'customer.subscription.updated',
          workspaceId: 'wrk_starter'
        }
      })
      for (const [event, consume] of [
        ['seat_sync', processSeatSyncMessage],
        ['billing_dead_letter', processBillingDeadLetterMessage]
      ] as const) {
        const { value, events } = yield* captureWorkerLogs(
          withTriggerScope(
            { service: 'background', event },
            consume(delivery).pipe(Effect.provide(recoveryLayer(calls, providerEvents)))
          ).pipe(Effect.provide(WideEventLoggerLive))
        )
        expect(value).toBe('ack')
        expect(events).toMatchObject([{ annotations: { stripeEventId: 'evt_dlq' } }])
      }
      expect(calls).toEqual([])
      expect(providerEvents).toEqual(['evt_dlq', 'evt_dlq'])
    })
  )
})

/** The seat-sync dead letter every case below recovers, or fails to. */
const seatSyncBody = {
  kind: 'billing.seat_sync',
  workspaceId: 'wrk_starter',
  reason: 'member_added'
}

/** The wide event's own annotations, before the logger's output allowlist. */
type CapturedEvent = {
  readonly message: unknown
  readonly annotations: Readonly<Record<string, unknown>>
}

function recoverWithUnreachableDatabase(attempts: number) {
  const events: Array<CapturedEvent> = []
  return recoverBillingDeadLetter(
    { id: `billing-dlq-a${attempts}`, body: seatSyncBody, attempts },
    failingBillingEnv
  ).pipe(
    Effect.provide(
      Logger.layer([
        Logger.map(Logger.formatStructured, (record) => {
          events.push({ message: record.message, annotations: record.annotations })
        })
      ])
    ),
    Effect.map((outcome) => ({ outcome, events }))
  )
}

describe('recoverBillingDeadLetter bounded fold', () => {
  it.effect('retries a failed recovery on the first attempt', () =>
    Effect.gen(function* () {
      const { outcome, events } = yield* recoverWithUnreachableDatabase(1)
      expect(outcome).toBe('retry')
      expect(events).toHaveLength(1)
      expect(events[0]?.message).toBe('billing_dead_letter')
      expect(events[0]?.annotations).toMatchObject({
        event: 'billing_dead_letter',
        attempts: 1,
        outcome: 'retry',
        skipReason: 'recovery_failed'
      })
    })
  )

  it.effect('acks the last attempt with the unrecovered loss annotated', () =>
    Effect.gen(function* () {
      const { outcome, events } = yield* recoverWithUnreachableDatabase(2)
      expect(outcome).toBe('ack')
      expect(events[0]?.annotations).toMatchObject({
        event: 'billing_dead_letter',
        attempts: 2,
        outcome: 'unrecovered',
        skipReason: 'recovery_failed'
      })
    })
  )
})
