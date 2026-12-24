import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import {
  NotificationFeed,
  type NotificationEmailContext
} from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import { layerWithoutDependencies as NotificationEmailEligibilityLayer } from '@b2b-saas-starter/capabilities/notifications/notification-email-eligibility'
import { NotificationEmailQueueMessage } from '@b2b-saas-starter/capabilities/notifications/notification-email-queue'
import {
  LiveNotificationPreferences,
  NotificationPreferences
} from '@b2b-saas-starter/capabilities/notifications/notification-preferences'
import { LiveAuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log.live'
import {
  WorkspaceSuspended,
  WorkspaceSuspensionService
} from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import {
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { LiveEmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery.live'
import { EmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery'
import { fixedJitter } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery.contract'
import {
  EmailDispatcher,
  type EmailDeliveryResult,
  EmailSendError,
  type EmailMessage
} from '@b2b-saas-starter/email'
import { render } from 'react-email'
import { describe, expect, layer, test } from '@effect/vitest'
import { Duration, Effect, Layer, Random } from 'effect'
import { TestClock } from 'effect/testing'

import { processNotificationEmailMessage } from './notification-email-consumer.ts'
import { readDelivery } from './queue-consumer.ts'
import { appUrlFrom, openUrlFor, preferencesUrl } from './notification-links.ts'

const context: NotificationEmailContext = {
  notification: {
    id: 'not_1',
    kind: 'api_token.created',
    title: 'API token created',
    message: 'Ops Lead minted "MCP local client".',
    createdAt: '2026-09-02T10:00:00.000Z',
    read: false
  },
  recipient: {
    userId: UserId.make('usr_owner'),
    email: 'owner@example.com',
    name: 'Owner'
  },
  workspace: { id: WorkspaceId.make('wrk_1'), slug: 'starter-lab', name: 'Starter Lab' }
}

function stubFeed(
  found: NotificationEmailContext | null
): Layer.Layer<NotificationFeed> {
  return Layer.succeed(NotificationFeed)({
    list: Effect.die('unused'),
    listPage: () => Effect.die('unused'),
    unreadCount: Effect.die('unused'),
    countVisibleToUser: () => Effect.die('unused'),
    markRead: () => Effect.die('unused'),
    notifyUser: () => Effect.die('unused'),
    prepareWorkspaceOwners: () => Effect.succeed({ writes: [], publish: Effect.void }),
    notifyWorkspaceOwners: () => Effect.die('unused'),
    create: () => Effect.die('unused'),
    loadForEmail: () => Effect.succeed(found),
    record: () => Effect.die('unused'),
    listDigestCandidates: () => Effect.die('unused')
  })
}

function stubDispatcher(
  sent: Array<EmailMessage>,
  fail = false,
  providerAccepted = false
): Layer.Layer<EmailDispatcher> {
  return Layer.succeed(EmailDispatcher)({
    send: (message) => {
      if (fail) {
        return Effect.fail(
          new EmailSendError({
            message: 'boom',
            to: message.to,
            subject: message.subject,
            failureKind: 'transient'
          })
        )
      }
      return Effect.sync(() => {
        sent.push(message)
        if (providerAccepted) {
          return {
            mode: 'cloudflare-email',
            to: message.to,
            subject: message.subject,
            providerMessageId: 'provider_notification_1'
          } satisfies EmailDeliveryResult
        }
        return {
          mode: 'log',
          to: message.to,
          subject: message.subject
        } satisfies EmailDeliveryResult
      })
    }
  })
}

const workspaceActive = Layer.succeed(WorkspaceSuspensionService)({
  list: Effect.succeed([]),
  get: () => Effect.die('unused'),
  requireAllowed: () => Effect.void,
  transition: () => Effect.die('unused')
})

/** The workspace every notification below belongs to. */
const NotificationWorkspace = Layer.effectDiscard(
  Effect.gen(function* () {
    const db = yield* Database
    yield* db.insert(workspaces).values({
      id: WorkspaceId.make('wrk_1'),
      slug: 'starter-lab',
      name: 'Starter Lab'
    })
  })
)

const NotificationStores = Layer.mergeAll(
  LiveEmailDelivery,
  LiveNotificationPreferences.pipe(Layer.provide(LiveAuditEventLog)),
  NotificationWorkspace
).pipe(Layer.provideMerge(TestDatabase))

/** The consumer's services around the suite's stores, with the edges stubbed. */
function consumerLayer(
  found: NotificationEmailContext | null,
  dispatcher: Layer.Layer<EmailDispatcher>,
  suspension: Layer.Layer<WorkspaceSuspensionService> = workspaceActive
) {
  return Layer.merge(
    NotificationEmailEligibilityLayer.pipe(
      Layer.provide(Layer.merge(stubFeed(found), suspension))
    ),
    dispatcher
  )
}

/**
 * One case's notification: its own recipient, so preferences and send records
 * written by another case never apply to it. The clock starts when the
 * notification is created because the suite's cases share one clock.
 */
const queueNotification = Effect.fn('NotificationEmailTest.queueNotification')(
  function* (name: string) {
    const db = yield* Database
    const recipient = {
      userId: UserId.make(`usr_${name}`),
      email: `${name}@live.test`,
      name: 'Owner'
    }
    yield* db
      .insert(user)
      .values({ id: recipient.userId, email: recipient.email, name: recipient.name })
    yield* TestClock.setTime(Date.parse(context.notification.createdAt))
    const queued: NotificationEmailContext = {
      ...context,
      notification: { ...context.notification, id: `not_${name}` },
      recipient
    }
    return {
      context: queued,
      message: {
        notificationId: queued.notification.id,
        recipientUserId: recipient.userId
      },
      deliveryId: `notification:${queued.notification.id}:${recipient.userId}`
    }
  }
)

function processMessage(body: unknown, attempts = 1) {
  return processNotificationEmailMessage(
    readDelivery(NotificationEmailQueueMessage, { id: 'q1', body, attempts }),
    'https://app.test'
  )
}

function run(found: NotificationEmailContext | null, body: unknown, fail = false) {
  const sent: Array<EmailMessage> = []
  return processMessage(body).pipe(
    Effect.provide(consumerLayer(found, stubDispatcher(sent, fail))),
    Effect.provideService(Random.Random, fixedJitter(0)),
    Effect.map((outcome) => ({ outcome, sent }))
  )
}

layer(NotificationStores, { timeout: LIVE_SUITE_TIMEOUT })(
  'processNotificationEmailMessage',
  (it) => {
    it.effect('renders the kind template and sends it to the recipient', () =>
      Effect.gen(function* () {
        const queued = yield* queueNotification('rendered')
        const { outcome, sent } = yield* run(queued.context, queued.message)
        expect(outcome).toBe('ack')
        expect(sent).toHaveLength(1)
        expect(sent[0]?.to).toBe('rendered@live.test')
        expect(sent[0]?.subject).toBe('[B2B SaaS Starter] API token created')
        const html = yield* Effect.promise(() => render(sent[0]!.element))
        expect(html).toContain('Ops Lead minted')
        expect(html).toContain('https://app.test/workspaces/starter-lab/api-tokens')
        expect(html).toContain(
          'https://app.test/account/notifications?kind=api_token.created'
        )
      })
    )

    it.effect(
      'acks without sending when the recipient moved the kind off instant',
      () =>
        Effect.gen(function* () {
          const preferences = yield* NotificationPreferences
          for (const channel of ['digest', 'off'] as const) {
            const queued = yield* queueNotification(`moved_to_${channel}`)
            yield* preferences.set({
              userId: queued.context.recipient.userId,
              kind: 'api_token.created',
              channel
            })
            expect(yield* run(queued.context, queued.message)).toEqual({
              outcome: 'ack',
              sent: []
            })
          }
        })
    )

    it.effect('settles a queued business email when the workspace is suspended', () =>
      Effect.gen(function* () {
        const queued = yield* queueNotification('suspended')
        const sent: Array<EmailMessage> = []
        const preferences = yield* NotificationPreferences
        yield* preferences.set({
          userId: queued.context.recipient.userId,
          kind: 'announcement',
          channel: 'instant'
        })
        const outcome = yield* processMessage(queued.message).pipe(
          Effect.provide(
            consumerLayer(
              {
                ...queued.context,
                notification: { ...queued.context.notification, kind: 'announcement' }
              },
              stubDispatcher(sent),
              Layer.succeed(WorkspaceSuspensionService)({
                list: Effect.succeed([]),
                get: () => Effect.die('unused'),
                requireAllowed: () =>
                  Effect.fail(
                    new WorkspaceSuspended({ workspaceId: WorkspaceId.make('wrk_1') })
                  ),
                transition: () => Effect.die('unused')
              })
            )
          )
        )
        const delivery = yield* EmailDelivery
        const record = yield* delivery.get(queued.deliveryId)
        expect(outcome).toBe('ack')
        expect(sent).toHaveLength(0)
        expect(record?.status).toBe('failed')
        expect(record?.reason).toBe('workspace_suspended')
      })
    )

    it.effect(
      'acks without sending when the notification is gone or already read',
      () =>
        Effect.gen(function* () {
          const queued = yield* queueNotification('gone')
          const { outcome, sent } = yield* run(null, queued.message)
          expect(outcome).toBe('ack')
          expect(sent).toHaveLength(0)
        })
    )

    it.effect('acks a malformed message as terminal', () =>
      Effect.gen(function* () {
        const { outcome, sent } = yield* run(context, { notificationId: 42 })
        expect(outcome).toBe('ack')
        expect(sent).toHaveLength(0)
      })
    )

    it.effect('surfaces a send failure so the queue retries', () =>
      Effect.gen(function* () {
        const queued = yield* queueNotification('send_failure')
        const result = yield* run(queued.context, queued.message, true)
        expect(result).toEqual({
          outcome: { retryAfterSeconds: 60 },
          sent: []
        })
      })
    )

    it.effect('retries when an active delivery lease skips the send', () =>
      Effect.gen(function* () {
        const queued = yield* queueNotification('leased')
        const sent: Array<EmailMessage> = []
        const delivery = yield* EmailDelivery
        const claim = yield* delivery.claim({
          id: queued.deliveryId,
          purpose: 'notification',
          recipient: queued.context.recipient.email,
          userId: queued.context.recipient.userId,
          workspaceId: null,
          queuedAt: queued.context.notification.createdAt
        })
        expect(claim).not.toBeNull()
        const outcome = yield* processMessage(queued.message).pipe(
          Effect.provide(consumerLayer(queued.context, stubDispatcher(sent)))
        )
        expect(outcome).toEqual({ retryAfterSeconds: 300 })
        expect(sent).toHaveLength(0)
      })
    )

    it.effect(
      'does not resend a provider-accepted notification on queue redelivery',
      () =>
        Effect.gen(function* () {
          const queued = yield* queueNotification('redelivered')
          const sent: Array<EmailMessage> = []
          yield* Effect.gen(function* () {
            expect(yield* processMessage(queued.message, 1)).toBe('ack')
            expect(yield* processMessage(queued.message, 2)).toBe('ack')
          }).pipe(
            Effect.provide(
              consumerLayer(queued.context, stubDispatcher(sent, false, true))
            )
          )
          expect(sent).toHaveLength(1)
        })
    )

    it.effect('rechecks preferences before retrying a transient failure', () =>
      Effect.gen(function* () {
        const queued = yield* queueNotification('rechecked')
        const sent: Array<EmailMessage> = []
        const preferences = yield* NotificationPreferences
        const first = yield* processMessage(queued.message, 1).pipe(
          Effect.provide(consumerLayer(queued.context, stubDispatcher([], true)))
        )
        yield* preferences.set({
          userId: queued.context.recipient.userId,
          kind: 'api_token.created',
          channel: 'off'
        })
        // The retry is due and the provider would accept it, so only the
        // changed preference can hold the email back.
        yield* TestClock.adjust('60 seconds')
        const second = yield* processMessage(queued.message, 2).pipe(
          Effect.provide(consumerLayer(queued.context, stubDispatcher(sent)))
        )
        expect(first).toEqual({ retryAfterSeconds: 60 })
        expect(second).toBe('ack')
        expect(sent).toHaveLength(0)
      }).pipe(Effect.provideService(Random.Random, fixedJitter(0)))
    )

    it.effect(
      'schedules transient notification retries until the 24-hour window expires',
      () =>
        Effect.gen(function* () {
          const queued = yield* queueNotification('expiring')
          const failing = consumerLayer(queued.context, stubDispatcher([], true))
          yield* Effect.gen(function* () {
            let outcome = yield* processMessage(queued.message)
            let attempt = 1
            while (outcome !== 'ack' && outcome !== 'retry') {
              yield* TestClock.adjust(Duration.seconds(outcome.retryAfterSeconds))
              attempt += 1
              outcome = yield* processMessage(queued.message, attempt)
            }
            expect(outcome).toBe('ack')
            expect(attempt).toBeGreaterThan(1)
            expect(attempt).toBeLessThan(300)
          }).pipe(Effect.provide(failing))
          const delivery = yield* EmailDelivery
          const record = yield* delivery.get(queued.deliveryId)
          expect(record?.reason).toBe('retry_window_expired')
        })
    )
  }
)

describe('notification links', () => {
  test('falls back to the dev server and strips a trailing slash', () => {
    expect(appUrlFrom({})).toBe('http://localhost:3071')
    expect(appUrlFrom({ BETTER_AUTH_URL: null })).toBe('http://localhost:3071')
    expect(appUrlFrom({ BETTER_AUTH_URL: 'https://app.test/' })).toBe(
      'https://app.test'
    )
  })

  test('points each kind at the surface that owns it', () => {
    expect(openUrlFor('https://app.test', context)).toBe(
      'https://app.test/workspaces/starter-lab/api-tokens'
    )
    expect(
      openUrlFor('https://app.test', {
        ...context,
        notification: { ...context.notification, kind: 'webhook.delivery_failed' }
      })
    ).toBe('https://app.test/workspaces/starter-lab/webhooks')
    expect(openUrlFor('https://app.test', { ...context, workspace: null })).toBe(
      'https://app.test/account'
    )
    expect(preferencesUrl('https://app.test', 'announcement')).toBe(
      'https://app.test/account/notifications?kind=announcement'
    )
  })
})
