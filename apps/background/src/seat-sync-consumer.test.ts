import { WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import {
  type Billing,
  type ReconcileWorkspaceInput
} from '@b2b-saas-starter/capabilities/billing/billing'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  BillingQueueMessage,
  SeatSyncQueueMessage
} from '@b2b-saas-starter/capabilities/billing/seat-sync'
import { type RecordAuditEventInput } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { Effect, Layer } from 'effect'
import { describe, expect, it } from '@effect/vitest'

import { deliverSeatSync, processSeatSyncMessage } from './seat-sync-consumer.ts'
import { readDelivery, type DeliveryOutcome } from './queue-consumer.ts'

import {
  stubBilling,
  stubAudit,
  failingBillingEnv,
  operatorRetryMessage,
  type SyncCall
} from './test/billing.ts'
function run(
  body: unknown,
  billing: Layer.Layer<Billing>,
  audit: Array<RecordAuditEventInput> = []
) {
  return Effect.map(
    processSeatSyncMessage(
      readDelivery(BillingQueueMessage, { id: 'qmsg_seat', body, attempts: 0 })
    ).pipe(Effect.provide(Layer.mergeAll(billing, stubAudit(audit)))),
    (outcome) => ({ outcome })
  )
}

const message = {
  kind: 'billing.seat_sync',
  workspaceId: 'wrk_starter',
  reason: 'member_added'
}

describe('readDelivery', () => {
  it('decodes a seat-sync message', () => {
    const delivery = readDelivery(SeatSyncQueueMessage, {
      id: 'qmsg_1',
      body: message,
      attempts: 1
    })
    expect(delivery.kind).toBe('message')
    if (delivery.kind === 'message') {
      expect(delivery.message.workspaceId).toBe('wrk_starter')
    }
  })

  it('reports a malformed body instead of throwing', () => {
    expect(
      readDelivery(SeatSyncQueueMessage, {
        id: 'qmsg_2',
        body: { nope: true },
        attempts: 1
      }).kind
    ).toBe('malformed')
    // A webhook delivery body is not a seat-sync body, even though it decodes
    // as an object — the `kind` discriminant is what the consumer trusts.
    expect(
      readDelivery(SeatSyncQueueMessage, {
        id: 'qmsg_3',
        body: {
          endpointId: WebhookEndpointId.make('wh_1'),
          workspaceId: 'wrk_starter',
          payload: {}
        },
        attempts: 1
      }).kind
    ).toBe('malformed')
  })
})

describe('processSeatSyncMessage', () => {
  it.effect('acks an honest no-op outcome', () =>
    Effect.gen(function* () {
      const calls: Array<SyncCall> = []
      const { outcome } = yield* run(
        message,
        stubBilling({
          calls,
          result: () => Effect.succeed({ outcome: 'no_subscription', quantity: null })
        })
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(calls).toEqual([{ workspaceId: 'wrk_starter', reason: 'member_added' }])
    })
  )

  it.effect('processes a durable provider event message', () =>
    Effect.gen(function* () {
      const providerEvents: Array<string> = []
      const { outcome } = yield* run(
        {
          kind: 'billing.provider_event',
          providerEventId: 'evt_queue',
          eventType: 'customer.subscription.updated',
          providerCreatedAt: '2026-09-07T00:00:00.000Z',
          workspaceId: 'wrk_starter',
          subscription: { customerId: 'cus_starter', subscriptionId: 'sub_starter' }
        },
        stubBilling({ providerEvents })
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(providerEvents).toEqual(['evt_queue'])
    })
  )

  it.effect('acks a synced outcome', () =>
    Effect.gen(function* () {
      const { outcome } = yield* run(
        message,
        stubBilling({
          result: () => Effect.succeed({ outcome: 'synced', quantity: 5 })
        })
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
    })
  )

  it.effect('audits an operator retry only after reconciliation settles', () =>
    Effect.gen(function* () {
      const audit: Array<RecordAuditEventInput> = []
      const reconciles: Array<ReconcileWorkspaceInput> = []
      const failure = new CapabilityUnavailable({
        capability: 'billing',
        reason: 'stripe request failed'
      })
      expect(
        yield* Effect.flip(
          run(operatorRetryMessage, stubBilling({ reconciles, failure }), audit)
        )
      ).toBe(failure)
      expect(audit).toEqual([])
      const { outcome } = yield* run(
        operatorRetryMessage,
        stubBilling({ reconciles }),
        audit
      )
      expect(reconciles).toEqual(
        Array.from({ length: 2 }, () => ({
          workspaceId: 'wrk_starter',
          reason: 'operator_retry'
        }))
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(audit).toMatchObject([
        {
          workspaceId: 'wrk_starter',
          actorType: 'system',
          operatorRequestId: operatorRetryMessage.operatorRequestId,
          eventType: 'billing.sync_retry_requested',
          targetId: 'wrk_starter',
          metadata: {
            operatorId: 'operator@example.com',
            reason: 'operator_retry'
          }
        }
      ])
    })
  )

  it.effect('forwards operator recovery evidence and records it in the audit', () =>
    Effect.gen(function* () {
      const reconciles: Array<ReconcileWorkspaceInput> = []
      const audit: Array<RecordAuditEventInput> = []
      const { outcome } = yield* run(
        {
          ...operatorRetryMessage,
          recovery: {
            customerId: 'cus_starter',
            checkoutSessionId: 'cs_starter'
          }
        },
        stubBilling({ reconciles }),
        audit
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(reconciles).toEqual([
        {
          workspaceId: 'wrk_starter',
          reason: 'operator_retry',
          recovery: {
            customerId: 'cus_starter',
            checkoutSessionId: 'cs_starter'
          }
        }
      ])
      expect(audit[0]?.metadata).toMatchObject({
        customerId: 'cus_starter',
        checkoutSessionId: 'cs_starter'
      })
    })
  )

  it.effect('acks an operator retry without identity without syncing', () =>
    Effect.gen(function* () {
      const calls: Array<SyncCall> = []
      const audit: Array<RecordAuditEventInput> = []
      const { outcome } = yield* run(
        {
          kind: 'billing.seat_sync',
          workspaceId: 'wrk_starter',
          reason: 'operator_retry',
          operatorRequestId: 'request-one'
        },
        stubBilling({ calls }),
        audit
      )
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(calls).toEqual([])
      expect(audit).toEqual([])
    })
  )

  it.effect('acks a malformed message without calling the capability', () =>
    Effect.gen(function* () {
      const calls: Array<SyncCall> = []
      const { outcome } = yield* run({ nope: true }, stubBilling({ calls }))
      expect(outcome).toBe<DeliveryOutcome>('ack')
      expect(calls).toEqual([])
    })
  )

  it.effect('propagates a provider failure for the consumer entry to fold', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        run(
          message,
          stubBilling({
            result: () =>
              Effect.fail(
                new CapabilityUnavailable({
                  capability: 'billing',
                  reason: 'stripe request failed'
                })
              )
          })
        )
      )
      expect(error._tag).toBe('CapabilityUnavailable')
    })
  )

  it.effect("folds an escaped provider failure into the entry's retry outcome", () =>
    Effect.gen(function* () {
      const outcome = yield* deliverSeatSync(
        { id: 'qmsg_fold', body: message, attempts: 1 },
        failingBillingEnv
      )
      expect(outcome).toBe<DeliveryOutcome>('retry')
    })
  )
})
