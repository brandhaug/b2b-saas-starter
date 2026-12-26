import { type UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { currentTraceparent } from '@b2b-saas-starter/logger'
import { Database, RawD1, batchResults } from '@b2b-saas-starter/db/service'
import { bestEffort } from '../internal/best-effort.ts'
import { notifications } from '@b2b-saas-starter/db/schema/notifications'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Array as Arr, DateTime, Effect, Layer, Option, Schema, Result } from 'effect'
import {
  and,
  count,
  desc,
  eq,
  gte,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL
} from 'drizzle-orm'
import { clampPageLimit, cutKeysetPage } from '../internal/keyset-cursor.ts'
import { keysetResume } from '../internal/keyset-query.ts'
import { countInIdChunks, D1_BOUND_PARAMETER_LIMIT } from '../internal/d1-id-list.ts'

import {
  CapabilityUnavailable,
  orUnavailable
} from '@b2b-saas-starter/failure/capability'
import { newCapabilityId } from '../internal/ids.ts'

import { WorkspaceContext, type Actor } from '../workspace-context.ts'
import { enqueueInstantEmails } from './notification-fan-out.ts'
import {
  NotificationFeed,
  type DigestWindow,
  type Notification,
  type NotificationEmailContext,
  type NotifyWorkspaceOwnersInput,
  type PreparedNotifications,
  type NotificationRecipient,
  type NotificationFeedOptions,
  type NotificationWorkspace
} from './notification-feed.ts'
import { NotificationEventSchema } from './notification-events.ts'
import { NotificationPreferences } from './notification-preferences.ts'

type NotificationRow = typeof notifications.$inferSelect
type UserRow = typeof user.$inferSelect
type WorkspaceRow = typeof workspaces.$inferSelect

const decodeNotificationEvent = Schema.decodeUnknownOption(NotificationEventSchema)
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

function toNotification(row: NotificationRow): Notification {
  const base = {
    id: row.id,
    kind: row.kind,
    title: row.title,
    message: row.message,
    createdAt: row.createdAt,
    read: row.readAt !== null
  }
  if (row.event !== null) {
    const event = decodeNotificationEvent(row.event)
    if (Option.isSome(event)) {
      return {
        ...base,
        event: event.value
      }
    }
  }
  return base
}

function toRecipient(row: UserRow): NotificationRecipient {
  return {
    userId: row.id,
    email: row.email,
    name: row.name,
    locale: row.locale,
    timeZone: row.timeZone
  }
}

function toWorkspaceRef(row: WorkspaceRow | null): NotificationWorkspace | null {
  if (row === null) {
    return null
  }
  return { id: row.id, slug: row.slug, name: row.name }
}

function visibilityFilter(workspaceId: WorkspaceId, actor: Actor | null) {
  return and(
    eq(notifications.workspaceId, workspaceId),
    visibleToUserCondition(actor?.userId)
  )
}

/**
 * Who sees a row: a broadcast (userId IS NULL) reaches
 * everyone in the workspace, an addressed row only its addressee. With no
 * viewer, only broadcasts.
 */
function visibleToUserCondition(viewerUserId: UserId | undefined) {
  if (viewerUserId === undefined) {
    return isNull(notifications.userId)
  }
  return or(isNull(notifications.userId), eq(notifications.userId, viewerUserId))
}

// Account notices remain personal even when copied into a former workspace.
const emailWorkspace = and(
  eq(workspaces.id, notifications.workspaceId),
  eq(notifications.accountLevel, false)
)

const eligibleForEmail = and(
  eq(notifications.emailEligible, true),
  or(
    eq(notifications.accountLevel, true),
    isNull(notifications.workspaceId),
    isNull(notifications.userId),
    sql`EXISTS (SELECT 1 FROM workspace_members member WHERE member.workspaceId = ${notifications.workspaceId} AND member.userId = ${notifications.userId})`
  )
)

/** Unread rows created inside `[since, until)`. */
function digestFilter(window: DigestWindow) {
  return and(
    eligibleForEmail,
    isNull(notifications.readAt),
    gte(notifications.createdAt, window.since),
    lt(notifications.createdAt, window.until)
  )
}

const unavailable = orUnavailable('notification-feed')

