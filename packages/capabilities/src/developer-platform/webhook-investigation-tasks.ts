import { WebhookDeliveryId, WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import {
  webhookInvestigationTaskStatuses,
  type WebhookInvestigationTaskStatus
} from '@b2b-saas-starter/db/enums'
import { Context, type Effect, Schema } from 'effect'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type WorkspaceContext } from '../workspace-context.ts'
import {
  deliveredDeliveryStatus,
  isDispatchableDeliveryStatus
} from './webhook-delivery-plan.ts'

/**
 * The owner of the `webhook_investigation_tasks.status` machine (ADR 0077).
 * A task is born `proposed` (a dead-lettered source worth replaying) or
 * `completed` (a finding that needs no operator action); only a proposal
 * moves — approval claims it for one stable replay identity, cancellation
 * retires it. An approved task never re-enters storage: its replay outcome
 * is projected on read from the replay delivery (`investigationReplayOutcome`),
 * which is the delivery owner's vocabulary, not a stored task status.
 *
 * SQL mirrors that must stay in step, named rather than edited:
 * - the `webhook_investigation_tasks.status` column constraint restates the
 *   vocabulary below (schema in `packages/db`, migration
 *   `20260912202956_fresh_wild_pack`).
 * - the transition claim in `webhook-investigation-tasks.live.ts` pins the
 *   source row to `proposedInvestigationTaskStatus`, the only status a stored
 *   transition may leave.
 */

// The stored `webhook_investigation_tasks.status` vocabulary lives in the db
// enums leaf; re-exported here for existing consumers of this module.
export type { WebhookInvestigationTaskStatus }

/** The only status a stored task transition may claim from. */
export const proposedInvestigationTaskStatus: WebhookInvestigationTaskStatus =
  'proposed'

/** The status an approval claims; its replay may already be in flight. */
export const approvedInvestigationTaskStatus: WebhookInvestigationTaskStatus =
  'approved'

/** The outcomes that can move a stored task row. */
export type InvestigationTaskTransition =
  | { readonly kind: 'approve' }
  | { readonly kind: 'cancel' }

/**
 * The declared transition map: the status each operator outcome produces
 * from each stored status. `null` refuses the outcome — `completed` is
 * terminal, a cancelled task is never approved, and an approved task can no
 * longer be cancelled (its replay may already be in flight). Repeating the
 * outcome a task already holds re-enters it idempotently: an approved task
 * reuses its retained replay identity, and a cancelled one stays cancelled.
 */
const investigationTaskTransitions = {
  proposed: { approve: 'approved', cancel: 'cancelled' },
  approved: { approve: 'approved', cancel: null },
  cancelled: { approve: null, cancel: 'cancelled' },
  completed: { approve: null, cancel: null }
} as const satisfies Record<
  WebhookInvestigationTaskStatus,
  Record<InvestigationTaskTransition['kind'], WebhookInvestigationTaskStatus | null>
>

/** Applies one operator outcome; `null` refuses the transition. */
export function nextInvestigationTaskStatus(
  status: WebhookInvestigationTaskStatus,
  transition: InvestigationTaskTransition
): WebhookInvestigationTaskStatus | null {
  return investigationTaskTransitions[status][transition.kind]
}

/**
 * The status the store writes when it claims a proposal for one outcome. It
 * claims from `proposedInvestigationTaskStatus` alone, where every outcome is
 * legal.
 */
export function claimedInvestigationTaskStatus(
  transition: InvestigationTaskTransition
): WebhookInvestigationTaskStatus {
  return investigationTaskTransitions.proposed[transition.kind]
}

/**
 * The status a new task is born with: only a dead-lettered source proposes
 * a replay; every other diagnosis is a `completed` finding.
 */
export function initialInvestigationTaskStatus(
  diagnosis: WebhookInvestigationTask['diagnosis']
): WebhookInvestigationTaskStatus {
  if (diagnosis === 'receiver_unavailable') {
    return 'proposed'
  }
  return 'completed'
}

const AttemptEvidence = Schema.Struct({
  id: Schema.String,
  attemptedAt: Schema.String,
  responseStatus: Schema.NullOr(Schema.Finite),
  status: Schema.String
})

