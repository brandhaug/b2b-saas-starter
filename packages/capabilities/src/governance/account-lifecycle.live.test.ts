import { ApiTokenId, UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { apiTokens } from '@b2b-saas-starter/db/schema/developer-platform'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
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
import { workspaceSubscriptions } from '@b2b-saas-starter/db/schema/billing'
import { Database, layerFromD1 } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, Layer } from 'effect'
import { describe, expect, layer } from '@effect/vitest'
import { eq, inArray, sql, and } from 'drizzle-orm'

import {
  AccountLifecycle,
  type AccountDeletionPlan,
  type AccountLifecycleBinding
} from './account-lifecycle.ts'
import { accountLifecycleContractCases } from './account-lifecycle.contract.ts'
import { makeAdminAccountLifecycleBinding } from './account-lifecycle-admin.live.ts'
import { WorkspaceSuspensionService } from './workspace-suspension.ts'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { makeLiveCapabilitiesLayer, type CapabilityServices } from '../layers.ts'
import { type StarterEnv } from '../runtime.ts'
import {
  fakeAccountLifecycleBinding,
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '../testing/live-harness.ts'

/** The only credential the fake's delete endpoint accepts. */
const DELETE_PASSWORD = 'correct-horse-battery-staple'

/**
 * The after-hook reads the plan the before-hook left behind. A missing plan
 * means the hook sequence was violated, and that is a store failure, not a
 * silent empty record.
 */
function readHandoffPlan(plan: AccountDeletionPlan | undefined) {
  if (plan === undefined) {
    return Effect.fail(
      new CapabilityUnavailable({
        capability: 'account-lifecycle',
        reason: 'no_plan_handoff'
      })
    )
  }
  return Effect.succeed(plan)
}

/**
 * The account-lifecycle services over the test D1, with no `WorkspaceContext`
 * — the same shape `runCapabilities` provides in the app, because every
 * account-lifecycle method is identity-keyed.
 */
function accountLifecycleLayer(
  d1: NonNullable<StarterEnv['DB']>,
  binding?: AccountLifecycleBinding
): Layer.Layer<CapabilityServices> {
  return makeLiveCapabilitiesLayer({ accountLifecycleBinding: binding }).pipe(
    Layer.provide(layerFromD1(d1))
  )
}

// The idempotent fixture state for the shared contract: one workspace whose
// only owner is `usr_stuck_owner`, with an admin and a plain member alongside.
// `onConflictDoNothing` keeps the per-case re-runs harmless; the refusal cases
// mutate nothing, so the state stays exact across the whole describe.
const contractState = Effect.gen(function* () {
  const db = yield* Database
  yield* db
    .insert(user)
    .values([
      {
        id: UserId.make('usr_stuck_owner'),
        email: 'stuck@live.test',
        name: 'Stuck Owner'
      },
      {
        id: UserId.make('usr_second_admin'),
        email: 'second@live.test',
        name: 'Second Admin'
      },
      { id: UserId.make('usr_planner'), email: 'planner@live.test', name: 'Planner' }
    ])
    .onConflictDoNothing()
  yield* db
    .insert(workspaces)
    .values({ id: WorkspaceId.make('wrk_stuck'), slug: 'stuck-lab', name: 'Stuck Lab' })
    .onConflictDoNothing()
  yield* db
    .insert(workspaceMembers)
    .values([
      {
        id: 'mem_stuck_owner',
        workspaceId: WorkspaceId.make('wrk_stuck'),
        userId: UserId.make('usr_stuck_owner'),
        role: 'owner'
      },
      {
        id: 'mem_second_admin',
        workspaceId: WorkspaceId.make('wrk_stuck'),
        userId: UserId.make('usr_second_admin'),
        role: 'admin'
      },
      {
        id: 'mem_planner',
        workspaceId: WorkspaceId.make('wrk_stuck'),
        userId: UserId.make('usr_planner'),
        role: 'member'
      }
    ])
    .onConflictDoNothing()
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('live account lifecycle', (it) => {
  it.effect(
    'rechecks sole membership after a join just before the deletion fence',
    () =>
      Effect.gen(function* () {
        const db = yield* Database
        const d1 = yield* TestD1
        const userId = UserId.make('usr_racing')
        const workspaceId = WorkspaceId.make('wrk_racing')
        yield* db
          .insert(user)
          .values({ id: userId, email: 'racing@live.test', name: 'Racing' })
        yield* db
          .insert(workspaces)
          .values({ id: workspaceId, slug: 'racing', name: 'Racing' })
        yield* db
          .insert(workspaceMembers)
          .values({ id: 'mem_racing', workspaceId, userId, role: 'owner' })
        yield* db.run(
          sql`CREATE TRIGGER join_before_fence BEFORE INSERT ON workspace_deletion_fences WHEN NEW.workspace_id='wrk_racing' BEGIN INSERT INTO workspace_members(id, workspaceId, userId, role) VALUES ('mem_racing_join',NEW.workspace_id,'usr_owner','member'); END`
        )
        const failed = yield* Effect.flatMap(AccountLifecycle, (lifecycle) =>
          lifecycle.prepareDeletion(userId)
        ).pipe(
          Effect.flip,
          Effect.provide(
            accountLifecycleLayer(d1, makeAdminAccountLifecycleBinding(d1))
          )
        )
        expect(failed).toMatchObject({
          _tag: 'AccountDeletionBlocked',
          workspaces: [{ id: workspaceId }]
        })
        expect(
          yield* db
            .select()
            .from(workspaceMembers)
            .where(eq(workspaceMembers.workspaceId, workspaceId))
        ).toHaveLength(2)
      })
  )

  it.effect('plans shared memberships past the D1 binding limit', () =>
    Effect.gen(function* () {
      const db = yield* Database
      const d1 = yield* TestD1
      yield* db.run(
        sql`WITH RECURSIVE ids(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM ids WHERE n<101) INSERT INTO workspaces(id,slug,name) SELECT 'wrk_many_'||n,'many-'||n,'Many '||n FROM ids`
      )
      for (const userId of ['usr_owner', 'usr_alice']) {
        yield* db.run(
          sql`INSERT INTO workspace_members(id, workspaceId, userId, role) SELECT ${userId}||id,id,${userId},'owner' FROM workspaces WHERE slug LIKE 'many-%'`
        )
      }
      const plan = yield* Effect.flatMap(AccountLifecycle, (lifecycle) =>
        lifecycle.planDeletion(UserId.make('usr_alice'))
      ).pipe(Effect.provide(accountLifecycleLayer(d1)))
      const shared = plan.steps.filter((step) =>
        step.workspace.slug.startsWith('many-')
      )
      expect(shared).toHaveLength(101)
      expect(shared.every((step) => step.action === 'leave')).toBe(true)
    })
  )

  it.effect(
    'blocks the whole account plan before teardown when a sole workspace has billing obligations',
    () =>
      Effect.gen(function* () {
        const db = yield* Database
        const d1 = yield* TestD1
        yield* db.insert(user).values({
          id: UserId.make('usr_billed_solo'),
          email: 'billed-solo@live.test',
          name: 'Billed solo'
        })
        yield* db.insert(workspaces).values({
          id: WorkspaceId.make('wrk_billed_solo'),
          slug: 'billed-solo',
          name: 'Billed solo'
        })
        yield* db.insert(workspaceMembers).values({
          id: 'mem_billed_solo',
          userId: UserId.make('usr_billed_solo'),
          workspaceId: WorkspaceId.make('wrk_billed_solo'),
          role: 'owner'
        })
        yield* db.insert(workspaceSubscriptions).values({
          workspaceId: WorkspaceId.make('wrk_billed_solo'),
          stripeCustomerId: 'cus_billed_solo',
          stripeSubscriptionId: 'sub_billed_solo',
          status: 'active',
          updatedAt: '2026-01-01T00:00:00.000Z'
        })
        const { binding, calls } = fakeAccountLifecycleBinding(db, {
          userId: UserId.make('usr_billed_solo'),
          password: DELETE_PASSWORD
        })
        yield* Effect.gen(function* () {
          const lifecycle = yield* AccountLifecycle
          expect(
            (yield* lifecycle.planDeletion(UserId.make('usr_billed_solo'))).steps[0]
              ?.action
          ).toBe('blocked_billing_workspace')
          expect(
            yield* lifecycle
              .prepareDeletion(UserId.make('usr_billed_solo'))
              .pipe(Effect.flip)
          ).toMatchObject({ _tag: 'AccountDeletionBlocked' })
          expect(calls).toHaveLength(0)
          expect(
            yield* db
              .select()
              .from(workspaceMembers)
              .where(eq(workspaceMembers.userId, UserId.make('usr_billed_solo')))
          ).toHaveLength(1)
        }).pipe(Effect.provide(accountLifecycleLayer(d1, binding)))
      })
  )
  it.effect('blocks indirect deletion of a suspended sole-member workspace', () =>
    Effect.gen(function* () {
      const db = yield* Database
      const d1 = yield* TestD1
      yield* db.insert(user).values({
        id: UserId.make('usr_suspended_solo'),
        email: 'suspended-solo@live.test',
        name: 'Solo'
      })
      yield* db.insert(workspaces).values({
        id: WorkspaceId.make('wrk_suspended_solo'),
        slug: 'suspended-solo',
        name: 'Suspended solo'
      })
      yield* db.insert(workspaceMembers).values({
        id: 'mem_suspended_solo',
        workspaceId: WorkspaceId.make('wrk_suspended_solo'),
        userId: UserId.make('usr_suspended_solo'),
        role: 'owner'
      })
      yield* Effect.gen(function* () {
        const suspension = yield* WorkspaceSuspensionService
        const lifecycle = yield* AccountLifecycle
        yield* suspension.transition({
          workspaceId: WorkspaceId.make('wrk_suspended_solo'),
          action: 'suspend',
          actor: { userId: UserId.make('usr_sysadmin') },
          internalReason: 'Review',
          customerExplanation: 'Contact support.'
        })
        const refusal = yield* lifecycle
          .prepareDeletion(UserId.make('usr_suspended_solo'))
          .pipe(Effect.flip)
        expect(refusal._tag).toBe('AccountDeletionBlocked')
        const memberships = yield* db
          .select()
          .from(workspaceMembers)
          .where(eq(workspaceMembers.userId, UserId.make('usr_suspended_solo')))
        expect(memberships).toHaveLength(1)
        const rows = yield* db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_suspended_solo')))
        expect(rows).toHaveLength(1)
        yield* suspension.transition({
          workspaceId: WorkspaceId.make('wrk_suspended_solo'),
          action: 'unsuspend',
          actor: { userId: UserId.make('usr_sysadmin') },
          internalReason: 'Resolved'
        })
        expect(
          (yield* lifecycle.planDeletion(UserId.make('usr_suspended_solo'))).canDelete
        ).toBe(true)
      }).pipe(Effect.provide(accountLifecycleLayer(d1)))
    })
  )

  describe('live account lifecycle contract', () => {
    const cases = accountLifecycleContractCases({
      workspaceId: WorkspaceId.make('wrk_stuck'),
      stuckOwner: UserId.make('usr_stuck_owner'),
      planner: UserId.make('usr_planner'),
      password: DELETE_PASSWORD,
      wrongPassword: ''
    })
    for (const contractCase of cases) {
      it.effect(contractCase.name, () =>
        Effect.gen(function* () {
          const d1 = yield* TestD1
          yield* contractState
          const { binding } = fakeAccountLifecycleBinding(yield* Database, {
            userId: UserId.make('usr_planner'),
            password: DELETE_PASSWORD
          })
          yield* contractCase.assert.pipe(
            Effect.provide(accountLifecycleLayer(d1, binding))
          )
        })
      )
    }
  })

  // The mixed happy path replays the store's exact sequence — password
  // check, the app's before-delete hook (`prepareDeletion`), the user-row
  // delete, the after-delete hook (`recordDeleted` receiving the plan the
  // before-hook produced, as the app hands it across).
  it.effect(
    'leaves shared workspaces, deletes sole-member ones, detaches the rows that would block the delete',
    () =>
      Effect.gen(function* () {
        const effectContext = yield* Effect.context<never>()

        const db = yield* Database
        const d1 = yield* TestD1
        yield* db.insert(user).values([
          {
            id: UserId.make('usr_mixed'),
            email: 'mixed@live.test',
            name: 'Mixed Owner'
          },
          {
            id: UserId.make('usr_co_owner'),
            email: 'co-owner@live.test',
            name: 'Co Owner'
          }
        ])
        yield* db.insert(workspaces).values([
          {
            id: WorkspaceId.make('wrk_mixed_solo'),
            slug: 'mixed-solo',
            name: 'Mixed Solo'
          },
          {
            id: WorkspaceId.make('wrk_mixed_shared'),
            slug: 'mixed-shared',
            name: 'Mixed Shared'
          },
          {
            id: WorkspaceId.make('wrk_unrelated'),
            slug: 'unrelated',
            name: 'Unrelated'
          }
        ])
        yield* db.insert(workspaceMembers).values([
          {
            id: 'mem_mixed_solo',
            workspaceId: WorkspaceId.make('wrk_mixed_solo'),
            userId: UserId.make('usr_mixed'),
            role: 'owner'
          },
          {
            id: 'mem_mixed_shared',
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            userId: UserId.make('usr_mixed'),
            role: 'owner'
          },
          {
            id: 'mem_co_owner',
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            userId: UserId.make('usr_co_owner'),
            role: 'owner'
          }
        ])
        yield* db.insert(oauthClient).values({
          id: 'client_mixed',
          clientId: 'mixed-client',
          userId: UserId.make('usr_mixed'),
          redirectUris: ['https://client.example/callback']
        })
        yield* db.insert(oauthConsent).values([
          {
            id: 'consent_mixed',
            clientId: 'mixed-client',
            userId: UserId.make('usr_mixed'),
            scopes: ['openid']
          },
          {
            id: 'consent_co_owner',
            clientId: 'mixed-client',
            userId: UserId.make('usr_co_owner'),
            scopes: ['openid']
          }
        ])
        yield* db.insert(oauthRefreshToken).values({
          id: 'refresh_mixed',
          token: 'refresh-mixed',
          clientId: 'mixed-client',
          userId: UserId.make('usr_mixed'),
          expiresAt: DateTime.toDate(DateTime.makeUnsafe('2030-01-01')),
          scopes: ['openid']
        })
        yield* db.insert(oauthAccessToken).values({
          id: 'access_mixed',
          token: 'access-mixed',
          clientId: 'mixed-client',
          userId: UserId.make('usr_mixed'),
          refreshId: 'refresh_mixed',
          expiresAt: DateTime.toDate(DateTime.makeUnsafe('2030-01-01')),
          scopes: ['openid']
        })
        // Rows the delete must detach: an audit event and an API token that
        // reference the user through restricting foreign keys.
        yield* db.insert(auditEvents).values([
          {
            id: 'aud_mixed_owned',
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            actorUserId: UserId.make('usr_mixed'),
            actorType: 'user',
            eventType: 'workspace_member.added',
            targetType: 'workspace_member',
            targetId: 'usr_co_owner',
            metadata: {},
            createdAt: '2026-07-03T09:00:00.000Z'
          }
        ])
        yield* db.insert(apiTokens).values({
          id: ApiTokenId.make('tok_mixed_created'),
          workspaceId: WorkspaceId.make('wrk_mixed_shared'),
          name: 'Mixed Token',
          tokenPrefix: 'bsk_live_mixed',
          tokenHash: 'hash_mixed_created',
          scopes: ['read'],
          createdByUserId: UserId.make('usr_mixed'),
          createdAt: '2026-07-03T09:00:00.000Z'
        })
        yield* db.insert(emailDeliveries).values([
          {
            id: 'email_mixed_linked',
            purpose: 'notification',
            recipient: 'mixed@live.test',
            userId: UserId.make('usr_mixed'),
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            status: 'accepted',
            createdAt: '2026-07-03T09:00:00.000Z',
            updatedAt: '2026-07-03T09:00:00.000Z',
            retryUntil: '2026-07-03T09:00:00.000Z',
            nextAttemptAt: '2026-07-03T09:00:00.000Z',
            attemptCount: 1,
            uncertain: false,
            revision: 1
          },
          {
            id: 'email_mixed_unlinked',
            purpose: 'notification',
            recipient: 'mixed@live.test',
            status: 'accepted',
            createdAt: '2026-07-03T09:00:00.000Z',
            updatedAt: '2026-07-03T09:00:00.000Z',
            retryUntil: '2026-07-03T09:00:00.000Z',
            nextAttemptAt: '2026-07-03T09:00:00.000Z',
            attemptCount: 1,
            uncertain: false,
            revision: 1
          },
          {
            id: 'email_other_recipient',
            purpose: 'notification',
            recipient: 'other@live.test',
            status: 'accepted',
            createdAt: '2026-07-03T09:00:00.000Z',
            updatedAt: '2026-07-03T09:00:00.000Z',
            retryUntil: '2026-07-03T09:00:00.000Z',
            nextAttemptAt: '2026-07-03T09:00:00.000Z',
            attemptCount: 1,
            uncertain: false,
            revision: 1
          }
        ])
        yield* db.insert(notifications).values([
          {
            id: 'notification_mixed_personal',
            userId: UserId.make('usr_mixed'),
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            title: 'Personal notice',
            message: 'For Mixed Owner',
            createdAt: '2026-07-03T09:00:00.000Z'
          },
          {
            id: 'notification_mixed_other',
            userId: UserId.make('usr_co_owner'),
            workspaceId: WorkspaceId.make('wrk_mixed_shared'),
            title: 'Shared notice',
            message: 'For Co Owner',
            createdAt: '2026-07-03T09:00:00.000Z'
          }
        ])
        yield* db.insert(auditEvents).values({
          id: 'aud_mixed_identity',
          workspaceId: WorkspaceId.make('wrk_mixed_shared'),
          actorUserId: UserId.make('usr_mixed'),
          actorType: 'user',
          eventType: 'workspace_member.added',
          targetType: 'workspace_member',
          targetId: 'usr_co_owner',
          metadata: {
            email: 'mixed@live.test',
            name: 'Mixed Owner',
            nested: { email: 'mixed@live.test' }
          },
          createdAt: '2026-07-03T09:00:00.000Z'
        })
        yield* db.insert(auditEvents).values({
          id: 'aud_mixed_recipient',
          workspaceId: WorkspaceId.make('wrk_mixed_shared'),
          actorUserId: UserId.make('usr_co_owner'),
          actorType: 'user',
          eventType: 'workspace_invitation.sent',
          targetType: 'workspace_invitation',
          targetId: 'inv_mixed',
          metadata: { email: 'mixed@live.test', role: 'member' },
          createdAt: '2026-07-03T09:00:00.000Z'
        })
        yield* db.insert(auditEvents).values({
          id: 'aud_unrelated_name_prose',
          workspaceId: WorkspaceId.make('wrk_unrelated'),
          actorUserId: UserId.make('usr_co_owner'),
          actorType: 'user',
          eventType: 'workspace.note.created',
          targetType: 'workspace',
          targetId: 'wrk_unrelated',
          metadata: { message: 'Mixed Owner submitted a request' },
          createdAt: '2026-07-03T09:00:00.000Z'
        })

        // The hook handoff: the plan the before-hook computes is what the
        // after-hook records, exactly as the app's `databaseHooks` wiring
        // passes it across (keyed by request there, by closure here).
        let hookPlan: AccountDeletionPlan | undefined
        const { binding, calls } = fakeAccountLifecycleBinding(db, {
          userId: UserId.make('usr_mixed'),
          password: DELETE_PASSWORD,
          // Better Auth calls these hooks as plain promise callbacks outside any
          // Effect runtime; running with the test's context is the port.
          beforeDelete: (userId) =>
            Effect.runPromiseWith(effectContext)(
              Effect.flatMap(AccountLifecycle, (lifecycle) =>
                lifecycle.prepareDeletion(userId)
              ).pipe(
                Effect.provide(accountLifecycleLayer(d1, binding)),
                Effect.tap((plan) =>
                  Effect.sync(() => {
                    hookPlan = plan
                  })
                ),
                Effect.asVoid
              )
            ),
          afterDelete: (userId) =>
            Effect.runPromiseWith(effectContext)(
              Effect.flatMap(AccountLifecycle, (lifecycle) =>
                Effect.flatMap(readHandoffPlan(hookPlan), (plan) =>
                  lifecycle.recordDeleted({ userId, plan })
                )
              ).pipe(Effect.provide(accountLifecycleLayer(d1, binding)))
            )
        })

        // A target scrub may narrow metadata but must never rewrite a different actor.
        yield* db.run(
          sql`CREATE TRIGGER forbid_actor_rewrite BEFORE UPDATE OF actor_user_id ON audit_events WHEN OLD.id='aud_mixed_recipient' BEGIN SELECT RAISE(ABORT,'stale actor'); END`
        )
        const executed = yield* Effect.flatMap(AccountLifecycle, (lifecycle) =>
          lifecycle.deleteAccount({
            userId: UserId.make('usr_mixed'),
            password: DELETE_PASSWORD
          })
        ).pipe(Effect.provide(accountLifecycleLayer(d1, binding)))

        const removed = yield* db
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.eventType, 'workspace_member.removed'),
              eq(auditEvents.targetId, 'usr_mixed')
            )
          )
        expect(removed).toMatchObject([
          { actorUserId: null, metadata: { reason: 'account_deleted' } }
        ])
        expect(hookPlan).toEqual(executed)
        expect(executed.steps.map((step) => step.action).toSorted()).toEqual([
          'delete_workspace',
          'leave'
        ])
        expect(calls).toEqual([
          { password: DELETE_PASSWORD },
          { workspaceId: 'wrk_mixed_shared', memberId: 'mem_mixed_shared' },
          { workspaceId: 'wrk_mixed_solo' }
        ])

        // The sole-member workspace is gone; the shared one survives.
        const solo = yield* db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_mixed_solo')))
        expect(solo).toHaveLength(0)
        const shared = yield* db
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_mixed_shared')))
        expect(shared).toHaveLength(1)

        // The restricting references were detached, not deleted.
        const detachedAudit = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.id, 'aud_mixed_owned'))
        expect(detachedAudit[0]?.actorUserId).toBeNull()
        const detachedToken = yield* db
          .select()
          .from(apiTokens)
          .where(eq(apiTokens.id, ApiTokenId.make('tok_mixed_created')))
        expect(detachedToken[0]?.createdByUserId).toBeNull()

        const deliveries = yield* db.select().from(emailDeliveries)
        expect(deliveries.map((row) => row.id)).toEqual(['email_other_recipient'])
        const remainingNotifications = yield* db
          .select()
          .from(notifications)
          .where(
            inArray(notifications.id, [
              'notification_mixed_personal',
              'notification_mixed_other'
            ])
          )
        expect(remainingNotifications.map((row) => row.id)).toEqual([
          'notification_mixed_other'
        ])
        const scrubbedAudit = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.id, 'aud_mixed_identity'))
        expect(scrubbedAudit[0]?.actorUserId).toBeNull()
        expect(scrubbedAudit[0]?.metadata).toEqual({})
        const scrubbedRecipientAudit = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.id, 'aud_mixed_recipient'))
        expect(scrubbedRecipientAudit[0]?.actorUserId).toBe('usr_co_owner')
        expect(scrubbedRecipientAudit[0]?.metadata).toEqual({ role: 'member' })
        const unrelatedAudit = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.id, 'aud_unrelated_name_prose'))
        expect(unrelatedAudit[0]?.metadata).toEqual({
          message: 'Mixed Owner submitted a request'
        })

        // The account row itself is gone (the fake's store half), and the
        // `account.deleted` event survived it, actorless.
        const account = yield* db
          .select()
          .from(user)
          .where(eq(user.id, UserId.make('usr_mixed')))
        expect(account).toHaveLength(0)
        expect(
          yield* db
            .select()
            .from(oauthRefreshToken)
            .where(eq(oauthRefreshToken.userId, UserId.make('usr_mixed')))
        ).toHaveLength(0)
        expect(
          yield* db
            .select()
            .from(oauthAccessToken)
            .where(eq(oauthAccessToken.userId, UserId.make('usr_mixed')))
        ).toHaveLength(0)
        expect(
          yield* db
            .select()
            .from(oauthConsent)
            .where(eq(oauthConsent.userId, UserId.make('usr_mixed')))
        ).toHaveLength(0)
        expect(
          yield* db
            .select()
            .from(oauthConsent)
            .where(eq(oauthConsent.id, 'consent_co_owner'))
        ).toHaveLength(1)
        expect(
          (yield* db
            .select()
            .from(oauthClient)
            .where(eq(oauthClient.id, 'client_mixed')))[0]?.userId
        ).toBeNull()
        const deletedEvents = yield* db
          .select()
          .from(auditEvents)
          .where(eq(auditEvents.eventType, 'account.deleted'))
        const deleted = deletedEvents.find((row) => row.targetId === 'usr_mixed')
        expect(deleted?.actorUserId).toBeNull()
        expect(deleted?.metadata).toEqual({
          workspacesLeft: 1,
          workspacesDeleted: 1
        })
      })
  )

  it.effect('admin binding tears down the target rows through D1', () =>
    Effect.gen(function* () {
      const db = yield* Database
      const d1 = yield* TestD1
      yield* db.insert(user).values({
        id: UserId.make('usr_admin_binding'),
        email: 'admin-binding@live.test',
        name: 'Admin Binding'
      })
      yield* db.insert(workspaces).values({
        id: WorkspaceId.make('wrk_admin_binding'),
        slug: 'admin-binding',
        name: 'Admin Binding'
      })
      yield* db.insert(workspaceMembers).values({
        id: 'mem_admin_binding',
        workspaceId: WorkspaceId.make('wrk_admin_binding'),
        userId: UserId.make('usr_admin_binding'),
        role: 'member'
      })

      const binding = makeAdminAccountLifecycleBinding(d1)
      yield* Effect.promise(() =>
        binding.leaveWorkspace({
          workspaceId: WorkspaceId.make('wrk_admin_binding'),
          memberId: 'mem_admin_binding'
        })
      )
      const members = yield* db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.id, 'mem_admin_binding'))
      expect(members).toHaveLength(0)

      yield* Effect.promise(() =>
        binding.deleteWorkspace({ workspaceId: WorkspaceId.make('wrk_admin_binding') })
      )
      const remaining = yield* db
        .select()
        .from(workspaces)
        .where(eq(workspaces.id, WorkspaceId.make('wrk_admin_binding')))
      expect(remaining).toHaveLength(0)
    })
  )

  it.effect('fails as unavailable when no binding is configured', () =>
    Effect.gen(function* () {
      yield* contractState
      const d1 = yield* TestD1
      const error = yield* Effect.flip(
        Effect.flatMap(AccountLifecycle, (lifecycle) =>
          lifecycle.deleteAccount({
            userId: UserId.make('usr_planner'),
            password: DELETE_PASSWORD
          })
        ).pipe(Effect.provide(accountLifecycleLayer(d1)))
      )
      expect(error).toBeInstanceOf(CapabilityUnavailable)
      expect(error instanceof CapabilityUnavailable && error.reason).toBe(
        'no_account_lifecycle_binding'
      )
    })
  )

  // The plan gate reads even when the write half is unbound — the
  // provider-light posture the other binding-backed capabilities take.
  it.effect('plans with no binding configured', () =>
    Effect.gen(function* () {
      yield* contractState
      const d1 = yield* TestD1
      const plan = yield* Effect.flatMap(AccountLifecycle, (lifecycle) =>
        lifecycle.planDeletion(UserId.make('usr_stuck_owner'))
      ).pipe(Effect.provide(accountLifecycleLayer(d1)))
      expect(plan.canDelete).toBe(false)
      expect(plan.steps[0]?.action).toBe('blocked_sole_owner')
    })
  )
})
