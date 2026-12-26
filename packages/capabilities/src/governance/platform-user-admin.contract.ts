import { type UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Effect } from 'effect'
import { expect } from '@effect/vitest'
import { type UserAdminRejected } from '../errors.ts'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { failureTag } from '../internal/failure-tag.ts'
import { AuditEventLog } from './audit-event-log.ts'
import { type SecurityEvidenceRecord } from './security-recovery-evidence.ts'
import { type WorkspaceRole } from './workspace-identity.ts'
import {
  IMPERSONATION_SESSION_SECONDS,
  PlatformUserAdmin
} from './platform-user-admin.ts'

/**
 * The platform-user-admin contract: the behavior cases
 * `platform-user-admin.live.test.ts` runs on D1. Ban/unban round-trips through
 * `listUsers`, and a role change reports the new role from its own read-back.
 */

export type UserAdminContractIds = {
  /** A user who exists when each case starts. */
  readonly existing: UserId
  /** A user who exists as an account but holds no membership in `workspaceId`. */
  readonly outsider: UserId
  /** A user id that exists nowhere — not as an account, not as a member. */
  readonly unknown: UserId
  /** The workspace `existing` holds a membership in when each case starts. */
  readonly workspaceId: WorkspaceId
  /** A System Admin account: the impersonation actor, and the target the cases must refuse. */
  readonly admin: UserId
}

export type UserAdminContractCase = {
  readonly name: string
  readonly assert: Effect.Effect<
    void,
    CapabilityUnavailable | UserAdminRejected,
    PlatformUserAdmin | AuditEventLog
  >
}

export function platformUserAdminContractCases(
  ids: UserAdminContractIds
): ReadonlyArray<UserAdminContractCase> {
  return [
    {
      name: 'lists every account with its system role',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const users = yield* admin.listUsers
        const existing = users.find((each) => each.id === ids.existing)
        expect(existing?.systemRole).toBe('user')
        expect(users.find((user) => user.id === ids.admin)?.systemRole).toBe('admin')
        expect(users.some((each) => each.id === ids.unknown)).toBe(false)
      })
    },
    {
      name: 'bans a user who then reads back banned',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        yield* admin.banUser({ userId: ids.existing, actorUserId: null })

        const users = yield* admin.listUsers
        expect(users.find((each) => each.id === ids.existing)?.banned).toBe(true)

        yield* admin.unbanUser({ userId: ids.existing, actorUserId: null })
      })
    },
    {
      name: 'unban lifts a ban',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        yield* admin.banUser({ userId: ids.existing, actorUserId: null })
        yield* admin.unbanUser({ userId: ids.existing, actorUserId: null })

        const users = yield* admin.listUsers
        expect(users.find((each) => each.id === ids.existing)?.banned).toBe(false)
      })
    },
    {
      name: 'rejects banning an unknown user',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const outcome = yield* Effect.exit(
          admin.banUser({ userId: ids.unknown, actorUserId: null })
        )
        expect(failureTag(outcome)).toBe('UserAdminRejected')
      })
    },
    {
      name: 'changes a workspace role and reports it from the read-back',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        // The harness plants the membership this case changes.
        const changed = yield* admin.changeWorkspaceRole({
          userId: ids.existing,
          workspaceId: ids.workspaceId,
          role: 'admin',
          actorUserId: null
        })
        expect(changed.role).toBe('admin')
      })
    },
    {
      // One audit case for the ban/unban/role-change family (the
      // impersonation pair has its own case below). Same
      // delta-around-my-own-mutations shape as the developer-platform
      // contract's `api_token.revoked` case, read through `listGlobal`
      // because `/admin` has no workspace context to scope a `list` with.
      name: 'bans, unbans, and role changes record system_admin audit events',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const audit = yield* AuditEventLog
        function trailOf(eventType: string) {
          return Effect.map(
            audit.listGlobal,
            (events) =>
              events.filter(
                (event) =>
                  event.eventType === eventType && event.targetId === ids.existing
              ).length
          )
        }

        const bannedBefore = yield* trailOf('system_admin.user_banned')
        yield* admin.banUser({ userId: ids.existing, actorUserId: null })
        expect(yield* trailOf('system_admin.user_banned')).toBe(bannedBefore + 1)

        const unbannedBefore = yield* trailOf('system_admin.user_unbanned')
        yield* admin.unbanUser({ userId: ids.existing, actorUserId: null })
        expect(yield* trailOf('system_admin.user_unbanned')).toBe(unbannedBefore + 1)

        const roleBefore = yield* trailOf('system_admin.user_role_changed')
        yield* admin.changeWorkspaceRole({
          userId: ids.existing,
          workspaceId: ids.workspaceId,
          role: 'admin',
          actorUserId: null
        })
        expect(yield* trailOf('system_admin.user_role_changed')).toBe(roleBefore + 1)
      })
    },
    {
      name: 'rejects a role change for a user who is not a member',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const outcome = yield* Effect.exit(
          admin.changeWorkspaceRole({
            userId: ids.outsider,
            workspaceId: ids.workspaceId,
            role: 'admin',
            actorUserId: null
          })
        )
        expect(failureTag(outcome)).toBe('UserAdminRejected')
      })
    },
    {
      name: 'starts impersonation, audits it against the target and the admin, and stops it',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const audit = yield* AuditEventLog
        const before = new Set((yield* audit.listGlobal).map((event) => event.id))
        const started = yield* admin.startImpersonation({
          userId: ids.existing,
          actorUserId: ids.admin
        })
        expect(started.userId).toBe(ids.existing)
        expect(started.expiresInSeconds).toBe(IMPERSONATION_SESSION_SECONDS)

        yield* admin.stopImpersonation({ userId: ids.existing, actorUserId: ids.admin })

        const events = yield* audit.listGlobal
        const trail = events.filter(
          (event) =>
            !before.has(event.id) &&
            event.targetId === ids.existing &&
            event.eventType.startsWith('system_admin.impersonation_')
        )
        expect(trail.map((event) => event.eventType).toSorted()).toEqual([
          'system_admin.impersonation_started',
          'system_admin.impersonation_stopped'
        ])
        expect(trail.map((event) => event.actor)).toEqual(['Sys Admin', 'Sys Admin'])
      })
    },
    {
      name: 'refuses self impersonation and impersonation of another System Admin',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const self = yield* Effect.result(
          admin.startImpersonation({ userId: ids.admin, actorUserId: ids.admin })
        )
        expect(self).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'UserAdminRejected', reason: 'cannot_impersonate_self' }
        })
        const other = yield* Effect.result(
          admin.startImpersonation({ userId: ids.admin, actorUserId: ids.existing })
        )
        expect(other).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'UserAdminRejected', reason: 'cannot_impersonate_admin' }
        })
      })
    },
    {
      name: 'refuses impersonating an unknown user',
      assert: Effect.gen(function* () {
        const admin = yield* PlatformUserAdmin
        const outcome = yield* Effect.exit(
          admin.startImpersonation({ userId: ids.unknown, actorUserId: ids.admin })
        )
        expect(failureTag(outcome)).toBe('UserAdminRejected')
      })
    }
  ]
}