export const WebhookInvestigationTask = Schema.Struct({
  id: Schema.String,
  sourceDeliveryId: WebhookDeliveryId,
  requestedBy: Schema.NullOr(Schema.String),
  question: Schema.String,
  status: Schema.Literals(webhookInvestigationTaskStatuses),
  diagnosis: Schema.Literals([
    'retrying',
    'delivered',
    'receiver_unavailable',
    'receiver_rejected',
    'endpoint_disabled',
    'unknown'
  ]),
  evidence: Schema.Struct({
    endpointId: WebhookEndpointId,
    endpointUrl: Schema.String,
    eventType: Schema.String,
    deliveryStatus: Schema.String,
    lastResponseStatus: Schema.NullOr(Schema.Finite),
    attempts: Schema.Array(AttemptEvidence)
  }),
  replayDeliveryId: Schema.NullOr(WebhookDeliveryId),
  outcome: Schema.NullOr(
    Schema.Literals(['pending', 'delivered', 'failed', 'unavailable'])
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String
})
export type WebhookInvestigationTask = typeof WebhookInvestigationTask.Type

// oxlint-disable-next-line unicorn/throw-new-error -- Effect Schema.TaggedError is a curried class factory.
export class WebhookInvestigationTaskNotFound extends Schema.TaggedError<WebhookInvestigationTaskNotFound>()(
  'WebhookInvestigationTaskNotFound',
  { taskId: Schema.String },
  { httpApiStatus: 404 }
) {}
// oxlint-disable-next-line unicorn/throw-new-error -- Effect Schema.TaggedError is a curried class factory.
export class WebhookInvestigationTaskRejected extends Schema.TaggedError<WebhookInvestigationTaskRejected>()(
  'WebhookInvestigationTaskRejected',
  {
    reason: Schema.Literals([
      'source_unavailable',
      'proposal_changed',
      'not_proposed',
      'already_approved'
    ])
  },
  { httpApiStatus: 409 }
) {}

type TaskId = { readonly taskId: string }
type TaskError =
  | CapabilityUnavailable
  | WebhookInvestigationTaskNotFound
  | WebhookInvestigationTaskRejected
export class WebhookInvestigationTasks extends Context.Service<
  WebhookInvestigationTasks,
  {
    readonly create: (input: {
      readonly deliveryId: WebhookDeliveryId
      readonly question: string
    }) => Effect.Effect<WebhookInvestigationTask, TaskError, WorkspaceContext>
    readonly get: (
      input: TaskId
    ) => Effect.Effect<WebhookInvestigationTask, TaskError, WorkspaceContext>
    readonly list: Effect.Effect<
      ReadonlyArray<WebhookInvestigationTask>,
      TaskError,
      WorkspaceContext
    >
    readonly approve: (
      input: TaskId
    ) => Effect.Effect<WebhookInvestigationTask, TaskError, WorkspaceContext>
    readonly cancel: (
      input: TaskId
    ) => Effect.Effect<WebhookInvestigationTask, TaskError, WorkspaceContext>
  }
>()('@b2b-saas-starter/capabilities/WebhookInvestigationTasks') {}

/**
 * A replay's current delivery status is the authority for its task
 * outcome, read through the delivery owner's vocabulary: a dispatchable
 * delivery (still pending or retrying) keeps the outcome `pending`, a
 * delivered one settles it, and every terminal failure fails it. Retained
 * evidence missing entirely yields `unavailable`.
 */
export function investigationReplayOutcome(
  status: string | null
): WebhookInvestigationTask['outcome'] {
  if (status === null) {
    return 'unavailable'
  }
  if (status === deliveredDeliveryStatus) {
    return 'delivered'
  }
  if (isDispatchableDeliveryStatus(status)) {
    return 'pending'
  }
  return 'failed'
}

/** The stored side effects of claiming a proposal for one outcome. */
export function investigationTransition(
  taskId: string,
  transition: InvestigationTaskTransition
) {
  const status = claimedInvestigationTaskStatus(transition)
  if (transition.kind === 'approve') {
    return {
      status,
      replayDeliveryId: WebhookDeliveryId.make(`replay_${taskId}`),
      eventType: 'assistant_task.approved'
    } satisfies InvestigationClaim
  }
  return {
    status,
    replayDeliveryId: null,
    eventType: 'assistant_task.cancelled'
  } satisfies InvestigationClaim
}

type InvestigationClaim = {
  readonly status: WebhookInvestigationTaskStatus
  readonly replayDeliveryId: WebhookDeliveryId | null
  readonly eventType: 'assistant_task.approved' | 'assistant_task.cancelled'
}
