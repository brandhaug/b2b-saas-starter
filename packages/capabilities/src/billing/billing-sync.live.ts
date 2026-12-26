import { type WorkspaceId } from '@b2b-saas-starter/db/ids'
import {
  billingStoreUnavailable,
  type SubscriptionState,
  type ProcessProviderEventInput,
  type ProcessProviderEventResult,
  type ReconcileWorkspaceInput,
  type ReconcileResult
} from './billing.ts'
import { retrievePaymentEvidence } from './stripe-payment.ts'
import { decodeSubscriptionRow } from './subscription-row.ts'
import { validatedStripePrice } from './stripe-pricing.ts'
import {
  billingCheckoutClaims,
  billingProviderEvents,
  billingSynchronization,
  workspaceSubscriptions
} from '@b2b-saas-starter/db/schema/billing'
import { workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, type Redacted, Schema } from 'effect'
import { type HttpClient } from 'effect/http'
import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { and, asc, eq, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm'
import {
  completedProviderEventStatus,
  failureStatus,
  isCompletedProviderEvent,
  providerEventFailureSources,
  settledBySynchronization
} from './provider-event-status.ts'
import { openCheckoutClaimStatuses } from './checkout-claims.ts'
import {
  nextSynchronizationStatus,
  unresolvedSynchronizationStatuses
} from './synchronization-status.ts'

import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { billingConfigured, type BillingOptions } from './billing-config.ts'
import { resolveBillingState, type PaymentEvidence } from './billing-state.ts'
import {
  billingRetryDelayMinutes,
  recordBillingFailure,
  providerEventRowIn,
  type makeBillingSyncStore
} from './billing-sync-store.ts'
import { recoverCheckoutClaim } from './checkout-recovery.ts'
import { AuditEventLog } from '../governance/audit-event-log.ts'
import {
  isCurrentSubscriptionStatus,
  listStripeCustomerSubscriptions,
  retrieveStripeCustomer,
  retrieveStripeSubscription,
  searchStripeCustomersByWorkspace,
  updateStripeSubscriptionItemQuantity
} from './stripe.ts'
import { bestEffort } from '../internal/best-effort.ts'
import { billableSeatQuantity, planById } from './plan-catalog.ts'

/**
 * How many workspaces one bounded pass may reconcile after its unresolved
 * provider evidence took its share. Always at least one: a full page of
 * retryable evidence would otherwise pass `limit(0)` to the workspace query,
 * which returns nothing and stalls every workspace behind it.
 */
export function reconcileWorkspaceBudget(
  limit: number,
  unresolvedTaken: number
): number {
  return Math.max(1, limit - unresolvedTaken)
}

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a curried factory, not a constructor invocation
class BillingSyncConflict extends Schema.TaggedError<BillingSyncConflict>()(
  'BillingSyncConflict',
  { reason: Schema.String }
) {}

function conflict(reason: string) {
  return Effect.fail(new BillingSyncConflict({ reason }))
}

/**
 * Supplies the Stripe transport `LiveBilling` captured from its composition,
 * so its operations and the synchronization's close over one client.
 */
type ProvideHttpClient = <A, E, R>(
  effect: Effect.Effect<A, E, R>
) => Effect.Effect<A, E, Exclude<R, HttpClient.HttpClient>>

type Synchronization = {
  readonly result: ReconcileResult
  /** A committed event can coexist with a checkout that still needs repair. */
  readonly eventOutcome: ProcessProviderEventResult['outcome']
}

/** All background billing paths share authoritative reads and one atomic commit. */
export const makeBillingSynchronization = Effect.fn('Billing.makeSynchronization')(
  function* (
    options: BillingOptions,
    store: Effect.Success<ReturnType<typeof makeBillingSyncStore>>,
    provideHttp: ProvideHttpClient,
    members: (workspaceId: WorkspaceId) => Effect.Effect<number, CapabilityUnavailable>
  ) {
    const db = yield* Database
    const audit = yield* AuditEventLog
    const unavailable = billingStoreUnavailable

    const providerKey = Effect.fn('Billing.requireProvider')((): Effect.Effect<
      Redacted.Redacted<string>,
      CapabilityUnavailable
    > => {
      const secretKey = options.secretKey
      if (!billingConfigured(options) || secretKey === undefined) {
        return Effect.fail(
          new CapabilityUnavailable({
            capability: 'billing',
            reason: 'provider_not_configured'
          })
        )
      }
      return Effect.succeed(secretKey)
    })

    /**
     * One fenced pass under the workspace lease: authoritative Stripe reads,
     * seat repair written back to Stripe, checkout recovery, and one atomic
     * D1 commit, with failures recorded as durable synchronization evidence.
     * A provider event pass passes `input`; a reconciliation passes `reason`
     * and `recovery` instead.
     */
    const synchronizeWorkspace = Effect.fn('Billing.synchronizeWorkspace')(function* (
      workspaceId: WorkspaceId,
      input: ProcessProviderEventInput | undefined,
      reason: string | undefined,
      recovery: ReconcileWorkspaceInput['recovery']
    ): Effect.fn.Return<Synchronization, CapabilityUnavailable, HttpClient.HttpClient> {
      yield* annotateWideEvent({ workspaceId, stripeEventId: input?.providerEventId })
      const secretKey = yield* providerKey()
      return yield* store.leases.withLease(workspaceId, (lease) =>
        Effect.gen(function* () {
          if (
            input !== undefined &&
            isCompletedProviderEvent(yield* store.event(input.providerEventId))
          ) {
            return {
              result: { workspaceId, outcome: 'current', drift: [] },
              eventOutcome: 'duplicate'
            } satisfies Synchronization
          }
          yield* store.begin(lease, input)
          const synchronize = Effect.gen(function* () {
            const before = yield* store.read(workspaceId)
            if (before === undefined) {
              return yield* conflict('unknown_workspace')
            }
            const hint = input?.subscription
            const linkedCustomerId = before.subscription?.stripeCustomerId
            if (
              linkedCustomerId !== undefined &&
              hint?.customerId !== undefined &&
              linkedCustomerId !== hint.customerId
            ) {
              return yield* conflict('customer_ownership_mismatch')
            }
            if (
              recovery?.customerId !== undefined &&
              linkedCustomerId !== undefined &&
              recovery.customerId !== linkedCustomerId
            ) {
              return yield* conflict('customer_ownership_mismatch')
            }
            let customerId =
              linkedCustomerId ?? hint?.customerId ?? recovery?.customerId
            if (customerId === undefined && hint?.subscriptionId !== undefined) {
              const subscription = yield* retrieveStripeSubscription({
                secretKey,
                subscriptionId: hint.subscriptionId
              })
              customerId = subscription.customer
            }
            if (customerId === undefined) {
              const found = yield* searchStripeCustomersByWorkspace({
                secretKey,
                workspaceId
              })
              if (found.has_more || found.data.length > 1) {
                return yield* conflict('multiple_customers')
              }
              customerId = found.data[0]?.id
            }
            const checkout = yield* recoverCheckoutClaim(
              { db, audit, lease: store.leases, unavailable },
              {
                workspaceId,
                secretKey,
                lease,
                customerId,
                checkoutSessionId: recovery?.checkoutSessionId
              }
            ).pipe(
              Effect.mapError((error) => {
                if (
                  error.reason === 'checkout_recovery_required' ||
                  error.reason === 'customer_ownership_conflict' ||
                  error.reason === 'subscription_ownership_conflict' ||
                  error.reason === 'multiple_subscriptions'
                ) {
                  return new BillingSyncConflict({ reason: error.reason })
                }
                return error
              })
            )
            const pendingCheckout = store
              .fail(lease, 'checkout_pending', false, input)
              .pipe(
                Effect.as({
                  result: {
                    workspaceId,
                    outcome: 'delayed',
                    drift: ['checkout_pending']
                  },
                  eventOutcome: 'delayed'
                } satisfies Synchronization)
              )
            customerId = checkout.customerId
            if (customerId === undefined) {
              if (input !== undefined) {
                return yield* conflict('missing_customer')
              }
              if (!checkout.pending) {
                const now = yield* DateTime.now
                yield* store.leases.fencedBatch(lease, [
                  db
                    .update(billingSynchronization)
                    .set({
                      status: nextSynchronizationStatus({
                        kind: 'customer_absence_verified'
                      }),
                      failureReason: null,
                      conflictReason: null,
                      unresolvedSince: null,
                      failureCount: 0,
                      lastSyncedAt: DateTime.formatIso(now),
                      nextAttemptAt: DateTime.formatIso(
                        DateTime.add(now, { minutes: 5 })
                      )
                    })
                    .where(eq(billingSynchronization.workspaceId, workspaceId))
                ])
                return {
                  result: { workspaceId, outcome: 'current', drift: [] },
                  eventOutcome: 'applied'
                } satisfies Synchronization
              }
              // An interrupted initial checkout has no confirmed customer yet.
              // Search is eventually consistent; an empty result permits no new write,
              // but it is still an unresolved handoff. Record the delayed failure so
              // the first unresolved time and retry deadline survive the 23-hour claim.
              return yield* pendingCheckout
            }
            const customer = yield* retrieveStripeCustomer({ secretKey, customerId })
            if (
              customer.deleted === true ||
              customer.metadata?.workspaceId !== workspaceId
            ) {
              return yield* conflict('customer_ownership_mismatch')
            }
            const listed = yield* listStripeCustomerSubscriptions({
              secretKey,
              customerId
            })
            const active = listed.data.filter((subscription) =>
              isCurrentSubscriptionStatus(subscription.status)
            )
            let selected = active[0]
            if (active.length !== 1) {
              selected = undefined
            }
            const now = DateTime.formatIso(yield* DateTime.now)
            let previous: SubscriptionState | null = null
            if (before.subscription !== null) {
              previous = yield* unavailable(decodeSubscriptionRow(before.subscription))
            }
            let payment: PaymentEvidence = {
              lastPaymentAt: null,
              firstFailedAt: null
            }
            if (selected !== undefined) {
              payment = yield* retrievePaymentEvidence(
                secretKey,
                selected,
                previous,
                now
              )
            }
            const decision = resolveBillingState({
              workspaceId,
              customerId,
              subscriptions: listed.data,
              hasMore: listed.has_more,
              priceIds: options.priceIds ?? {},
              annualPriceIds: options.annualPriceIds,
              previous,
              payment,
              now
            })
            if (decision.kind === 'conflict') {
              return yield* conflict(decision.reason)
            }
            if (decision.subscription.priceId !== null) {
              yield* validatedStripePrice(
                secretKey,
                decision.subscription.priceId,
                'subscription'
              )
            }
            if (checkout.pending && decision.subscription.subscriptionId === null) {
              // A still-open checkout has no verified entitlement yet. Keep the
              // stored plan untouched and retain the first unresolved timestamp
              // until the claim is completed or authoritatively expires.
              return yield* pendingCheckout
            }
            const { subscription } = decision
            const perSeat =
              planById(subscription.subscribedPlanId).pricing === 'per_seat'
            let desiredQuantity = subscription.seatQuantity
            let latestDesired = subscription.seatQuantity
            let repairedProvider = false
            if (perSeat && subscription.subscriptionItemId !== null) {
              desiredQuantity = billableSeatQuantity(yield* members(workspaceId))
              if (subscription.seatQuantity !== desiredQuantity) {
                yield* updateStripeSubscriptionItemQuantity({
                  secretKey,
                  subscriptionItemId: subscription.subscriptionItemId,
                  quantity: desiredQuantity,
                  idempotencyKey: `billing-seats:${workspaceId}:${lease.fence}:${desiredQuantity}`
                })
                repairedProvider = true
              }
              // Membership can change while Stripe acknowledges the write.
              latestDesired = billableSeatQuantity(yield* members(workspaceId))
            }
            const acknowledged = {
              ...decision,
              subscription: { ...subscription, seatQuantity: desiredQuantity }
            }
            const drift = yield* store.commit(
              lease,
              before,
              previous,
              acknowledged,
              latestDesired,
              input,
              reason,
              checkout.uncertain
            )
            if (checkout.uncertain) {
              yield* annotateWideEvent({
                plan: decision.planId,
                billingDriftCount: drift.length
              })
              yield* store.fail(lease, 'checkout_pending', false)
              return {
                result: { workspaceId, outcome: 'delayed', drift },
                eventOutcome: 'applied'
              } satisfies Synchronization
            }
            if (repairedProvider && !drift.includes('seat_quantity')) {
              drift.push('seat_quantity')
            }
            let outcome: ReconcileResult['outcome'] = 'current'
            if (drift.length > 0) {
              outcome = 'repaired'
            }
            yield* annotateWideEvent({
              workspaceId,
              plan: decision.planId,
              stripeEventId: input?.providerEventId,
              billingOutcome: outcome,
              billingDriftCount: drift.length,
              billingLifecycleStatus: subscription.status
            })
            return {
              result: { workspaceId, outcome, drift },
              eventOutcome: 'applied'
            } satisfies Synchronization
          })
          return yield* synchronize.pipe(
            Effect.catchTag('BillingSyncConflict', (error) =>
              store.fail(lease, error.reason, true, input).pipe(
                Effect.as({
                  result: { workspaceId, outcome: 'conflict', drift: [error.reason] },
                  eventOutcome: 'conflict'
                } satisfies Synchronization)
              )
            ),
            Effect.tapError((error) =>
              recordBillingFailure(store.fail(lease, error.reason, false, input))
            )
          )
        })
      )
    }, provideHttp)

    const existingWorkspace = Effect.fn('Billing.existingWorkspace')(function* (
      workspaceId: WorkspaceId
    ) {
      const rows = yield* unavailable(
        db
          .select({ id: workspaces.id })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .limit(1)
      )
      return rows[0]?.id
    })

    const resolveWorkspace = Effect.fn('Billing.resolveProviderWorkspace')(function* (
      input: ProcessProviderEventInput
    ) {
      if (input.workspaceId !== undefined) {
        return yield* existingWorkspace(input.workspaceId)
      }
      const conditions = []
      if (input.subscription?.customerId !== undefined) {
        conditions.push(
          eq(workspaceSubscriptions.stripeCustomerId, input.subscription.customerId)
        )
      }
      if (input.subscription?.subscriptionId !== undefined) {
        conditions.push(
          eq(
            workspaceSubscriptions.stripeSubscriptionId,
            input.subscription.subscriptionId
          )
        )
      }
      if (conditions.length > 0) {
        const rows = yield* unavailable(
          db
            .select({ workspaceId: workspaceSubscriptions.workspaceId })
            .from(workspaceSubscriptions)
            .where(or(...conditions))
            .limit(2)
        )
        if (rows.length === 1) {
          return rows[0]?.workspaceId
        }
        if (rows.length > 1) {
          return
        }
      }
      let customerId = input.subscription?.customerId
      const secretKey = yield* providerKey()
      if (
        customerId === undefined &&
        input.subscription?.subscriptionId !== undefined
      ) {
        customerId = (yield* retrieveStripeSubscription({
          secretKey,
          subscriptionId: input.subscription.subscriptionId
        })).customer
      }
      if (customerId === undefined) {
        return
      }
      const customer = yield* retrieveStripeCustomer({ secretKey, customerId })
      const workspaceId = customer.metadata?.workspaceId
      if (workspaceId === undefined) {
        return
      }
      return yield* existingWorkspace(workspaceId)
    })

    const processProviderEvent = Effect.fn('Billing.processProviderEvent')(function* (
      input: ProcessProviderEventInput
    ): Effect.fn.Return<
      ProcessProviderEventResult,
      CapabilityUnavailable,
      HttpClient.HttpClient
    > {
      yield* providerKey()
      yield* annotateWideEvent({ stripeEventId: input.providerEventId })
      if (isCompletedProviderEvent(yield* store.event(input.providerEventId))) {
        yield* annotateWideEvent({ billingOutcome: 'duplicate' })
        return { outcome: 'duplicate', providerEventId: input.providerEventId }
      }
      // Unknown routing also gets durable evidence, without a foreign-key fiction.
      yield* store.recordEvent(input, null)
      const workspaceId = yield* resolveWorkspace(input).pipe(
        Effect.tapError((error) =>
          recordBillingFailure(
            Effect.gen(function* () {
              const now = yield* DateTime.now
              const evidence = yield* store.event(input.providerEventId)
              // This statement is the routing attempt and its failure together;
              // a row another invocation completed meanwhile refuses both.
              yield* unavailable(
                db
                  .update(billingProviderEvents)
                  .set({
                    status: failureStatus(false),
                    failureReason: error.reason,
                    attemptCount: sql`${billingProviderEvents.attemptCount} + 1`,
                    updatedAt: DateTime.formatIso(now)
                  })
                  .where(
                    providerEventRowIn(
                      input.providerEventId,
                      providerEventFailureSources
                    )
                  )
              )
              let unresolvedMs = 0
              if (evidence !== undefined) {
                unresolvedMs =
                  DateTime.toEpochMillis(now) - Date.parse(evidence.receivedAt)
              }
              yield* annotateWideEvent({
                stripeEventId: input.providerEventId,
                billingOutcome: 'routing_failed',
                billingFailureReason: error.reason,
                billingUnresolvedMs: unresolvedMs,
                ...(unresolvedMs >= 900_000 && { billingTerminalFailure: true })
              })
            })
          )
        )
      )
      if (workspaceId === undefined) {
        const now = DateTime.formatIso(yield* DateTime.now)
        // Unknown routing is operator evidence: the conflict classification
        // comes from the provider-event machine's failure half.
        yield* unavailable(
          db
            .update(billingProviderEvents)
            .set({
              status: failureStatus(true),
              outcome: 'unknown_workspace',
              failureReason: 'unknown_workspace',
              updatedAt: now
            })
            .where(
              providerEventRowIn(input.providerEventId, providerEventFailureSources)
            )
        )
        yield* annotateWideEvent({
          stripeEventId: input.providerEventId,
          billingOutcome: 'conflict',
          billingFailureReason: 'unknown_workspace',
          billingTerminalFailure: true
        })
        return {
          outcome: 'conflict',
          providerEventId: input.providerEventId,
          reason: 'unknown_workspace'
        }
      }
      const result = yield* synchronizeWorkspace(
        workspaceId,
        input,
        undefined,
        undefined
      )
      yield* store.deliverNotices(workspaceId)
      if (result.eventOutcome === 'conflict') {
        return {
          outcome: 'conflict',
          providerEventId: input.providerEventId,
          reason: result.result.drift[0] ?? 'billing_conflict'
        }
      }
      return { outcome: result.eventOutcome, providerEventId: input.providerEventId }
    }, provideHttp)

    const reconcileWorkspace = Effect.fn('Billing.reconcileWorkspace')(function* (
      input: ReconcileWorkspaceInput
    ) {
      const result = yield* synchronizeWorkspace(
        input.workspaceId,
        undefined,
        input.reason,
        input.recovery
      )
      yield* store.deliverNotices(input.workspaceId)
      return result.result
    })

    const reconcileBatch = Effect.fn('Billing.reconcileBatch')(function* (input?: {
      readonly limit?: number | undefined
    }) {
      if (!billingConfigured(options)) {
        return []
      }
      let limit = 25
      if (input?.limit !== undefined && Number.isFinite(input.limit)) {
        limit = Math.max(1, Math.min(25, Math.floor(input.limit)))
      }
      const now = DateTime.formatIso(yield* DateTime.now)
      // Unknown-workspace conflicts are terminal evidence: there is no safe
      // workspace to reconcile, so selecting them on every cron pass would
      // starve real work. Failed/processing evidence gets a small timestamp
      // floor before the attempt-count backoff is applied below.
      const unresolved = yield* unavailable(
        db
          .select()
          .from(billingProviderEvents)
          .where(
            and(
              isNull(billingProviderEvents.workspaceId),
              inArray(billingProviderEvents.status, [...settledBySynchronization]),
              lte(
                billingProviderEvents.updatedAt,
                DateTime.formatIso(DateTime.add(yield* DateTime.now, { minutes: -1 }))
              )
            )
          )
          .orderBy(asc(billingProviderEvents.updatedAt))
          .limit(Math.min(5, limit * 2))
      )
      const retryableUnresolved = unresolved
        .filter(
          (evidence) =>
            Date.parse(evidence.updatedAt) +
              billingRetryDelayMinutes(evidence.attemptCount) * 60_000 <=
            Date.parse(now)
        )
        .slice(0, Math.min(5, limit))
      const workspaceBudget = reconcileWorkspaceBudget(
        limit,
        retryableUnresolved.length
      )
      // Oldest attempted first, including failures; one broken customer cannot
      // monopolize a bounded pass. The invocation records lastAttemptAt under lease.
      const rows = yield* unavailable(
        db
          .select({ workspaceId: workspaces.id })
          .from(workspaces)
          .leftJoin(
            billingSynchronization,
            eq(billingSynchronization.workspaceId, workspaces.id)
          )
          .where(
            and(
              sql`EXISTS (SELECT 1 FROM ${workspaceSubscriptions} WHERE ${workspaceSubscriptions.workspaceId} = ${workspaces.id})
        OR EXISTS (SELECT 1 FROM ${billingCheckoutClaims} WHERE ${billingCheckoutClaims.workspaceId} = ${workspaces.id} AND ${inArray(billingCheckoutClaims.status, [...openCheckoutClaimStatuses])})
        OR EXISTS (SELECT 1 FROM ${billingProviderEvents} WHERE ${billingProviderEvents.workspaceId} = ${workspaces.id} AND ${ne(billingProviderEvents.status, completedProviderEventStatus)})
        OR ${inArray(billingSynchronization.status, [...unresolvedSynchronizationStatuses])}`,
              or(
                isNull(billingSynchronization.nextAttemptAt),
                lte(billingSynchronization.nextAttemptAt, now)
              )
            )
          )
          .orderBy(
            asc(sql`coalesce(${billingSynchronization.lastAttemptAt}, '')`),
            asc(workspaces.id)
          )
          .limit(workspaceBudget)
      )
      const results = yield* Effect.forEach(
        rows,
        (row) =>
          reconcileWorkspace(row).pipe(
            Effect.catchTag('CapabilityUnavailable', () =>
              Effect.succeed({
                workspaceId: row.workspaceId,
                outcome: 'delayed',
                drift: ['synchronization_failed']
              } satisfies ReconcileResult)
            )
          ),
        { concurrency: 3 }
      )
      if (retryableUnresolved.length > 0) {
        yield* Effect.forEach(
          retryableUnresolved,
          (evidence) =>
            bestEffort(
              processProviderEvent({
                providerEventId: evidence.providerEventId,
                eventType: evidence.eventType,
                providerCreatedAt: evidence.providerCreatedAt ?? undefined,
                subscription: {
                  customerId: evidence.stripeCustomerId ?? undefined,
                  subscriptionId: evidence.stripeSubscriptionId ?? undefined
                }
              }),
              (error) => ({
                stripeEventId: evidence.providerEventId,
                billingOutcome: 'event_replay_failed',
                billingFailureReason: error.reason
              })
            ),
          { concurrency: 3, discard: true }
        )
      }
      return results
    })

    const recordProviderEvent = Effect.fn('Billing.recordProviderEvent')(function* (
      input: ProcessProviderEventInput
    ) {
      yield* store.recordEvent(input, null)
    })

    return {
      processProviderEvent,
      recordProviderEvent,
      reconcileWorkspace,
      reconcileBatch
    }
  }
)