/** Failure modes: missing evidence, wrong subject/workspace, false evidence for
 * rejected targets, and later grants erasing conservative recovery restrictions. */
export function platformUserAdminRecoveryContract(
  ids: UserAdminContractIds,
  records: ReadonlyArray<SecurityEvidenceRecord>
) {
  return Effect.gen(function* () {
    const admin = yield* PlatformUserAdmin
    yield* Effect.exit(admin.banUser({ userId: ids.unknown, actorUserId: ids.admin }))
    yield* Effect.exit(
      admin.changeWorkspaceRole({
        userId: ids.outsider,
        workspaceId: ids.workspaceId,
        role: 'member',
        actorUserId: ids.admin
      })
    )
    expect(records).toHaveLength(0)
    yield* admin.banUser({ userId: ids.existing, actorUserId: ids.admin })
    yield* admin.unbanUser({ userId: ids.existing, actorUserId: ids.admin })
    for (const role of ['member', 'owner'] satisfies Array<WorkspaceRole>) {
      yield* admin.changeWorkspaceRole({
        userId: ids.existing,
        workspaceId: ids.workspaceId,
        role,
        actorUserId: ids.admin
      })
    }
    expect(
      records.map(({ kind, subjectId, workspaceId }) => ({
        kind,
        subjectId,
        workspaceId
      }))
    ).toEqual([
      { kind: 'account_banned', subjectId: ids.existing, workspaceId: null },
      {
        kind: 'workspace_access_removed',
        subjectId: ids.existing,
        workspaceId: ids.workspaceId
      },
      {
        kind: 'workspace_access_removed',
        subjectId: ids.existing,
        workspaceId: ids.workspaceId
      }
    ])
  })
}
