import { type WorkspaceId } from '@b2b-saas-starter/db/ids'
import {
  Billing,
  type ProcessProviderEventInput,
  type ProcessProviderEventResult,
  type ReconcileWorkspaceInput,
  type SeatSyncResult
} from '@b2b-saas-starter/capabilities/billing/billing'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  AuditEventLog,
  type RecordAuditEventInput
} from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { Effect, Layer } from 'effect'
export type SyncCall = { readonly workspaceId: WorkspaceId; readonly reason: string }

export function stubBilling({
  calls = [],
  result = () => Effect.die('unexpected seat sync'),
  reconciles = [],
  providerEvents = [],
  configured = false,
  reconciliation = 'current',
  failure
}: {
  calls?: Array<SyncCall>
  result?: () => Effect.Effect<SeatSyncResult, CapabilityUnavailable>
  reconciles?: Array<ReconcileWorkspaceInput>
  providerEvents?: Array<string>
  configured?: boolean
  reconciliation?: 'current' | 'repaired'
  failure?: CapabilityUnavailable
} = {}) {
  return Layer.succeed(Billing)({
    configured: Effect.succeed(configured),
    currentPlanForWorkspace: () => Effect.die('unused'),
    workspaceDeletionAllowed: () => Effect.die('unused'),
    lifecycleStatus: Effect.die('unused'),
    displayedPlans: Effect.die('unused'),
    currentPlan: Effect.die('not used here'),
    synchronizationStatus: Effect.die('not used here'),
    processProviderEvent: (input: ProcessProviderEventInput) =>
      Effect.sync(() => {
        providerEvents.push(input.providerEventId)
        return {
          outcome: 'applied',
          providerEventId: input.providerEventId
        } satisfies ProcessProviderEventResult
      }),
    recordProviderEvent: () => Effect.die('not used here'),
    reconcileWorkspace: Effect.fn('Billing.reconcileWorkspace')(function* (input) {
      reconciles.push(input)
      if (failure) {
        return yield* failure
      }
      return { workspaceId: input.workspaceId, outcome: reconciliation, drift: [] }
    }),
    reconcileBatch: () => Effect.die('not used here'),
    startCheckout: () => Effect.die('not used here'),
    startPortalSession: () => Effect.die('not used here'),
    syncSeats: (input: SyncCall) =>
      Effect.tap(result(), () => Effect.sync(() => calls.push(input)))
  })
}

export function stubAudit(calls: Array<RecordAuditEventInput>) {
  return Layer.succeed(AuditEventLog)({
    get: () => Effect.die('unused in seat-sync tests'),
    list: () => Effect.die('unused in seat-sync tests'),
    listGlobal: Effect.die('unused in seat-sync tests'),
    record: (input) => Effect.sync(() => calls.push(input)),
    prepareRecord: () => Effect.die('unused in seat-sync tests')
  })
}

/**
 * A D1 binding whose every read rejects. The `Billing` layer the entry builds
 * for itself then answers `CapabilityUnavailable`, which is the failure the
 * bounded fold exists for; the env carries a complete Stripe
 * configuration so the recovery passes the provider check and reaches D1.
 */
function unreachable(): Promise<never> {
  return Promise.reject(new Error('d1 unreachable'))
}
const unreachableStatement: D1PreparedStatement = {
  bind: () => unreachableStatement,
  all: unreachable,
  run: unreachable,
  first: unreachable,
  raw: unreachable
}
const unreachableSession: D1DatabaseSession = {
  prepare: () => unreachableStatement,
  batch: unreachable,
  getBookmark: () => null
}
const unreachableDatabase: D1Database = {
  prepare: () => unreachableStatement,
  batch: unreachable,
  exec: unreachable,
  dump: unreachable,
  withSession: () => unreachableSession
}

export const failingBillingEnv = {
  DB: unreachableDatabase,
  STRIPE_SECRET_KEY: 'sk_test_x',
  STRIPE_PRICE_ID_TEAM: 'price_team_x'
}
export const operatorRetryMessage = {
  kind: 'billing.seat_sync',
  workspaceId: 'wrk_starter',
  reason: 'operator_retry',
  operatorRequestId: 'request-one',
  operatorId: 'operator@example.com'
}
