// oxlint-disable effect/noAsyncFunction -- these callbacks exercise Better Auth's Promise-shaped hook port against the real D1 adapter.

import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { type DrizzleDatabase } from './ports.ts'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { notifications } from '@b2b-saas-starter/db/schema/notifications'
import { user } from '@b2b-saas-starter/db/schema/auth'
import {
  workspaceInvitations,
  workspaceMembers,
  workspaces
} from '@b2b-saas-starter/db/schema/workspaces'
import { Effect, Result } from 'effect'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from '@effect/vitest'
import { Auth } from './index.ts'
import {
  buildAuthLayer,
  enableTotp,
  authSuite,
  signUpSession
} from './test-auth-layer.ts'

// The organization plugin is only observable through a real database: its
// `modelName` overrides, its `additionalFields`, and its role table all resolve
// inside Better Auth and reach D1 as SQL. Asserting the options object instead
// would pass even if no endpoint ever found a table, so this suite drives
// `Auth.api` against a local D1 (workerd) with every committed migration
// applied.

let db: DrizzleDatabase

const run = authSuite((database) => {
  db = database
})

/** The plugin needs an existing user to own the workspace it creates. */
function seedUser(id: UserId, email: string) {
  return Effect.promise(() => db.insert(user).values({ id, email, name: email }).run())
}

describe('organization plugin', () => {
  it.live('creates a workspace through the remapped organization model', () =>
    run(
      Effect.gen(function* () {
        yield* seedUser(UserId.make('usr_acme_owner'), 'owner@acme.test')
        const auth = yield* Auth.Tag

        const created = yield* auth.api.createOrganization({
          body: { name: 'Acme', slug: 'acme', userId: 'usr_acme_owner' }
        })

        expect(created.slug).toBe('acme')

        const rows = yield* Effect.promise(() =>
          db.select().from(workspaces).where(eq(workspaces.slug, 'acme'))
        )
        expect(rows).toHaveLength(1)
        expect(rows[0]?.name).toBe('Acme')
      })
    )
  )

  it.live('carries planId and updatedAt as organization additional fields', () =>
    run(
      Effect.gen(function* () {
        yield* seedUser(UserId.make('usr_plan_owner'), 'owner@plan.test')
        const auth = yield* Auth.Tag

        const created = yield* auth.api.createOrganization({
          body: { name: 'Plan Co', slug: 'plan-co', userId: 'usr_plan_owner' }
        })

        // A column the plugin does not declare is stripped from every endpoint
        // response, so reading these back proves they are declared, not merely
        // defaulted by SQLite.
        expect(created.planId).toBe('starter')
        expect(created.updatedAt).toBeInstanceOf(Date)
      })
    )
  )

  it.live('creates an invitation through the remapped invitation model', () =>
    run(
      Effect.gen(function* () {
        const { headers } = yield* signUpSession('inviter@invite.test')
        const auth = yield* Auth.Tag

        const workspace = yield* auth.api.createOrganization({
          body: { name: 'Invite Co', slug: 'invite-co' },
          headers
        })
        const invitation = yield* auth.api.createInvitation({
          body: {
            email: 'newcomer@invite.test',
            role: 'member',
            organizationId: workspace.id
          },
          headers
        })

        expect(invitation.email).toBe('newcomer@invite.test')

        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(workspaceInvitations)
            .where(eq(workspaceInvitations.email, 'newcomer@invite.test'))
        )
        expect(rows).toHaveLength(1)
        expect(rows[0]?.status).toBe('pending')
        expect(rows[0]?.workspaceId).toBe(workspace.id)
      })
    )
  )

  it.live('answers hasPermission from the starter statement set', () =>
    run(
      Effect.gen(function* () {
        const { headers } = yield* signUpSession('owner@perm.test')
        const auth = yield* Auth.Tag

        const workspace = yield* auth.api.createOrganization({
          body: { name: 'Perm Co', slug: 'perm-co' },
          headers
        })
        // `apiToken` is a starter resource. The plugin's own statement set has
        // no such resource, so a true answer can only come from packages/authz.
        const result = yield* auth.api.hasPermission({
          body: {
            organizationId: workspace.id,
            permissions: { apiToken: ['create'] }
          },
          headers
        })

        expect(result.success).toBe(true)
      })
    )
  )

  it.live('keeps the plugin default statements working under the starter roles', () =>
    run(
      Effect.gen(function* () {
        const owner = yield* signUpSession('owner@roles.test')
        const member = yield* signUpSession('member@roles.test')
        const auth = yield* Auth.Tag

        const workspace = yield* auth.api.createOrganization({
          body: { name: 'Roles Co', slug: 'roles-co' },
          headers: owner.headers
        })
        yield* auth.api.addMember({
          body: {
            userId: member.userId,
            organizationId: workspace.id,
            role: 'member'
          }
        })

        const ownerUpdates = yield* auth.api.hasPermission({
          body: {
            organizationId: workspace.id,
            permissions: { organization: ['update'] }
          },
          headers: owner.headers
        })
        const memberUpdates = yield* auth.api.hasPermission({
          body: {
            organizationId: workspace.id,
            permissions: { organization: ['update'] }
          },
          headers: member.headers
        })
        const memberReadsNotifications = yield* auth.api.hasPermission({
          body: {
            organizationId: workspace.id,
            permissions: { notification: ['read'] }
          },
          headers: member.headers
        })

        // The plugin and starter permissions must coexist in the same role table.
        expect(ownerUpdates.success).toBe(true)
        expect(memberUpdates.success).toBe(false)
        expect(memberReadsNotifications.success).toBe(true)
      })
    )
  )

  it.live('exposes no team endpoints', () =>
    run(
      Effect.gen(function* () {
        const auth = yield* Auth.Tag
        // Read from `instance`, not the effectful `api`: the latter is a Proxy
        // that answers every property, so it can never disprove one.
        const endpoints = Object.keys(auth.instance.api)

        expect(endpoints).toContain('createOrganization')
        expect(endpoints).not.toContain('createTeam')
        expect(endpoints).not.toContain('setActiveTeam')
      })
    )
  )
})

