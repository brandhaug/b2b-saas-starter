import { type UserId } from '@b2b-saas-starter/db/ids'
import { AssistantDirectory } from '../assistant/directory.ts'
import { Billing } from '../billing/billing.ts'
import { batch, Database, RawD1 } from '@b2b-saas-starter/db/service'
import { apiTokens } from '@b2b-saas-starter/db/schema/developer-platform'
import { emailDeliveries } from '@b2b-saas-starter/db/schema/email-delivery'
import { notifications } from '@b2b-saas-starter/db/schema/notifications'
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken
} from '@b2b-saas-starter/db/schema/oauth'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Effect, Layer } from 'effect'
import { and, asc, count, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'

import { AccountDeletionBlocked, AccountDeletionRejected } from '../errors.ts'
import { orUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  AccountLifecycle,
  blockingWorkspaces,
  deletionMetadata,
  planAccountDeletion,
  type AccountDeletionPlan,
  type AccountLifecycleBinding,
  type MembershipForDeletion
} from './account-lifecycle.ts'
import { AuditEventLog, recordCompletedAudit } from './audit-event-log.ts'
import { scrubAuditEventsForAccount } from './account-lifecycle-audit.live.ts'
import { makeBindingCaller } from './plugin-binding-failure.ts'
import { withWorkspaceDeletionFence } from './workspace-deletion-fence.live.ts'
import {
  recordSecurityEvidence,
  type SecurityEvidenceSink
} from './security-recovery-evidence.ts'
import { toWorkspace } from './workspace-identity.ts'

const { callBinding } = makeBindingCaller<
  AccountLifecycleBinding,
  AccountDeletionRejected
>({
  capability: 'account-lifecycle',
  noBindingReason: 'no_account_lifecycle_binding',
  Rejected: AccountDeletionRejected
})

/**
 * D1-backed account lifecycle, driven from the auth surface's delete endpoint.
 *
 * The sequencing lives in the store, not here: the endpoint verifies the
 * password FIRST (a wrong password is a 4xx the binding classifier turns into
 * `AccountDeletionRejected`), then runs the app's `beforeDelete` hook — which
 * is where `prepareDeletion` executes — then removes the user row, then runs
 * `afterDelete` (`recordDeleted`). So this adapter's `deleteAccount` is the
 * password-verified hand-off and `prepareDeletion` the teardown, and a wrong
 * password never reaches a workspace.
 */
export function LiveAccountLifecycle(
  binding?: AccountLifecycleBinding,
  securityEvidence?: SecurityEvidenceSink
): Layer.Layer<
  AccountLifecycle,
  never,
  Database | RawD1 | AuditEventLog | AssistantDirectory | Billing
> {
  return Layer.effect(AccountLifecycle)(
    Effect.gen(function* () {
      const db = yield* Database
      const d1 = yield* RawD1
      const audit = yield* AuditEventLog
      const conversations = yield* AssistantDirectory
      const billing = yield* Billing

      const unavailable = orUnavailable('account-lifecycle')

      const peers = alias(workspaceMembers, 'peers')
      const membershipsOf = Effect.fn('AccountLifecycle.membershipsOf')(function* (
        userId: UserId
      ) {
        const rows = yield* unavailable(
          db
            .select({
              memberCount: count(peers.id),
              ownerCount: sql<number>`count(*) filter (where ${peers.role} = 'owner')`,
              memberId: workspaceMembers.id,
              role: workspaceMembers.role,
              id: workspaces.id,
              slug: workspaces.slug,
              name: workspaces.name,
              planId: workspaces.planId,
              suspended: workspaces.suspensionStatus
            })
            .from(workspaceMembers)
            .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
            .innerJoin(peers, eq(peers.workspaceId, workspaces.id))
            .where(eq(workspaceMembers.userId, userId))
            .groupBy(workspaceMembers.id)
            .orderBy(asc(workspaces.name))
        )
        return yield* Effect.forEach(
          rows,
          (row) =>
            Effect.gen(function* () {
              const { memberCount, ownerCount } = row
              const billingBlocked =
                memberCount <= 1 && !(yield* billing.workspaceDeletionAllowed(row.id))
              return {
                workspace: toWorkspace(row),
                memberId: row.memberId,
                role: row.role,
                ownerCount,
                memberCount,
                billingBlocked,
                suspended: row.suspended === 'suspended'
              } satisfies MembershipForDeletion
            }),
          { concurrency: 4 }
        )
      })

      function planDeletion(userId: UserId) {
        return Effect.map(membershipsOf(userId), planAccountDeletion)
      }

      const prepareDeletion = Effect.fn('AccountLifecycle.prepareDeletion')(function* (
        userId: UserId
      ) {
        // The memberships are kept beside the plan: the steps are the wire
        // shape (no internal row ids), and the leave binding needs the
        // membership row id the plugin addresses members by.
        const memberships = yield* membershipsOf(userId)
        const plan = planAccountDeletion(memberships)
        if (!plan.canDelete) {
          return yield* new AccountDeletionBlocked({
            workspaces: blockingWorkspaces(plan)
          })
        }
        const accountRows = yield* unavailable(
          db
            .select({ email: user.email })
            .from(user)
            .where(eq(user.id, userId))
            .limit(1)
        )
        const account = accountRows[0]
        if (!account) {
          return yield* new AccountDeletionRejected({ reason: 'unknown_user' })
        }
        yield* conversations.fence({ creatorUserId: userId })
        // Wire steps carry no internal row ids, so the leave binding reads the
        // membership row id from the kept memberships, keyed by workspace.
        const stepByWorkspace = new Map(
          plan.steps.map((step) => [step.workspace.id, step])
        )
        for (const membership of memberships) {
          const { workspace } = membership
          const workspaceId = workspace.id
          const step = stepByWorkspace.get(workspaceId)
          if (step === undefined) {
            continue
          }
          if (step.action === 'delete_workspace') {
            yield* withWorkspaceDeletionFence(
              db,
              workspaceId,
              Effect.gen(function* () {
                // The fence excludes later joins, but a join may have committed after planning.
                const members = yield* unavailable(
                  db
                    .select({
                      id: workspaceMembers.id,
                      userId: workspaceMembers.userId
                    })
                    .from(workspaceMembers)
                    .where(eq(workspaceMembers.workspaceId, workspaceId))
                    .limit(2)
                )
                if (
                  members.length !== 1 ||
                  members[0]?.id !== membership.memberId ||
                  members[0].userId !== userId
                ) {
                  return yield* new AccountDeletionBlocked({ workspaces: [workspace] })
                }
                yield* conversations.fence({ workspaceId })
                yield* callBinding(binding, (bound) =>
                  bound.deleteWorkspace({ workspaceId })
                )
              })
            )
            yield* recordSecurityEvidence(
              { kind: 'workspace_deleted', subjectId: workspaceId },
              securityEvidence
            )
            // A system event: `audit_events.workspace_id` cascades from the
            // row the binding just removed, so attributing the event to the
            // deleted workspace would delete it alongside its subject.
            yield* recordCompletedAudit(
              audit,
              {
                workspaceId: null,
                actorUserId: userId,
                actorType: 'user',
                eventType: 'workspace.deleted',
                targetType: 'workspace',
                targetId: workspaceId,
                metadata: {}
              },
              'account_lifecycle.workspace_deleted'
            )
          } else {
            yield* callBinding(binding, (bound) =>
              bound.leaveWorkspace({
                workspaceId,
                memberId: membership.memberId
              })
            )
            yield* recordSecurityEvidence(
              {
                kind: 'workspace_access_removed',
                subjectId: userId,
                workspaceId
              },
              securityEvidence
            )
            yield* recordCompletedAudit(
              audit,
              {
                workspaceId,
                actorUserId: userId,
                actorType: 'user',
                eventType: 'workspace_member.removed',
                targetType: 'workspace_member',
                targetId: userId,
                metadata: { reason: 'account_deleted' }
              },
              'account_lifecycle.workspace_access_removed'
            )
          }
        }
        // Personal delivery and notification rows are account data. The
        // foreign-key cascades cover linked rows when the user disappears;
        // remove them here as well so unlinked delivery evidence for this
        // mailbox cannot outlive the explicit deletion.
        yield* unavailable(
          db.delete(notifications).where(eq(notifications.userId, userId))
        )
        yield* unavailable(
          db
            .delete(emailDeliveries)
            .where(
              or(
                eq(emailDeliveries.userId, userId),
                and(
                  isNull(emailDeliveries.userId),
                  eq(emailDeliveries.recipient, account.email)
                )
              )
            )
        )
        // Retained audit rows keep event identity and timestamps, but do not
        // keep copied account identity. The capability-owned scrubber pages
        // and batches this work so deletion memory and D1 statements stay
        // bounded.
        yield* scrubAuditEventsForAccount({ id: userId, email: account.email }).pipe(
          Effect.provideService(Database, db),
          Effect.provideService(RawD1, d1)
        )
        // Detach the references that would outlive the account but block its
        // row's deletion: both columns carry a restricting foreign key to
        // `user.id` (no cascade, on purpose — history and attribution survive
        // as system rows). The audit rows keep describing what happened; the
        // tokens stay live or revoked as their workspace decides. Runs after
        // the loop so a blocked plan detaches nothing.
        yield* unavailable(
          db
            .update(apiTokens)
            .set({ createdByUserId: null })
            .where(eq(apiTokens.createdByUserId, userId))
        )
        // OAuth grants are personal credentials, not retained history. Delete
        // dependent access tokens before refresh tokens; shared client metadata
        // survives with its former owner's attribution detached.
        yield* unavailable(
          batch([
            db
              .delete(oauthAccessToken)
              .where(
                or(
                  eq(oauthAccessToken.userId, userId),
                  inArray(
                    oauthAccessToken.refreshId,
                    db
                      .select({ id: oauthRefreshToken.id })
                      .from(oauthRefreshToken)
                      .where(eq(oauthRefreshToken.userId, userId))
                  )
                )
              ),
            db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId)),
            db.delete(oauthConsent).where(eq(oauthConsent.userId, userId)),
            db
              .update(oauthClient)
              .set({ userId: null })
              .where(eq(oauthClient.userId, userId))
          ]).pipe(Effect.provideService(RawD1, d1))
        )
        return plan
      })

      const recordDeleted = Effect.fn('AccountLifecycle.recordDeleted')(
        function* (input: {
          readonly userId: UserId
          readonly plan: AccountDeletionPlan
        }) {
          yield* recordSecurityEvidence(
            { kind: 'account_deleted', subjectId: input.userId },
            securityEvidence
          )
          yield* recordCompletedAudit(
            audit,
            {
              workspaceId: null,
              // Actorless on purpose: `audit_events.actor_user_id` restricts on
              // `user.id`, and the actor row is gone by the time this runs.
              actorUserId: null,
              actorType: 'user',
              eventType: 'account.deleted',
              targetType: 'user',
              targetId: input.userId,
              metadata: deletionMetadata(input.plan)
            },
            'account_lifecycle.account_deleted'
          )
        }
      )

      return {
        planDeletion,
        prepareDeletion,
        recordDeleted,
        deleteAccount: Effect.fn('AccountLifecycle.deleteAccount')(function* (input) {
          // The plan gate runs here, before the password is asked for, so a
          // blocked user learns the blocking workspaces without a doomed
          // round trip. The store re-checks in its own hook: the check is
          // cheap and fail-closed wins over a stale plan.
          const plan = yield* planDeletion(input.userId)
          if (!plan.canDelete) {
            return yield* new AccountDeletionBlocked({
              workspaces: blockingWorkspaces(plan)
            })
          }
          yield* callBinding(binding, (bound) =>
            bound.deleteUser({ password: input.password })
          )
          return plan
        })
      }
    })
  )
}
