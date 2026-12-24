import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { EmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery'
import { LiveEmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery.live'
import { expect, layer } from '@effect/vitest'
import { Effect, Layer } from 'effect'

import {
  WorkspaceSuspended,
  WorkspaceSuspensionService
} from '../governance/workspace-suspension.ts'
import { LIVE_SUITE_TIMEOUT, TestDatabase } from '../testing/live-harness.ts'
import {
  NotificationEmailEligibility,
  layerWithoutDependencies as NotificationEmailEligibilityLayer
} from './notification-email-eligibility.ts'
import { NotificationFeed, type NotificationEmailContext } from './notification-feed.ts'
import { type NotificationKind } from './notification-kinds.ts'
import { NotificationPreferences } from './notification-preferences.ts'

/**
 * The decision table: what the feed, the channel and the suspension answer is
 * stated per case, and the delivery evidence the decision leaves is read back
 * from D1. The re-reads against real rows are in the matching live suite.
 */

const workspaceId = WorkspaceId.make('wrk_live')
const recipient = {
  userId: UserId.make('usr_owner'),
  email: 'owner@live.test',
  name: 'Owner One'
}
const digestWindow = {
  since: '2026-09-02T08:00:00.000Z',
  until: '2026-09-03T08:00:00.000Z'
}

/** Delivery evidence is keyed by Notification, so every case names its own. */
function contextFor(
  id: string,
  kind: NotificationKind = 'announcement'
): NotificationEmailContext {
  return {
    notification: {
      id,
      kind,
      title: 'Announcement',
      message: 'A message',
      createdAt: '2026-09-02T10:00:00.000Z',
      read: false
    },
    recipient,
    workspace: { id: workspaceId, slug: 'live-lab', name: 'Live Lab' }
  }
}

function eligibilityOver(options: {
  readonly context: NotificationEmailContext
  readonly channel: 'digest' | 'instant'
  readonly suspended?: () => boolean
}) {
  const { channel, context } = options
  const { kind } = context.notification
  return NotificationEmailEligibilityLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.mock(NotificationFeed, {
          loadForEmail: () => Effect.succeed(context),
          listDigestCandidates: () => Effect.succeed([context])
        }),
        Layer.mock(NotificationPreferences, {
          list: () => Effect.succeed([{ kind, channel, isDefault: false }]),
          resolve: () => Effect.succeed(channel)
        }),
        Layer.mock(WorkspaceSuspensionService, {
          requireAllowed: Effect.fn('EligibilityTest.requireAllowed')(function* () {
            if (options.suspended?.() === true) {
              return yield* new WorkspaceSuspended({ workspaceId })
            }
          })
        }),
        LiveEmailDelivery
      )
    )
  )
}

function instant(context: NotificationEmailContext) {
  return Effect.flatMap(NotificationEmailEligibility, (eligibility) =>
    eligibility.instant({
      notificationId: context.notification.id,
      recipientUserId: recipient.userId
    })
  )
}

function deliveryReason(context: NotificationEmailContext) {
  return Effect.flatMap(EmailDelivery, (delivery) =>
    delivery.get(`notification:${context.notification.id}:${recipient.userId}`)
  ).pipe(Effect.map((row) => row?.reason))
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'notification email eligibility',
  (it) => {
    it.effect('delivers an instant message on the instant channel', () => {
      const context = contextFor('not_instant')
      return Effect.gen(function* () {
        expect(yield* instant(context)).toEqual({ _tag: 'deliver', context })
      }).pipe(Effect.provide(eligibilityOver({ context, channel: 'instant' })))
    })

    it.effect(
      'skips an instant message when the preference changed before send',
      () => {
        const context = contextFor('not_channel_changed')
        return Effect.gen(function* () {
          const delivery = yield* EmailDelivery
          yield* delivery.claim({
            id: 'notification:not_channel_changed:usr_owner',
            purpose: 'notification',
            recipient: recipient.email,
            userId: recipient.userId,
            workspaceId: null,
            referenceId: context.notification.id
          })
          expect(yield* instant(context)).toEqual({
            _tag: 'skip',
            reason: 'channel_digest'
          })
          expect(yield* deliveryReason(context)).toBe('no_longer_relevant')
        }).pipe(Effect.provide(eligibilityOver({ context, channel: 'digest' })))
      }
    )

    it.effect(
      'settles suspended instant work with durable suppression evidence',
      () => {
        const context = contextFor('not_suspended')
        return Effect.gen(function* () {
          expect(yield* instant(context)).toEqual({
            _tag: 'skip',
            reason: 'workspace_suspended'
          })
          expect(yield* deliveryReason(context)).toBe('workspace_suspended')
        }).pipe(
          Effect.provide(
            eligibilityOver({ context, channel: 'instant', suspended: () => true })
          )
        )
      }
    )

    it.effect('keeps a digest item suppressed after the workspace is restored', () => {
      const context = contextFor('not_digest_suspended')
      let suspended = true
      return Effect.gen(function* () {
        const eligibility = yield* NotificationEmailEligibility
        const suppressed = { candidateCount: 0, candidates: [], suspendedCount: 1 }
        expect(yield* eligibility.digest(digestWindow)).toEqual(suppressed)
        suspended = false
        expect(yield* eligibility.digest(digestWindow)).toEqual(suppressed)
      }).pipe(
        Effect.provide(
          eligibilityOver({ context, channel: 'digest', suspended: () => suspended })
        )
      )
    })

    it.effect(
      'delivers account security notices while the workspace is suspended',
      () => {
        const context = contextFor('not_security', 'api_token.created')
        return Effect.gen(function* () {
          expect(yield* instant(context)).toEqual({ _tag: 'deliver', context })
        }).pipe(
          Effect.provide(
            eligibilityOver({ context, channel: 'instant', suspended: () => true })
          )
        )
      }
    )
  }
)
