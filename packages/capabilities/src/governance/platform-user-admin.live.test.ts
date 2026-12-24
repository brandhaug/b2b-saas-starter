import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Database } from '@b2b-saas-starter/db/service'
import { workspaceMembers } from '@b2b-saas-starter/db/schema/workspaces'
import { eq } from 'drizzle-orm'
import { Effect, Layer } from 'effect'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { makeLiveCapabilitiesLayer } from '../layers.ts'
import { NotificationFeed } from '../notifications/notification-feed.ts'
import { AuditEventLog } from './audit-event-log.ts'
import { LivePlatformUserAdmin } from './platform-user-admin.live.ts'
import { describe, expect, layer } from '@effect/vitest'

import {
  fakeUserAdminBinding,
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import {
  platformUserAdminContractCases,
  platformUserAdminRecoveryContract
} from './platform-user-admin.contract.ts'
import { PlatformUserAdmin } from './platform-user-admin.ts'
import {
  type SecurityEvidenceRecord,
  type SecurityEvidenceGap
} from './security-recovery-evidence.ts'

// Role-change cases promote and demote their target. Keep another owner so
// these changes remain legal regardless of the previous case's target role.
const UserAdminDatabase = Layer.effectDiscard(
  Effect.gen(function* () {
    const db = yield* Database
    yield* db.insert(workspaceMembers).values({
      id: 'mem_uac_stable_owner',
      workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
      userId: UserId.make('usr_sysadmin'),
      role: 'owner'
    })
  })
).pipe(Layer.provideMerge(TestDatabase))

layer(UserAdminDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live platform user admin',
  (it) => {
    it.effect(
      'records completed admin changes through the configured live evidence sink',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          const records: Array<SecurityEvidenceRecord> = []
          yield* inWorkspace(
            'live-lab',
            platformUserAdminRecoveryContract(
              {
                existing: UserId.make('usr_owner'),
                outsider: UserId.make('usr_outsider'),
                unknown: UserId.make('usr_nobody'),
                workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
                admin: UserId.make('usr_sysadmin')
              },
              records,
              expect
            ),
            { userId: UserId.make('usr_owner') },
            {
              userAdminBinding: fakeUserAdminBinding(db),
              securityEvidence: {
                append: (record) => {
                  records.push(record)
                  return Promise.resolve()
                },
                reportGap: () => Promise.resolve()
              }
            }
          )
        })
    )

    it.effect('tells the impersonated user, and nobody else, in their feed', () =>
      Effect.gen(function* () {
        const db = yield* Database
        yield* inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const admin = yield* PlatformUserAdmin
            yield* admin.startImpersonation({
              userId: UserId.make('usr_owner'),
              actorUserId: UserId.make('usr_sysadmin')
            })
          }),
          undefined,
          { userAdminBinding: fakeUserAdminBinding(db) }
        )
        function noticesFor(userId: UserId) {
          return inWorkspace(
            'user-admin-contract',
            Effect.flatMap(NotificationFeed, (feed) => feed.list),
            { userId }
          ).pipe(
            Effect.map((notices) =>
              notices.filter(
                (notice) => notice.title === 'A System Admin accessed your account'
              )
            )
          )
        }
        const [notice, ...others] = yield* noticesFor(UserId.make('usr_owner'))
        expect(others).toEqual([])
        expect(notice?.message).toContain('Sys Admin')
        expect(notice?.read).toBe(false)
        expect(yield* noticesFor(UserId.make('usr_sysadmin'))).toEqual([])
      })
    )

    // Failure modes: plugin refusal must not emit; a completed write must emit
    // before readback can fail; sink failure must report a gap without undoing it.
    it.effect('persists evidence before attempting a failing audit write', () =>
      Effect.gen(function* () {
        const db = yield* Database
        const order: Array<string> = []
        const adminLayer = LivePlatformUserAdmin(fakeUserAdminBinding(db), {
          append: (record) => {
            order.push(record.kind)
            return Promise.resolve()
          },
          reportGap: () => Promise.resolve()
        }).pipe(
          Layer.provide(
            Layer.mock(AuditEventLog, {
              record: () =>
                Effect.gen(function* () {
                  order.push('audit')
                  return yield* new CapabilityUnavailable({
                    capability: 'audit-event-log',
                    reason: 'test_audit_failure'
                  })
                })
            })
          ),
          Layer.provide(makeLiveCapabilitiesLayer({}))
        )
        yield* Effect.gen(function* () {
          const admin = yield* PlatformUserAdmin
          yield* admin.banUser({ userId: UserId.make('usr_owner'), actorUserId: null })
          yield* admin.changeWorkspaceRole({
            userId: UserId.make('usr_owner'),
            workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
            role: 'member',
            actorUserId: null
          })
          expect(order).toEqual([
            'account_banned',
            'audit',
            'workspace_access_removed',
            'audit'
          ])
        }).pipe(Effect.provide(adminLayer))
      })
    )

    it.effect(
      'does not emit evidence when a binding refuses a ban or role change',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          const records: Array<SecurityEvidenceRecord> = []
          function refuse() {
            return Promise.reject(new Error('binding refused'))
          }
          yield* inWorkspace(
            'live-lab',
            Effect.gen(function* () {
              const admin = yield* PlatformUserAdmin
              expect(
                (yield* Effect.exit(
                  admin.banUser({ userId: UserId.make('usr_owner'), actorUserId: null })
                ))._tag
              ).toBe('Failure')
              expect(
                (yield* Effect.exit(
                  admin.changeWorkspaceRole({
                    userId: UserId.make('usr_owner'),
                    workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
                    role: 'member',
                    actorUserId: null
                  })
                ))._tag
              ).toBe('Failure')
              expect(records).toEqual([])
            }),
            { userId: UserId.make('usr_owner') },
            {
              userAdminBinding: {
                ...fakeUserAdminBinding(db),
                banUser: refuse,
                setMemberRole: refuse
              },
              securityEvidence: {
                append: (record) => {
                  records.push(record)
                  return Promise.resolve()
                },
                reportGap: () => Promise.resolve()
              }
            }
          )
        })
    )

    it.effect(
      'keeps role evidence when the successful binding loses its readback row',
      () =>
        Effect.gen(function* () {
          const effectContext = yield* Effect.context<never>()

          const db = yield* Database
          yield* db.insert(workspaceMembers).values({
            id: 'mem_readback',
            workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
            userId: UserId.make('usr_outsider'),
            role: 'owner'
          })
          const records: Array<SecurityEvidenceRecord> = []
          yield* inWorkspace(
            'live-lab',
            Effect.gen(function* () {
              const admin = yield* PlatformUserAdmin
              const error = yield* Effect.flip(
                admin.changeWorkspaceRole({
                  userId: UserId.make('usr_outsider'),
                  workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
                  role: 'member',
                  actorUserId: null
                })
              )
              expect(error._tag).toBe('UserAdminRejected')
              expect(records).toMatchObject([
                {
                  kind: 'workspace_access_removed',
                  subjectId: 'usr_outsider',
                  workspaceId: 'wrk_user_admin_contract'
                }
              ])
            }),
            { userId: UserId.make('usr_owner') },
            {
              userAdminBinding: {
                ...fakeUserAdminBinding(db),
                // Bridges the Promise-returning admin plugin binding to the
                // isolated D1 adapter.
                setMemberRole: () =>
                  Effect.runPromiseWith(effectContext)(
                    Effect.asVoid(
                      db
                        .delete(workspaceMembers)
                        .where(eq(workspaceMembers.id, 'mem_readback'))
                    )
                  )
              },
              securityEvidence: {
                append: (record) => {
                  records.push(record)
                  return Promise.resolve()
                },
                reportGap: () => Promise.resolve()
              }
            }
          )
        })
    )

    it.effect(
      'reports evidence gaps without undoing completed bans or role changes',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          const gaps: Array<SecurityEvidenceGap> = []
          yield* inWorkspace(
            'live-lab',
            Effect.gen(function* () {
              const admin = yield* PlatformUserAdmin
              yield* admin.banUser({
                userId: UserId.make('usr_owner'),
                actorUserId: null
              })
              const member = yield* admin.changeWorkspaceRole({
                userId: UserId.make('usr_owner'),
                workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
                role: 'member',
                actorUserId: null
              })
              expect(member.role).toBe('member')
              expect(
                (yield* admin.listUsers).find((user) => user.id === 'usr_owner')?.banned
              ).toBe(true)
              expect(gaps.map((gap) => gap.kind)).toEqual([
                'account_banned',
                'workspace_access_removed'
              ])
              yield* admin.unbanUser({
                userId: UserId.make('usr_owner'),
                actorUserId: null
              })
            }),
            { userId: UserId.make('usr_owner') },
            {
              userAdminBinding: fakeUserAdminBinding(db),
              securityEvidence: {
                append: () => Promise.reject(new Error('evidence offline')),
                reportGap: (gap) => {
                  gaps.push(gap)
                  return Promise.resolve()
                }
              }
            }
          )
        })
    )
    describe('live platform user admin contract', () => {
      for (const contractCase of platformUserAdminContractCases(
        {
          existing: UserId.make('usr_owner'),
          outsider: UserId.make('usr_outsider'),
          unknown: UserId.make('usr_nobody'),
          workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
          admin: UserId.make('usr_sysadmin')
        },
        expect
      )) {
        it.effect(contractCase.name, () =>
          Effect.gen(function* () {
            const db = yield* Database
            const binding = fakeUserAdminBinding(db)
            yield* inWorkspace(
              'live-lab',
              contractCase.assert,
              { userId: UserId.make('usr_owner') },
              { userAdminBinding: binding }
            )
          })
        )
      }
    })
  }
)
