import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { expect, layer } from '@effect/vitest'
import { Effect, Layer } from 'effect'

import { WorkspaceInvitations } from '../governance/workspace-invitations.ts'
import { LiveWorkspaceInvitations } from '../governance/workspace-invitations.live.ts'
import { WorkspaceMembership } from '../governance/workspace-membership.ts'
import { LiveWorkspaceMembership } from '../governance/workspace-membership.live.ts'
import { makeLiveCapabilitiesLayer } from '../layers.ts'
import {
  fakeInvitationBinding,
  fakeMemberBinding,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { testWorkspaceContext } from '../workspace-context.ts'
import { WebhookPublisher, type PublishWebhookEventInput } from './webhook-publisher.ts'

const owner = UserId.make('usr_owner')
const accepter = UserId.make('usr_accepter')
const accepterEmail = 'accepter@live-invite.test'

let cases = 0

/** A workspace of its own per case: the owner plus one plain member. */
const setup = Effect.fn('MembershipWebhooksTest.setup')(function* (
  options: { readonly failPublish?: boolean } = {}
) {
  const db = yield* Database
  cases += 1
  const workspace = {
    id: WorkspaceId.make(`wrk_membership_webhooks_${cases}`),
    slug: `membership-webhooks-${cases}`,
    name: 'Membership webhooks',
    planId: 'team'
  }
  const member = UserId.make(`usr_membership_webhooks_${cases}`)
  yield* db.insert(workspaces).values(workspace)
  yield* db
    .insert(user)
    .values({ id: member, name: 'Member', email: `${member}@webhook.test` })
  yield* db.insert(workspaceMembers).values([
    {
      id: `mem_owner_${cases}`,
      workspaceId: workspace.id,
      userId: owner,
      role: 'owner'
    },
    { id: `mem_${cases}`, workspaceId: workspace.id, userId: member, role: 'member' }
  ])

  const published: Array<{
    readonly workspaceId: WorkspaceId
    readonly input: PublishWebhookEventInput
  }> = []
  const publish = Effect.fn('MembershipWebhooksTest.publish')(function* (
    workspaceId: WorkspaceId,
    input: PublishWebhookEventInput
  ) {
    published.push({ workspaceId, input })
    if (options.failPublish) {
      return yield* new CapabilityUnavailable({
        capability: 'webhook-publisher',
        reason: 'test_queue_down'
      })
    }
  })
  const publisher = Layer.succeed(WebhookPublisher)({
    publish: (input) => publish(workspace.id, input),
    publishForWorkspace: publish,
    enqueue: () => Effect.void
  })
  const services = Layer.mergeAll(
    LiveWorkspaceMembership(fakeMemberBinding(db).binding),
    LiveWorkspaceInvitations(fakeInvitationBinding(db).binding)
  ).pipe(
    Layer.provide(publisher),
    Layer.provide(makeLiveCapabilitiesLayer({})),
    Layer.merge(
      testWorkspaceContext(workspace, {
        userId: owner,
        role: 'owner',
        systemRole: 'user',
        banned: false
      })
    )
  )
  return { member, published, services, workspace }
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'membership webhook events',
  (it) => {
    it.effect('publishes scoped membership changes and no events for refusals', () =>
      Effect.gen(function* () {
        const { member, published, services, workspace } = yield* setup()
        yield* Effect.gen(function* () {
          const membership = yield* WorkspaceMembership
          yield* membership.changeRole({ userId: member, role: 'admin' })
          yield* membership.removeMember({ userId: member })
          const refused = yield* membership
            .removeMember({ userId: UserId.make('usr_missing') })
            .pipe(Effect.flip)
          expect(refused).toMatchObject({
            _tag: 'MembershipChangeRejected',
            reason: 'not_a_member'
          })
        }).pipe(Effect.provide(services))
        expect(published).toEqual([
          {
            workspaceId: workspace.id,
            input: {
              eventType: 'workspace_member.role_changed',
              payload: { userId: member, role: 'admin' }
            }
          },
          {
            workspaceId: workspace.id,
            input: {
              eventType: 'workspace_member.removed',
              payload: { userId: member }
            }
          }
        ])
      })
    )

    it.effect('does not publish a role change that changes nothing', () =>
      Effect.gen(function* () {
        const { member, published, services } = yield* setup()
        yield* Effect.gen(function* () {
          const membership = yield* WorkspaceMembership
          yield* membership.changeRole({ userId: member, role: 'member' })
        }).pipe(Effect.provide(services))
        expect(published).toEqual([])
      })
    )

    it.effect('refuses an admin re-stating the owner role, without publishing', () =>
      Effect.gen(function* () {
        const { member, published, services, workspace } = yield* setup()
        yield* Effect.gen(function* () {
          const membership = yield* WorkspaceMembership
          yield* membership.changeRole({ userId: member, role: 'admin' })
          const refused = yield* membership
            .changeRole({ userId: owner, role: 'owner' })
            .pipe(
              Effect.provide(
                testWorkspaceContext(workspace, {
                  userId: member,
                  role: 'admin',
                  systemRole: 'user',
                  banned: false
                })
              ),
              Effect.flip
            )
          expect(refused).toMatchObject({ reason: 'owner_requires_owner' })
        }).pipe(Effect.provide(services))
        expect(published).toHaveLength(1)
      })
    )

    it.effect('publishes both acceptance events once, and only for the invitee', () =>
      Effect.gen(function* () {
        const { published, services, workspace } = yield* setup()
        yield* Effect.gen(function* () {
          const invitations = yield* WorkspaceInvitations
          const invitation = yield* invitations.create({
            email: accepterEmail,
            role: 'member'
          })
          function accept(email: string) {
            return invitations.accept({
              invitationId: invitation.id,
              userId: accepter,
              email
            })
          }

          expect(
            yield* accept('attacker@webhook.test').pipe(Effect.flip)
          ).toMatchObject({ _tag: 'MembershipChangeRejected' })
          expect(published).toEqual([])

          yield* accept(accepterEmail)
          expect(published).toEqual([
            {
              workspaceId: workspace.id,
              input: {
                eventType: 'workspace_invitation.accepted',
                payload: {
                  invitationId: invitation.id,
                  userId: accepter,
                  role: 'member'
                }
              }
            },
            {
              workspaceId: workspace.id,
              input: {
                eventType: 'workspace_member.added',
                payload: { userId: accepter, role: 'member' }
              }
            }
          ])

          expect(yield* accept(accepterEmail).pipe(Effect.flip)).toMatchObject({
            _tag: 'MembershipChangeRejected'
          })
          expect(published).toHaveLength(2)
        }).pipe(Effect.provide(services))
      })
    )

    it.effect('keeps the role change when publishing its event fails', () =>
      Effect.gen(function* () {
        const { member, published, services } = yield* setup({ failPublish: true })
        yield* Effect.gen(function* () {
          const membership = yield* WorkspaceMembership
          yield* membership.changeRole({ userId: member, role: 'admin' })
          const members = yield* membership.listMembers
          expect(members.find(({ id }) => id === member)?.role).toBe('admin')
        }).pipe(Effect.provide(services))
        expect(published).toHaveLength(1)
      })
    )
  }
)
