import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { expect, layer } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { LiveEmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery.live'
import { LIVE_SUITE_TIMEOUT, TestDatabase } from '../testing/live-harness.ts'
import { testWorkspaceContext } from '../workspace-context.ts'
import {
  latestInvitationEmailHistory,
  listInvitationEmailHistory
} from './invitation-email-history.ts'
import { EmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery'

const workspace = {
  id: WorkspaceId.make('wrk_live'),
  slug: 'live-lab',
  name: 'Live Lab',
  planId: 'free'
}

const deliveryLayer = LiveEmailDelivery
const ownLayer = Layer.merge(deliveryLayer, testWorkspaceContext(workspace))
const otherLayer = Layer.merge(
  deliveryLayer,
  testWorkspaceContext({
    ...workspace,
    id: WorkspaceId.make('wrk_other'),
    slug: 'other-lab'
  })
)

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'invitation email history',
  (it) => {
    it.effect('scopes invitation history to the current workspace', () =>
      Effect.gen(function* () {
        const delivery = yield* EmailDelivery
        const claim = yield* delivery.claim({
          id: 'invitation-history',
          purpose: 'invitation',
          recipient: 'invitee@example.test',
          userId: null,
          workspaceId: WorkspaceId.make(workspace.id),
          referenceId: 'invite-1'
        })
        if (!claim) {
          expect.fail('expected invitation claim')
        }
        yield* delivery.recordOutcome('invitation-history', claim.token, {
          status: 'logged'
        })
        expect((yield* listInvitationEmailHistory()).map((row) => row.id)).toEqual([
          'invitation-history'
        ])
        expect((yield* latestInvitationEmailHistory('invite-1'))?.id).toBe(
          'invitation-history'
        )
      }).pipe(Effect.provide(ownLayer))
    )

    it.effect('does not expose another workspace history', () =>
      Effect.gen(function* () {
        expect(yield* listInvitationEmailHistory()).toEqual([])
        expect(yield* latestInvitationEmailHistory('invite-1')).toBeNull()
      }).pipe(Effect.provide(otherLayer))
    )
  }
)
