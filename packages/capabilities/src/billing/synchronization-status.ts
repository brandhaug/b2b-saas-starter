import {
  billingSynchronizationStatuses,
  type BillingSynchronizationStatus
} from '@b2b-saas-starter/db/enums'

/**
 * The owner of the `billing_synchronization.status` machine (ADR 0077). The
 * status is not a stateful walk: every stored value is the classification of
 * one synchronization outcome, so the transition set is total over these
 * events and every writer derives the status here instead of restating the
 * rules.
 *
 * SQL mirrors that must stay in step, named rather than edited:
 * - `billing_synchronization_unresolved_status_idx` filters on
 *   `unresolved_since` for the unresolved statuses below (migration
 *   `20260907144556_rich_siren`).
 * - the `workspace_deletion_fences` triggers refuse deletion while
 *   `status <> 'current' OR lease_owner IS NOT NULL` (migration
 *   `20261024202744_strong_captain_america`); the lease half is owned by
 *   `billing-lease.ts`.
 */

/** Every status except `current` leaves synchronization unresolved. */
export const unresolvedSynchronizationStatuses: ReadonlyArray<BillingSynchronizationStatus> =
  billingSynchronizationStatuses.filter((status) => status !== 'current')

/** The one settled status; SQL mirrors compare against it by name. */
export const currentSynchronizationStatus: BillingSynchronizationStatus = 'current'

/**
 * The status the lease births a missing row with: no outcome has been
 * classified yet, so nothing is unresolved until one is.
 */
export const initialSynchronizationStatus: BillingSynchronizationStatus =
  currentSynchronizationStatus

/** The outcomes that write the stored status. */
export type SynchronizationStatusEvent =
  | {
      readonly kind: 'commit'
      /** Whether the stored seat quantity matches the desired quantity. */
      readonly seatsAligned: boolean
    }
  | {
      readonly kind: 'failure'
      /** Whether the failure needs an operator rather than a retry. */
      readonly conflict: boolean
    }
  | { readonly kind: 'checkout_claim_opened' }
  /** The provider verified the workspace has no customer and no open checkout. */
  | { readonly kind: 'customer_absence_verified' }

/**
 * Only verified provider reads reach commit. Seat drift and open checkout
 * claims stay pending. Verified customer absence settles the workspace.
 * Retryable failures are delayed and conflicts need operator attention.
 */
export function nextSynchronizationStatus(
  event: SynchronizationStatusEvent
): BillingSynchronizationStatus {
  if (event.kind === 'commit') {
    if (event.seatsAligned) {
      return 'current'
    }
    return 'pending'
  }
  if (event.kind === 'failure') {
    if (event.conflict) {
      return 'conflict'
    }
    return 'delayed'
  }
  if (event.kind === 'customer_absence_verified') {
    return 'current'
  }
  return 'pending'
}