describe('admin account deletion', () => {
  it.live('runs supplied cleanup hooks before the admin hard delete', () => {
    const observations: Array<{ phase: string; userId: string; present: boolean }> = []
    async function observe(phase: string, userId: string) {
      const rows = await db
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, UserId.make(userId)))
      observations.push({ phase, userId, present: rows.length === 1 })
    }
    const hookedLayer = buildAuthLayer(db, {
      userDeleteHooks: {
        beforeDelete: async (deletedUser) => {
          await observe('before', deletedUser.id)
          await db
            .delete(workspaceMembers)
            .where(eq(workspaceMembers.userId, UserId.make(deletedUser.id)))
            .run()
          await db
            .delete(notifications)
            .where(eq(notifications.userId, UserId.make(deletedUser.id)))
            .run()
          await db
            .update(auditEvents)
            .set({ actorUserId: null, metadata: {} })
            .where(eq(auditEvents.actorUserId, UserId.make(deletedUser.id)))
            .run()
        },
        afterDelete: async (deletedUser) => {
          await observe('after', deletedUser.id)
        }
      }
    })
    return Effect.provide(
      Effect.gen(function* () {
        const admin = yield* signUpSession('admin-delete@starter.test')
        const target = yield* signUpSession('target-delete@starter.test')
        const auth = yield* Auth.Tag

        yield* Effect.promise(() =>
          db
            .update(user)
            .set({ role: 'admin' })
            .where(eq(user.id, UserId.make(admin.userId)))
            .run()
        )
        const workspace = yield* auth.api.createOrganization({
          body: { name: 'Shared Delete Lab', slug: 'shared-delete-lab' },
          headers: admin.headers
        })
        yield* auth.api.addMember({
          body: {
            userId: target.userId,
            organizationId: workspace.id,
            role: 'member'
          }
        })
        yield* Effect.promise(() =>
          db
            .insert(notifications)
            .values({
              id: 'notification_target_delete',
              workspaceId: WorkspaceId.make(workspace.id),
              userId: UserId.make(target.userId),
              kind: 'announcement',
              title: 'Private',
              message: 'Private',
              createdAt: '2026-09-07T00:00:00.000Z'
            })
            .run()
        )
        yield* Effect.promise(() =>
          db
            .insert(auditEvents)
            .values([
              {
                id: 'audit_target_delete',
                workspaceId: WorkspaceId.make(workspace.id),
                actorUserId: UserId.make(target.userId),
                actorType: 'user',
                eventType: 'target.private',
                targetType: 'user',
                targetId: target.userId,
                metadata: { email: 'target-delete@starter.test' },
                createdAt: '2026-09-07T00:00:00.000Z'
              }
            ])
            .run()
        )

        const result = yield* Effect.result(
          auth.api.removeUser({
            body: { userId: target.userId },
            headers: admin.headers
          })
        )
        expect(Result.isSuccess(result)).toBe(true)

        const remainingMembership = yield* Effect.promise(() =>
          db
            .select()
            .from(workspaceMembers)
            .where(eq(workspaceMembers.userId, UserId.make(target.userId)))
        )
        const remainingWorkspace = yield* Effect.promise(() =>
          db
            .select()
            .from(workspaces)
            .where(eq(workspaces.id, WorkspaceId.make(workspace.id)))
        )
        const remainingNotifications = yield* Effect.promise(() =>
          db
            .select()
            .from(notifications)
            .where(eq(notifications.userId, UserId.make(target.userId)))
        )

        expect(remainingMembership).toHaveLength(0)
        expect(remainingWorkspace).toHaveLength(1)
        expect(remainingNotifications).toHaveLength(0)
        expect(observations).toEqual([
          { phase: 'before', userId: target.userId, present: true },
          { phase: 'after', userId: target.userId, present: false }
        ])
      }),
      hookedLayer
    )
  })
})

describe('two-factor plugin', () => {
  it.live('enables TOTP, verifies it, and flips twoFactorEnabled on the user', () =>
    run(
      Effect.gen(function* () {
        const session = yield* signUpSession('totp@twofactor.test')

        // The shared ceremony runs the account panel's flow — enable, then the
        // first verified code, which flips `twoFactorEnabled` and rotates the
        // session token (the response body is the one-time reveal).
        const { response } = yield* enableTotp(session)
        expect(response.totpURI).toContain('otpauth://totp/')
        expect(response.backupCodes.length).toBeGreaterThan(0)

        const rows = yield* Effect.promise(() =>
          db
            .select()
            .from(user)
            .where(eq(user.id, UserId.make(session.userId)))
        )
        expect(rows[0]?.twoFactorEnabled).toBe(true)
      })
    )
  )
})
