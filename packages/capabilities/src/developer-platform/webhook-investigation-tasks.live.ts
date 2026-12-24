import { workspaceAuditAttribution } from '@b2b-saas-starter/billing/ports'
import { WebhookDeliveryId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { and, desc, eq, sql } from 'drizzle-orm'
import { DateTime, Effect, Layer, Schema } from 'effect'
import { webhookInvestigationTasks } from '@b2b-saas-starter/db/schema/developer-platform'
import { Database } from '@b2b-saas-starter/db/service'
import { orUnavailable } from '@b2b-saas-starter/failure/capability'
import { newCapabilityId } from '../internal/ids.ts'
import { AuditEventLog } from '../governance/audit-event-log.ts'
import { auditedMutations } from '../governance/audited-mutation.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import {
  deadLetteredDeliveryStatus,
  deliveredDeliveryStatus,
  isDispatchableDeliveryStatus
} from './webhook-delivery-plan.ts'
import { WebhookDeliveries } from './webhook-deliveries.ts'
import {
  approvedInvestigationTaskStatus,
  claimedInvestigationTaskStatus,
  initialInvestigationTaskStatus,
  investigationReplayOutcome,
  investigationTransition,
  nextInvestigationTaskStatus,
  proposedInvestigationTaskStatus,
  WebhookInvestigationTask,
  WebhookInvestigationTaskNotFound,
  WebhookInvestigationTaskRejected,
  WebhookInvestigationTasks,
  type InvestigationTaskTransition,
  type WebhookInvestigationTaskStatus
} from './webhook-investigation-tasks.ts'

const unavailable = orUnavailable('webhook-investigation-tasks')
const decodeTask = Schema.decodeUnknownEffect(WebhookInvestigationTask)

/** Why a task refused cancellation: an approved replay may be in flight. */
function cancellationRefused(status: WebhookInvestigationTaskStatus) {
  if (status === approvedInvestigationTaskStatus) {
    return new WebhookInvestigationTaskRejected({ reason: 'already_approved' })
  }
  return new WebhookInvestigationTaskRejected({ reason: 'not_proposed' })
}

