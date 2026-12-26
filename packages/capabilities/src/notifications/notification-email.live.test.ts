import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { notifications } from '@b2b-saas-starter/db/schema/notifications'
import { Database, type RawD1 } from '@b2b-saas-starter/db/service'
import { Effect, Layer } from 'effect'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { describe, expect, layer } from '@effect/vitest'
import { and, eq, sql } from 'drizzle-orm'

import { LiveAuditEventLog } from '../governance/audit-event-log.live.ts'
import { LIVE_SUITE_TIMEOUT, TestDatabase } from '../testing/live-harness.ts'
import { liveWorkspaceContext, WorkspaceCaller } from '../workspace-context.ts'
import { type NotificationEmailQueueMessage } from './notification-email-queue.ts'
import { LiveNotificationFeed } from './notification-feed.live.ts'
import { NotificationFeed } from './notification-feed.ts'
import {
  LiveNotificationPreferences,
  NotificationPreferences
} from './notification-preferences.ts'

/**
 * The feed plus the preference store it resolves against, over the provisioned
 * D1, with a capturing queue so the instant fan-out is observable. Built per
 * call so each case gets its own capture list.
 */
function feedLayer(enqueued: Array<NotificationEmailQueueMessage>) {
  const preferences = LiveNotificationPreferences.pipe(Layer.provide(LiveAuditEventLog))
  return Layer.merge(
    preferences,
    LiveNotificationFeed({
      emailQueue: {
        sendBatch: (messages) => {
          for (const message of messages) {
            enqueued.push(message.body)
          }
          return Promise.resolve()
        }
      }
    }).pipe(Layer.provide(preferences))
  )
}

