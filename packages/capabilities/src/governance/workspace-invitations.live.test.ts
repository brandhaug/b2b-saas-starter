import { UserId } from '@b2b-saas-starter/db/ids'
import { Database } from '@b2b-saas-starter/db/service'
import { Effect, Result } from 'effect'
import { describe, expect, layer } from '@effect/vitest'

import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  fakeInvitationBinding,
  fakeMemberBinding,
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { WorkspaceInvitations } from './workspace-invitations.ts'
import { workspaceInvitationsContractCases } from './workspace-invitations.contract.ts'

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live workspace invitations',
  (it) => {
    describe('live workspace invitations contract', () => {
      const cases = workspaceInvitationsContractCases({
        emailFor: (slot) => `${slot}@live-invite.test`,
        accepter: {
          userId: UserId.make('usr_accepter'),
          email: 'accepter@live-invite.test'
        },
        expired: {
          invitationId: 'inv_live_expired',
          email: 'expired@live-invite.test'
        },
        orderedNewestFirst: ['inv_live_order_2', 'inv_live_order_1', 'inv_live_order_0']
      })
      for (const contractCase of cases) {
        it.effect(contractCase.name, () =>
          Effect.gen(function* () {
            const db = yield* Database
            // The cases clean up after themselves via `removeMember`, so the
            // member binding is needed alongside the invitation one.
            const { binding: invitationBinding } = fakeInvitationBinding(db)
            const { binding: memberBinding } = fakeMemberBinding(db)
            yield* inWorkspace(
              'live-lab',
              contractCase.assert,
              { userId: UserId.make('usr_owner') },
              {
                invitationBinding,
                memberBinding
              }
            )
          })
        )
      }
    })

    describe('live workspace invitation mutations', () => {
      it.effect(
        'uniquely admits a pending invitation after concurrent preflights',
        () =>
          Effect.gen(function* () {
            const db = yield* Database
            const { binding } = fakeInvitationBinding(db)
            const ready = Promise.withResolvers<undefined>()
            let arrived = 0
            const invitationBinding: typeof binding = {
              ...binding,
              create: (input) => {
                if (++arrived === 2) {
                  ready.resolve(undefined)
                }
                return ready.promise.then(() => binding.create(input))
              }
            }
            yield* inWorkspace(
              'live-lab',
              Effect.gen(function* () {
                const invitations = yield* WorkspaceInvitations
                const results = yield* Effect.forEach(
                  [' Race@live-invite.test ', 'race@live-invite.test'],
                  (email) =>
                    invitations.create({ email, role: 'member' }).pipe(Effect.result),
                  { concurrency: 2 }
                )
                expect(results.filter(Result.isFailure)).toMatchObject([
                  {
                    failure: {
                      _tag: 'MembershipChangeRejected',
                      reason: 'already_invited'
                    }
                  }
                ])
                expect(
                  (yield* invitations.list).filter(
                    (row) => row.email === 'race@live-invite.test'
                  )
                ).toHaveLength(1)
              }),
              { userId: UserId.make('usr_owner') },
              { invitationBinding }
            )
          })
      )
      it.effect(
        'creates through the binding and reads back the pending invitation',
        () =>
          Effect.gen(function* () {
            const db = yield* Database
            const { binding, calls } = fakeInvitationBinding(db)
            const created = yield* inWorkspace(
              'live-lab',
              Effect.gen(function* () {
                const invitations = yield* WorkspaceInvitations
                return yield* invitations.create({
                  email: 'audited@live-invite.test',
                  role: 'admin'
                })
              }),
              { userId: UserId.make('usr_owner') },
              { invitationBinding: binding }
            )

            // Called with the workspace resolved from context, never a slug.
            expect(calls).toEqual([
              {
                workspaceId: 'wrk_live',
                email: 'audited@live-invite.test',
                role: 'admin'
              }
            ])
            expect(created.role).toBe('admin')
            expect(created.status).toBe('pending')
          })
      )

      it.effect('fails as unavailable when no binding is configured', () =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            inWorkspace(
              'live-lab',
              Effect.gen(function* () {
                const invitations = yield* WorkspaceInvitations
                return yield* invitations.create({
                  email: 'unbound@live-invite.test',
                  role: 'member'
                })
              }),
              { userId: UserId.make('usr_owner') }
            )
          )
          expect(error).toBeInstanceOf(CapabilityUnavailable)
          expect(error instanceof CapabilityUnavailable && error.reason).toBe(
            'no_invitation_binding'
          )
        })
      )
    })
  }
)