export const LiveWebhookInvestigationTasks = Layer.effect(WebhookInvestigationTasks)(
  Effect.gen(function* () {
    const db = yield* Database
    const audit = yield* AuditEventLog
    const mutate = yield* auditedMutations({
      prepareAuditRecord: audit.prepareRecord,
      unavailable
    })
    function decode(row: typeof webhookInvestigationTasks.$inferSelect) {
      return unavailable(
        decodeTask({
          ...row.record,
          id: row.id,
          createdAt: row.createdAt,
          status: row.status,
          replayDeliveryId: row.replayDeliveryId,
          outcome: null,
          updatedAt: row.updatedAt
        })
      )
    }
    const store = {
      get: Effect.fn('WebhookInvestigationTasks.store.get')(function* (
        workspaceId: WorkspaceId,
        taskId: string
      ) {
        const rows = yield* unavailable(
          db
            .select()
            .from(webhookInvestigationTasks)
            .where(
              and(
                eq(webhookInvestigationTasks.id, taskId),
                eq(webhookInvestigationTasks.workspaceId, workspaceId)
              )
            )
            .limit(1)
        )
        if (rows[0] === undefined) {
          return null
        }
        return yield* decode(rows[0])
      }),
      list: Effect.fn('WebhookInvestigationTasks.store.list')(function* (
        workspaceId: WorkspaceId
      ) {
        const rows = yield* unavailable(
          db
            .select()
            .from(webhookInvestigationTasks)
            .where(eq(webhookInvestigationTasks.workspaceId, workspaceId))
            .orderBy(
              desc(webhookInvestigationTasks.createdAt),
              desc(webhookInvestigationTasks.id)
            )
            .limit(30)
        )
        return yield* Effect.forEach(rows, decode)
      }),
      insert: Effect.fn('WebhookInvestigationTasks.store.insert')(function* (
        task: WebhookInvestigationTask
      ) {
        const ctx = yield* WorkspaceContext
        yield* mutate({
          matched: Effect.succeed(true),
          auditEvent: {
            ...workspaceAuditAttribution(ctx),
            eventType: 'assistant_task.created',
            targetType: 'assistant_task',
            targetId: task.id,
            metadata: { sourceDeliveryId: task.sourceDeliveryId }
          },
          write: () => [
            db.insert(webhookInvestigationTasks).values({
              id: task.id,
              workspaceId: ctx.workspace.id,
              status: task.status,
              record: {
                sourceDeliveryId: task.sourceDeliveryId,
                requestedBy: task.requestedBy,
                question: task.question,
                diagnosis: task.diagnosis,
                evidence: {
                  ...task.evidence,
                  attempts: task.evidence.attempts.map((attempt) => ({ ...attempt }))
                }
              },
              createdAt: task.createdAt,
              updatedAt: task.updatedAt
            })
          ]
        })
      }),
      transition: Effect.fn('WebhookInvestigationTasks.store.transition')(function* (
        task: WebhookInvestigationTask,
        transition: InvestigationTaskTransition
      ) {
        const ctx = yield* WorkspaceContext
        const transitionId = yield* newCapabilityId('transition')
        const updatedAt = DateTime.formatIso(yield* DateTime.now)
        const change = investigationTransition(task.id, transition)
        return yield* mutate({
          matched: Effect.succeed(true),
          auditEvent: {
            ...workspaceAuditAttribution(ctx),
            eventType: change.eventType,
            targetType: 'assistant_task',
            targetId: task.id,
            metadata: { sourceDeliveryId: task.sourceDeliveryId }
          },
          write: () => [
            db
              .update(webhookInvestigationTasks)
              .set({
                status: change.status,
                transitionId,
                updatedAt,
                replayDeliveryId: change.replayDeliveryId
              })
              .where(
                and(
                  eq(webhookInvestigationTasks.id, task.id),
                  eq(webhookInvestigationTasks.workspaceId, ctx.workspace.id),
                  eq(webhookInvestigationTasks.status, proposedInvestigationTaskStatus)
                )
              )
          ],
          transition: {
            condition: sql`exists (select 1 from ${webhookInvestigationTasks} where ${webhookInvestigationTasks.id} = ${task.id} and ${webhookInvestigationTasks.workspaceId} = ${ctx.workspace.id} and ${webhookInvestigationTasks.transitionId} = ${transitionId})`,
            alongside: []
          }
        })
      })
    }
    const webhooks = yield* WebhookDeliveries
    const read = Effect.fn('WebhookInvestigationTasks.read')(function* (
      taskId: string
    ) {
      const ctx = yield* WorkspaceContext
      const task = yield* store.get(ctx.workspace.id, taskId)
      if (task === null) {
        return yield* new WebhookInvestigationTaskNotFound({ taskId })
      }
      return task
    })
    const inspect = Effect.fn('WebhookInvestigationTasks.inspect')(function* (
      deliveryId: WebhookDeliveryId
    ) {
      return yield* webhooks
        .inspectDelivery({ deliveryId })
        .pipe(
          Effect.catchTag('WebhookDeliveryNotFound', () =>
            Effect.fail(
              new WebhookInvestigationTaskRejected({ reason: 'source_unavailable' })
            )
          )
        )
    })
    const project = Effect.fn('WebhookInvestigationTasks.project')(function* (
      task: WebhookInvestigationTask
    ) {
      if (task.replayDeliveryId === null) {
        return task
      }
      const result = yield* webhooks
        .inspectDelivery({ deliveryId: task.replayDeliveryId })
        .pipe(
          Effect.map(({ delivery }) => investigationReplayOutcome(delivery.status)),
          Effect.catchTag('WebhookDeliveryNotFound', () =>
            Effect.succeed<WebhookInvestigationTask['outcome']>('unavailable')
          )
        )
      return { ...task, outcome: result }
    })
    const create = Effect.fn('WebhookInvestigationTasks.create')(function* (input: {
      readonly deliveryId: WebhookDeliveryId
      readonly question: string
    }) {
      const ctx = yield* WorkspaceContext
      const { delivery, endpoint, attempts } = yield* inspect(input.deliveryId)
      let diagnosis: WebhookInvestigationTask['diagnosis'] = 'unknown'
      if (delivery.status === deliveredDeliveryStatus) {
        diagnosis = 'delivered'
      } else if (isDispatchableDeliveryStatus(delivery.status)) {
        diagnosis = 'retrying'
      } else if (!endpoint.enabled) {
        diagnosis = 'endpoint_disabled'
      } else if (
        delivery.responseStatus !== null &&
        delivery.responseStatus >= 400 &&
        delivery.responseStatus < 500
      ) {
        diagnosis = 'receiver_rejected'
      } else if (delivery.status === deadLetteredDeliveryStatus) {
        diagnosis = 'receiver_unavailable'
      }
      const now = DateTime.formatIso(yield* DateTime.now)
      const status = initialInvestigationTaskStatus(diagnosis)
      const task: WebhookInvestigationTask = {
        id: yield* newCapabilityId('task'),
        sourceDeliveryId: delivery.id,
        requestedBy: ctx.actor?.userId ?? null,
        question: input.question,
        status,
        diagnosis,
        evidence: {
          endpointId: endpoint.id,
          endpointUrl: endpoint.url,
          eventType: delivery.eventType,
          deliveryStatus: delivery.status,
          lastResponseStatus: delivery.responseStatus,
          attempts: attempts
            .toSorted(
              (a, b) =>
                b.attemptedAt.localeCompare(a.attemptedAt) || b.id.localeCompare(a.id)
            )
            .slice(0, 10)
            .map((attempt) => ({
              id: attempt.id,
              attemptedAt: attempt.attemptedAt,
              responseStatus: attempt.responseStatus,
              status: attempt.status
            }))
        },
        replayDeliveryId: null,
        outcome: null,
        createdAt: now,
        updatedAt: now
      }
      yield* store.insert(task)
      return task
    })
    const get = Effect.fn('WebhookInvestigationTasks.get')(function* (input: {
      readonly taskId: string
    }) {
      return yield* project(yield* read(input.taskId))
    })
    const list = Effect.gen(function* () {
      const ctx = yield* WorkspaceContext
      return yield* Effect.forEach(yield* store.list(ctx.workspace.id), project, {
        concurrency: 4
      })
    }).pipe(Effect.withSpan('WebhookInvestigationTasks.list'))
    const approve = Effect.fn('WebhookInvestigationTasks.approve')(function* (input: {
      readonly taskId: string
    }) {
      const transition = { kind: 'approve' } as const
      let task = yield* read(input.taskId)
      // The machine refuses approval from every status but proposed and
      // already-approved (the map's only legal `approve` sources).
      if (nextInvestigationTaskStatus(task.status, transition) === null) {
        return yield* new WebhookInvestigationTaskRejected({ reason: 'not_proposed' })
      }
      if (task.status === proposedInvestigationTaskStatus) {
        const { endpoint, delivery } = yield* inspect(task.sourceDeliveryId)
        if (
          endpoint.url !== task.evidence.endpointUrl ||
          !endpoint.enabled ||
          delivery.status !== task.evidence.deliveryStatus
        ) {
          return yield* new WebhookInvestigationTaskRejected({
            reason: 'proposal_changed'
          })
        }
        yield* store.transition(task, transition)
        task = yield* read(task.id)
        if (task.status !== claimedInvestigationTaskStatus(transition)) {
          return yield* new WebhookInvestigationTaskRejected({ reason: 'not_proposed' })
        }
      }
      yield* webhooks
        .replayDelivery({
          deliveryId: task.sourceDeliveryId,
          replayDeliveryId: WebhookDeliveryId.make(`replay_${task.id}`),
          expectedEndpointUrl: task.evidence.endpointUrl,
          expectedStatus: deadLetteredDeliveryStatus
        })
        .pipe(
          Effect.catchTags({
            WebhookDeliveryNotFound: () =>
              Effect.fail(
                new WebhookInvestigationTaskRejected({ reason: 'source_unavailable' })
              ),
            WebhookDispatchRejected: () =>
              Effect.fail(
                new WebhookInvestigationTaskRejected({ reason: 'proposal_changed' })
              )
          })
        )
      return yield* project(task)
    })
    const cancel = Effect.fn('WebhookInvestigationTasks.cancel')(function* (input: {
      readonly taskId: string
    }) {
      const transition = { kind: 'cancel' } as const
      const task = yield* read(input.taskId)
      if (nextInvestigationTaskStatus(task.status, transition) === null) {
        return yield* cancellationRefused(task.status)
      }
      // A repeat cancellation is already settled; only a proposal is claimed.
      if (task.status !== proposedInvestigationTaskStatus) {
        return task
      }
      yield* store.transition(task, transition)
      // A concurrent cancellation that won the claim still leaves the
      // requested outcome; a concurrent approval does not.
      const result = yield* read(task.id)
      if (result.status !== claimedInvestigationTaskStatus(transition)) {
        return yield* cancellationRefused(result.status)
      }
      return result
    })
    return WebhookInvestigationTasks.of({ create, get, list, approve, cancel })
  })
)