export function LiveNotificationFeed(
  options: NotificationFeedOptions = {}
): Layer.Layer<NotificationFeed, never, Database | RawD1 | NotificationPreferences> {
  return Layer.effect(NotificationFeed)(
    Effect.gen(function* () {
      const db = yield* Database
      const d1 = yield* RawD1
      function commit(writes: Parameters<typeof batchResults>[0]) {
        return unavailable(batchResults(writes).pipe(Effect.provideService(RawD1, d1)))
      }
      function insertRows(rows: ReadonlyArray<NotificationRow>) {
        // Each projected column consumes one D1 parameter per row.
        const perInsert = Math.floor(
          D1_BOUND_PARAMETER_LIMIT / Object.keys(getTableColumns(notifications)).length
        )
        return commit(
          Arr.chunksOf(rows, perInsert).map((chunk) =>
            db.insert(notifications).values(chunk)
          )
        )
      }
      const preferences = yield* NotificationPreferences

      /** Every member of a workspace, as email recipients. */
      function membersOf(
        workspaceId: WorkspaceId
      ): Effect.Effect<ReadonlyArray<NotificationRecipient>, CapabilityUnavailable> {
        return unavailable(
          db
            .select({ user })
            .from(workspaceMembers)
            .innerJoin(user, eq(user.id, workspaceMembers.userId))
            .where(eq(workspaceMembers.workspaceId, workspaceId))
        ).pipe(Effect.map((rows) => rows.map((row) => toRecipient(row.user))))
      }

      /** The workspace's owners, as email recipients. */
      function ownersOf(
        workspaceId: WorkspaceId,
        audience: 'owners' | 'owners_and_admins' = 'owners'
      ): Effect.Effect<ReadonlyArray<NotificationRecipient>, CapabilityUnavailable> {
        let roleCondition = eq(workspaceMembers.role, 'owner')
        if (audience === 'owners_and_admins') {
          roleCondition = inArray(workspaceMembers.role, ['owner', 'admin'])
        }
        return unavailable(
          db
            .select({ user })
            .from(workspaceMembers)
            .innerJoin(user, eq(user.id, workspaceMembers.userId))
            .where(and(eq(workspaceMembers.workspaceId, workspaceId), roleCondition))
        ).pipe(Effect.map((rows) => rows.map((row) => toRecipient(row.user))))
      }

      /** The one user a targeted row reaches, if the account still exists. */
      function userById(
        userId: UserId
      ): Effect.Effect<NotificationRecipient | null, CapabilityUnavailable> {
        return unavailable(db.select().from(user).where(eq(user.id, userId))).pipe(
          Effect.map((rows) => {
            const row = rows[0]
            if (row === undefined) {
              return null
            }
            return toRecipient(row)
          })
        )
      }

      /**
       * Who may receive `row` by email: its target user, or the workspace's
       * members for a broadcast. A row with no workspace and no user reaches
       * nobody.
       */
      function recipientsOf(
        row: Pick<NotificationRow, 'workspaceId' | 'userId'>
      ): Effect.Effect<ReadonlyArray<NotificationRecipient>, CapabilityUnavailable> {
        if (row.userId !== null) {
          return Effect.map(userById(row.userId), (recipient) => {
            if (recipient === null) {
              return []
            }
            return [recipient]
          })
        }
        if (row.workspaceId === null) {
          return Effect.succeed([])
        }
        return membersOf(row.workspaceId)
      }

      const publishRow = Effect.fn('NotificationFeed.publish')(function* (
        row: NotificationRow
      ) {
        if (options.emailQueue === undefined) {
          return
        }
        const recipients = yield* bestEffort(recipientsOf(row), () => ({
          notificationEmailEnqueue: 'failed',
          notificationEmailEnqueueReason: 'recipients_unavailable'
        }))
        if (Result.isFailure(recipients)) {
          return
        }
        yield* enqueueInstantEmails(options.emailQueue, preferences, {
          notificationId: row.id,
          kind: row.kind,
          recipients: recipients.success,
          traceparent: yield* currentTraceparent
        })
      })

      // oxlint-disable-next-line starter/named-effect-operation -- shared step inside the prepareWorkspaceOwners and notifyWorkspaceOwners spans
      const prepareOwners = Effect.fnUntraced(function* (
        input: NotifyWorkspaceOwnersInput
      ) {
        const owners = yield* ownersOf(input.workspaceId, input.audience)
        const createdAt = DateTime.formatIso(yield* DateTime.now)
        // One targeted row per owner, each visible only to its reader —
        // the same shape `notifyUser` writes, resolved from the workspace
        // the background producer holds.
        const created: Array<{
          row: NotificationRow
          owner: NotificationRecipient
        }> = []
        for (const owner of owners) {
          created.push({
            owner,
            row: {
              id: yield* newCapabilityId('not'),
              workspaceId: input.workspaceId,
              userId: owner.userId,
              kind: input.kind,
              title: input.title,
              message: input.message,
              event: input.event ?? null,
              emailEligible: true,
              accountLevel: false,
              readAt: null,
              createdAt
            }
          })
        }
        return {
          created,
          publish: Effect.gen(function* () {
            // One enqueue per row: a notification id addresses one (row,
            // recipient) pair, so each owner's email resolves against their
            // own channel preference.
            const traceparent = yield* currentTraceparent
            yield* Effect.forEach(
              created,
              ({ row, owner }) =>
                enqueueInstantEmails(options.emailQueue, preferences, {
                  notificationId: row.id,
                  kind: input.kind,
                  recipients: [owner],
                  traceparent
                }),
              { concurrency: 4, discard: true }
            )
          })
        }
      })

      const prepareWorkspaceOwners = Effect.fn(
        'NotificationFeed.prepareWorkspaceOwners'
      )(function* (
        input: NotifyWorkspaceOwnersInput,
        condition?: SQL
      ): Effect.fn.Return<PreparedNotifications, CapabilityUnavailable> {
        const prepared = yield* prepareOwners(input)
        return {
          writes: prepared.created.map(({ row }) => conditionalInsert(row, condition)),
          publish: prepared.publish
        }
      })

      function conditionalInsert(row: NotificationRow, condition?: SQL) {
        return db.insert(notifications).select(
          db
            .select({
              id: sql<string>`${row.id}`.as('id'),
              workspaceId: sql<string | null>`${row.workspaceId}`.as('workspaceId'),
              userId: sql<string | null>`${row.userId}`.as('userId'),
              kind: sql`${row.kind}`.as('kind'),
              title: sql<string>`${row.title}`.as('title'),
              message: sql<string>`${row.message}`.as('message'),
              event: sql`${encodeJson(row.event)}`.as('event'),
              emailEligible: sql<boolean>`1`.as('emailEligible'),
              accountLevel: sql<boolean>`0`.as('accountLevel'),
              readAt: sql<string | null>`NULL`.as('readAt'),
              createdAt: sql<string>`${row.createdAt}`.as('createdAt')
            })
            .from(sql`(select 1)`)
            .where(condition)
        )
      }

      return {
        list: Effect.gen(function* () {
          const ctx = yield* WorkspaceContext
          const rows = yield* unavailable(
            db
              .select()
              .from(notifications)
              .where(visibilityFilter(ctx.workspace.id, ctx.actor))
              .orderBy(desc(notifications.createdAt))
          )
          return rows.map(toNotification)
        }).pipe(Effect.withSpan('NotificationFeed.list')),
        countVisibleToUser: Effect.fn('NotificationFeed.countVisibleToUser')(function* (
          userId: UserId,
          workspaceIds: ReadonlyArray<WorkspaceId>
        ) {
          // One bound parameter is the user id.
          return yield* countInIdChunks(workspaceIds, 1, (chunk) =>
            unavailable(
              db
                .select({ id: notifications.workspaceId, value: count() })
                .from(notifications)
                .where(
                  and(
                    inArray(notifications.workspaceId, chunk),
                    visibleToUserCondition(userId)
                  )
                )
                .groupBy(notifications.workspaceId)
            )
          )
        }),
        listPage: Effect.fn('NotificationFeed.listPage')(function* (input) {
          const ctx = yield* WorkspaceContext
          const limit = clampPageLimit(input?.limit)
          const conditions: Array<SQL | undefined> = [
            visibilityFilter(ctx.workspace.id, ctx.actor)
          ]
          // The SQL half of the keyset recipe lives in `keyset-query.ts`,
          // shared with every other paged Live read.
          const resume = keysetResume(
            'desc',
            { key: notifications.createdAt, id: notifications.id },
            input?.cursor
          )
          if (resume.kind === 'empty') {
            return { items: [], nextCursor: null }
          }
          if (resume.kind === 'resume') {
            conditions.push(resume.condition)
          }
          // One row past the page cap, so `cutKeysetPage` can see whether
          // the cap actually cut rows off before offering a cursor.
          const rows = yield* unavailable(
            db
              .select()
              .from(notifications)
              .where(and(...conditions))
              .orderBy(desc(notifications.createdAt), desc(notifications.id))
              .limit(limit + 1)
          )
          return cutKeysetPage(rows.map(toNotification), limit, (row) => ({
            key: row.createdAt,
            id: row.id
          }))
        }),
        unreadCount: Effect.gen(function* () {
          const ctx = yield* WorkspaceContext
          const rows = yield* unavailable(
            db
              .select({ value: count() })
              .from(notifications)
              .where(
                and(
                  visibilityFilter(ctx.workspace.id, ctx.actor),
                  isNull(notifications.readAt)
                )
              )
          )
          return rows[0]?.value ?? 0
        }).pipe(Effect.withSpan('NotificationFeed.unreadCount')),
        markRead: Effect.fn('NotificationFeed.markRead')(function* (ids) {
          if (ids.length === 0) {
            return 0
          }
          const ctx = yield* WorkspaceContext
          const readAt = yield* DateTime.now
          // Reserve bindings for readAt, workspace and actor. A repeated id in
          // another chunk is already read by the time its UPDATE executes.
          const writes = Arr.chunksOf(ids, D1_BOUND_PARAMETER_LIMIT - 3).map((chunk) =>
            db
              .update(notifications)
              .set({ readAt: DateTime.formatIso(readAt) })
              .where(
                and(
                  visibilityFilter(ctx.workspace.id, ctx.actor),
                  isNull(notifications.readAt),
                  inArray(notifications.id, chunk)
                )
              )
          )
          const results = yield* commit(writes)
          return results.reduce((total, result) => total + result.meta.changes, 0)
        }),
        create: Effect.fn('NotificationFeed.create')(function* (input) {
          let id: string
          if (input.deduplicationKey === undefined) {
            id = yield* newCapabilityId('not')
          } else {
            id = `not:${input.workspaceId}:${input.userId ?? 'broadcast'}:${input.deduplicationKey}`
          }
          const createdAt = DateTime.formatIso(yield* DateTime.now)
          const row: NotificationRow = {
            id,
            workspaceId: input.workspaceId,
            userId: input.userId ?? null,
            kind: input.kind,
            title: input.title,
            message: input.message,
            event: input.event ?? null,
            emailEligible: true,
            accountLevel: false,
            readAt: null,
            createdAt
          }
          const inserted = yield* unavailable(
            db
              .insert(notifications)
              .values(row)
              .onConflictDoNothing({ target: notifications.id })
              .returning()
          )
          if (inserted.length === 0) {
            const existing = yield* unavailable(
              db.select().from(notifications).where(eq(notifications.id, id)).limit(1)
            )
            const stored = existing[0]
            if (stored !== undefined) {
              return toNotification(stored)
            }
            // Inserted nothing and found nothing: the row was deleted
            // between the two statements. Unavailable, stated directly —
            // laundering a bare string through `orUnavailable` hides which
            // capability is answering.
            return yield* new CapabilityUnavailable({
              capability: 'notification-feed',
              reason: 'notification_disappeared'
            })
          }
          yield* publishRow(row)
          return toNotification(row)
        }),
        record: Effect.fn('NotificationFeed.record')(function* (input) {
          const ctx = yield* WorkspaceContext
          const createdAt = DateTime.formatIso(yield* DateTime.now)
          // The failed-test notice is a plain feed message: no kind-driven
          // email fan-out, no preferences consultation.
          yield* unavailable(
            db.insert(notifications).values({
              id: yield* newCapabilityId('not'),
              workspaceId: ctx.workspace.id,
              userId: input.userId,
              kind: 'announcement',
              title: input.title,
              message: input.message,
              event: input.event ?? null,
              emailEligible: false,
              readAt: null,
              createdAt
            })
          )
        }),
        notifyUser: Effect.fn('NotificationFeed.notifyUser')(function* (input) {
          const memberships = yield* unavailable(
            db
              .select({ workspaceId: workspaceMembers.workspaceId })
              .from(workspaceMembers)
              .where(eq(workspaceMembers.userId, input.userId))
          )
          const createdAt = DateTime.formatIso(yield* DateTime.now)
          const rows: Array<NotificationRow> = []
          for (const membership of memberships) {
            rows.push({
              id: yield* newCapabilityId('not'),
              workspaceId: membership.workspaceId,
              userId: input.userId,
              kind: input.kind,
              title: input.title,
              message: input.message,
              event: input.event ?? null,
              emailEligible: rows.length === 0,
              accountLevel: true,
              readAt: null,
              createdAt
            })
          }
          const [firstRow] = rows
          if (firstRow === undefined) {
            return
          }
          yield* insertRows(rows)
          yield* publishRow(firstRow)
        }),
        prepareRecipient: Effect.fn('NotificationFeed.prepareRecipient')(
          function* (input, condition) {
            const row: NotificationRow = {
              ...input,
              id: yield* newCapabilityId('not'),
              event: input.event ?? null,
              readAt: null,
              createdAt: DateTime.formatIso(yield* DateTime.now),
              emailEligible: true,
              accountLevel: false
            }
            return {
              writes: [conditionalInsert(row, condition)],
              publish: publishRow(row)
            }
          }
        ),
        prepareWorkspaceOwners,
        notifyWorkspaceOwners: Effect.fn('NotificationFeed.notifyWorkspaceOwners')(
          function* (input) {
            const prepared = yield* prepareOwners(input)
            if (prepared.created.length === 0) {
              return
            }
            yield* insertRows(prepared.created.map(({ row }) => row))
            yield* prepared.publish
          }
        ),
        loadForEmail: Effect.fn('NotificationFeed.loadForEmail')(
          function* (notificationId, recipientUserId) {
            const rows = yield* unavailable(
              db
                .select({ notification: notifications, workspace: workspaces })
                .from(notifications)
                .leftJoin(workspaces, emailWorkspace)
                .where(and(eq(notifications.id, notificationId), eligibleForEmail))
            )
            const found = rows[0]
            // Read since it was enqueued: the recipient has already seen it.
            if (found === undefined || found.notification.readAt !== null) {
              return null
            }
            const recipients = yield* recipientsOf(found.notification)
            const recipient = recipients.find(
              (candidate) => candidate.userId === recipientUserId
            )
            if (recipient === undefined) {
              return null
            }
            const context: NotificationEmailContext = {
              notification: toNotification(found.notification),
              recipient,
              workspace: toWorkspaceRef(found.workspace)
            }
            return context
          }
        ),
        listDigestCandidates: Effect.fn('NotificationFeed.listDigestCandidates')(
          function* (window) {
            // Two shapes of row, two joins: a targeted row reaches its user,
            // a broadcast row reaches every member of its workspace. The
            // joins are independent — run them together.
            const [targeted, broadcast] = yield* Effect.all(
              [
                unavailable(
                  db
                    .select({
                      notification: notifications,
                      user,
                      workspace: workspaces
                    })
                    .from(notifications)
                    .innerJoin(user, eq(user.id, notifications.userId))
                    .leftJoin(workspaces, emailWorkspace)
                    .where(and(digestFilter(window), isNotNull(notifications.userId)))
                ),
                unavailable(
                  db
                    .select({
                      notification: notifications,
                      user,
                      workspace: workspaces
                    })
                    .from(notifications)
                    .innerJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
                    .innerJoin(
                      workspaceMembers,
                      eq(workspaceMembers.workspaceId, notifications.workspaceId)
                    )
                    .innerJoin(user, eq(user.id, workspaceMembers.userId))
                    .where(and(digestFilter(window), isNull(notifications.userId)))
                )
              ],
              { discard: false }
            )
            return [...targeted, ...broadcast].map((row) => ({
              notification: toNotification(row.notification),
              recipient: toRecipient(row.user),
              workspace: toWorkspaceRef(row.workspace)
            }))
          }
        )
      }
    })
  )
}