function withFeed<A, E>(
  enqueued: Array<NotificationEmailQueueMessage>,
  effect: Effect.Effect<A, E, NotificationFeed | NotificationPreferences | Database>
): Effect.Effect<A, E, Database | RawD1> {
  return Effect.provide(effect, feedLayer(enqueued))
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('live notification feed', (it) => {
  describe('preferences over live D1', () => {
    it.effect(
      'defaults, stores an explicit choice, upserts it, and audits the change',
      () =>
        withFeed(
          [],
          Effect.gen(function* () {
            const preferences = yield* NotificationPreferences
            expect(
              yield* preferences.resolve(UserId.make('usr_owner'), 'api_token.created')
            ).toBe('instant')
            expect(
              yield* preferences.resolve(UserId.make('usr_owner'), 'announcement')
            ).toBe('digest')

            yield* preferences.set({
              userId: UserId.make('usr_owner'),
              kind: 'announcement',
              channel: 'off'
            })
            expect(
              yield* preferences.resolve(UserId.make('usr_owner'), 'announcement')
            ).toBe('off')
            yield* preferences.set({
              userId: UserId.make('usr_owner'),
              kind: 'announcement',
              channel: 'instant'
            })
            expect(
              yield* preferences.resolve(UserId.make('usr_owner'), 'announcement')
            ).toBe('instant')
            const db = yield* Database
            const events = yield* db
              .select()
              .from(auditEvents)
              .where(
                and(
                  eq(auditEvents.eventType, 'notification_preference.changed'),
                  eq(auditEvents.targetId, 'usr_owner')
                )
              )
            expect(events).toHaveLength(2)
            for (const channel of ['off', 'instant']) {
              expect(events.map((event) => event.metadata)).toContainEqual(
                expect.objectContaining({ kind: 'announcement', channel })
              )
            }
            const listed = yield* preferences.list(UserId.make('usr_owner'))
            expect(listed.filter((entry) => !entry.isDefault)).toEqual([
              { kind: 'announcement', channel: 'instant', isDefault: false }
            ])
          })
        )
    )
  })

  describe('batched preference read over live D1', () => {
    it.effect('resolves past the D1 bound-parameter limit, defaults included', () =>
      withFeed(
        [],
        Effect.gen(function* () {
          const preferences = yield* NotificationPreferences
          yield* preferences.set({
            userId: UserId.make('usr_owner'),
            kind: 'billing.plan_changed',
            channel: 'off'
          })
          const strangers = Array.from({ length: 150 }, (_, index) =>
            UserId.make(`usr_none_${index}`)
          )
          const channels = yield* preferences.resolveForUsers(
            [...strangers, UserId.make('usr_owner')],
            'billing.plan_changed'
          )
          expect(channels.size).toBe(151)
          expect(channels.get('usr_owner')).toBe('off')
          expect(channels.get('usr_none_0')).toBe('digest')
          expect(channels.get('usr_none_149')).toBe('digest')
        })
      )
    )
  })

  describe('create and instant fan-out', () => {
    it.effect(
      'batches large recipient sets before publishing owner and account notices',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          const workspaceId = WorkspaceId.make('wrk_many_0')
          const userId = UserId.make('usr_many_0')
          for (let i = 0; i < 12; i++) {
            const id = WorkspaceId.make(`wrk_many_${i}`)
            const member = UserId.make(`usr_many_${i}`)
            yield* db.insert(workspaces).values({ id, slug: `many-${i}`, name: 'Many' })
            yield* db
              .insert(user)
              .values({ id: member, email: `${member}@live.test`, name: 'Many' })
            yield* db.insert(workspaceMembers).values({
              id: `owner_${i}`,
              workspaceId,
              userId: member,
              role: 'owner'
            })
            if (i > 0) {
              yield* db.insert(workspaceMembers).values({
                id: `member_${i}`,
                workspaceId: id,
                userId,
                role: 'owner'
              })
            }
          }
          const sent: Array<NotificationEmailQueueMessage> = []
          const feed = yield* withFeed(sent, NotificationFeed)
          const input = {
            title: 'bulk',
            message: 'bulk',
            kind: 'api_token.created'
          } satisfies Omit<Parameters<typeof feed.notifyUser>[0], 'userId'>
          yield* feed.notifyUser({ ...input, userId })
          expect(sent).toHaveLength(1)
          const candidates = yield* feed.listDigestCandidates({
            since: '1969-12-31T00:00:00.000Z',
            until: '1970-01-02T00:00:00.000Z'
          })
          expect(
            candidates.filter((row) => row.recipient.userId === userId)
          ).toMatchObject([
            { notification: { id: sent[0]?.notificationId }, workspace: null }
          ])
          yield* feed.notifyWorkspaceOwners({ ...input, workspaceId })
          expect(sent).toHaveLength(13)
          const rows = yield* db
            .select()
            .from(notifications)
            .where(eq(notifications.title, 'bulk'))
          expect(rows).toHaveLength(24)
        })
    )

    it.effect('keeps committed notices when post-insert recipient reads fail', () =>
      Effect.gen(function* () {
        const db = yield* Database
        const sent: Array<NotificationEmailQueueMessage> = []
        const feed = yield* withFeed(sent, NotificationFeed)
        const input = {
          workspaceId: WorkspaceId.make('wrk_live'),
          userId: UserId.make('usr_owner'),
          kind: 'announcement',
          title: 'recipient outage',
          message: 'message'
        } satisfies Parameters<typeof feed.create>[0]
        yield* db.run(sql`ALTER TABLE user RENAME TO unavailable_users`)
        yield* Effect.gen(function* () {
          yield* feed.create(input)
          yield* feed.notifyUser(input)
        }).pipe(
          Effect.ensuring(
            db.run(sql`ALTER TABLE unavailable_users RENAME TO user`).pipe(Effect.orDie)
          )
        )
        expect(sent).toEqual([])
        expect(
          (yield* db
            .select()
            .from(notifications)
            .where(eq(notifications.title, input.title))).length
        ).toBeGreaterThan(1)
        yield* db.delete(notifications).where(eq(notifications.title, input.title))
      })
    )

    it.effect('persists a broadcast and enqueues one message per instant member', () =>
      Effect.gen(function* () {
        const enqueued: Array<NotificationEmailQueueMessage> = []
        const created = yield* withFeed(
          enqueued,
          Effect.gen(function* () {
            const feed = yield* NotificationFeed
            // `api_token.created` defaults to instant for every member.
            return yield* feed.create({
              workspaceId: WorkspaceId.make('wrk_live'),
              userId: null,
              kind: 'api_token.created',
              title: 'API token created',
              message: 'Live test token minted.'
            })
          })
        )
        expect(created.kind).toBe('api_token.created')
        expect(created.read).toBe(false)
        // `wrk_live` has one member in the fixture: usr_owner. The message
        // carries the `NotificationFeed.create` span's trace context.
        expect(enqueued).toEqual([
          {
            notificationId: created.id,
            recipientUserId: UserId.make('usr_owner'),
            traceparent: expect.stringMatching(/^00-[\da-f]{32}-[\da-f]{16}-0[01]$/u)
          }
        ])

        // The row is visible through the workspace-scoped read.
        const listed = yield* Effect.provide(
          Effect.flatMap(NotificationFeed, (feed) => feed.list),
          Layer.merge(
            feedLayer([]),
            liveWorkspaceContext(
              'live-lab',
              WorkspaceCaller.user(UserId.make('usr_owner'))
            )
          )
        )
        expect(listed.map((row) => row.id)).toContain(created.id)
      })
    )

    it.effect(
      'enqueues nothing for a digest-default kind, and the digest read finds the pair',
      () =>
        Effect.gen(function* () {
          const enqueued: Array<NotificationEmailQueueMessage> = []
          const created = yield* withFeed(
            enqueued,
            Effect.flatMap(NotificationFeed, (feed) =>
              feed.create({
                workspaceId: WorkspaceId.make('wrk_live'),
                kind: 'webhook.delivery_failed',
                title: 'Webhook delivery failed',
                message: 'gave up'
              })
            )
          )
          expect(enqueued).toEqual([])

          const candidates = yield* withFeed(
            [],
            Effect.flatMap(NotificationFeed, (feed) =>
              feed.listDigestCandidates({
                since: created.createdAt,
                until: '2999-01-01T00:00:00.000Z'
              })
            )
          )
          const pair = candidates.find(
            (candidate) => candidate.notification.id === created.id
          )
          expect(pair).toMatchObject({
            recipient: { userId: UserId.make('usr_owner'), email: 'owner@live.test' },
            workspace: {
              id: WorkspaceId.make('wrk_live'),
              slug: 'live-lab',
              name: 'Live Lab'
            }
          })
        })
    )

    it.effect('loads the email context for the recipient, and null once read', () =>
      Effect.gen(function* () {
        const enqueued: Array<NotificationEmailQueueMessage> = []
        const created = yield* withFeed(
          enqueued,
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.create({
              workspaceId: WorkspaceId.make('wrk_live'),
              userId: UserId.make('usr_owner'),
              kind: 'workspace_member.role_changed',
              title: 'Your role changed',
              message: 'You are now an admin.'
            })
          )
        )
        expect(enqueued).toHaveLength(1)

        const loaded = yield* withFeed(
          [],
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.loadForEmail(created.id, UserId.make('usr_owner'))
          )
        )
        expect(loaded).toMatchObject({
          notification: { id: created.id, kind: 'workspace_member.role_changed' },
          recipient: { userId: UserId.make('usr_owner'), email: 'owner@live.test' },
          workspace: { id: WorkspaceId.make('wrk_live'), slug: 'live-lab' }
        })

        // Another user is not a recipient of a targeted row.
        const other = yield* withFeed(
          [],
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.loadForEmail(created.id, UserId.make('usr_outsider'))
          )
        )
        expect(other).toBeNull()

        const db = yield* Database
        yield* db
          .update(notifications)
          .set({ readAt: '2026-07-03T10:00:00.000Z' })
          .where(eq(notifications.id, created.id))
        const afterRead = yield* withFeed(
          [],
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.loadForEmail(created.id, UserId.make('usr_owner'))
          )
        )
        expect(afterRead).toBeNull()
      })
    )
  })

  describe('recipients', () => {
    it.effect('emails a targeted row to its own user, not to every Member', () =>
      Effect.gen(function* () {
        const enqueued: Array<NotificationEmailQueueMessage> = []
        yield* withFeed(
          enqueued,
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.create({
              workspaceId: WorkspaceId.make('wrk_member_contract'),
              userId: UserId.make('usr_mover'),
              kind: 'workspace_member.role_changed',
              title: 'Your role changed',
              message: 'You are now an admin.'
            })
          )
        )
        expect(enqueued.map((message) => message.recipientUserId)).toEqual([
          'usr_mover'
        ])
      })
    )

    it.effect('includes the start of a digest window and leaves out its end', () =>
      Effect.gen(function* () {
        const created = yield* withFeed(
          [],
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.create({
              workspaceId: WorkspaceId.make('wrk_member_contract'),
              userId: UserId.make('usr_bystander'),
              kind: 'announcement',
              title: 'Boundary',
              message: 'Created exactly on the boundary.'
            })
          )
        )
        function selected(since: string, until: string) {
          return withFeed(
            [],
            Effect.flatMap(NotificationFeed, (feed) =>
              feed.listDigestCandidates({ since, until })
            )
          ).pipe(
            Effect.map((candidates) =>
              candidates.some(({ notification }) => notification.id === created.id)
            )
          )
        }
        const boundary = created.createdAt
        expect(yield* selected(boundary, '2999-01-01T00:00:00.000Z')).toBe(true)
        expect(yield* selected('1960-01-01T00:00:00.000Z', boundary)).toBe(false)
      })
    )

    it.effect('gives digest recipients their stored locale and timezone', () =>
      Effect.gen(function* () {
        const db = yield* Database
        yield* db
          .update(user)
          .set({ locale: 'nb', timeZone: 'Europe/Oslo' })
          .where(eq(user.id, UserId.make('usr_owner')))
        const candidates = yield* withFeed(
          [],
          Effect.gen(function* () {
            const feed = yield* NotificationFeed
            yield* feed.create({
              workspaceId: WorkspaceId.make('wrk_live'),
              userId: UserId.make('usr_owner'),
              kind: 'announcement',
              title: 'Notice',
              message: 'Message'
            })
            return yield* feed.listDigestCandidates({
              since: '1970-01-01T00:00:00.000Z',
              until: '2999-01-01T00:00:00.000Z'
            })
          })
        )
        expect(
          candidates.find(({ recipient }) => recipient.userId === 'usr_owner')
            ?.recipient
        ).toMatchObject({ locale: 'nb', timeZone: 'Europe/Oslo' })
      })
    )
  })

  describe('notifyWorkspaceOwners (ADR 0062 addendum)', () => {
    const title = 'Live ladder notice'

    it.effect('records one owner-only row and enqueues per the owners channel', () =>
      Effect.gen(function* () {
        const enqueued: Array<NotificationEmailQueueMessage> = []
        // The kind defaults to digest; the owner opts into instant so the
        // enqueue is observable.
        yield* withFeed(
          [],
          Effect.flatMap(NotificationPreferences, (preferences) =>
            preferences.set({
              userId: UserId.make('usr_owner'),
              kind: 'webhook.delivery_failed',
              channel: 'instant'
            })
          )
        )
        yield* withFeed(
          enqueued,
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.notifyWorkspaceOwners({
              workspaceId: WorkspaceId.make('wrk_live'),
              kind: 'webhook.delivery_failed',
              title,
              message: 'https://example.com/hook has failed 5 deliveries in a row.'
            })
          )
        )
        // wrk_live's one member is its owner: exactly one row, addressed to
        // them, and one instant email for it.
        const db = yield* Database
        const rows = yield* db
          .select()
          .from(notifications)
          .where(
            and(
              eq(notifications.workspaceId, WorkspaceId.make('wrk_live')),
              eq(notifications.title, title)
            )
          )
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          userId: UserId.make('usr_owner'),
          readAt: null
        })
        expect(enqueued.map((message) => message.recipientUserId)).toEqual([
          'usr_owner'
        ])
      })
    )

    it.effect('a workspace whose members hold no owner role records nothing', () =>
      Effect.gen(function* () {
        const enqueued: Array<NotificationEmailQueueMessage> = []
        // The user-admin contract workspace's only member (usr_owner) is a
        // plain member there, so the owners join resolves nobody.
        yield* withFeed(
          enqueued,
          Effect.flatMap(NotificationFeed, (feed) =>
            feed.notifyWorkspaceOwners({
              workspaceId: WorkspaceId.make('wrk_user_admin_contract'),
              kind: 'webhook.delivery_failed',
              title,
              message: 'nobody holds the owner role here'
            })
          )
        )
        expect(enqueued).toEqual([])
        const db = yield* Database
        const rows = yield* db
          .select()
          .from(notifications)
          .where(
            eq(notifications.workspaceId, WorkspaceId.make('wrk_user_admin_contract'))
          )
        expect(rows).toHaveLength(0)
      })
    )
  })
})
