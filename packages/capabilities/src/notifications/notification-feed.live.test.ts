import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { notifications } from '@b2b-saas-starter/db/schema/notifications'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { eq, inArray } from 'drizzle-orm'
import { Effect } from 'effect'
import { describe, expect, layer } from '@effect/vitest'

import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { NotificationFeed } from './notification-feed.ts'
import {
  notificationFeedContractCases,
  type NotificationFeedContractDataset
} from './notification-feed.contract.ts'

let caseCounter = 0

function freshIds(): NotificationFeedContractDataset {
  caseCounter += 1
  const suffix = String(caseCounter)
  return {
    broadcastUnread: `not_live_broadcast_${suffix}`,
    broadcastRead: `not_live_read_${suffix}`,
    aliceUnread: `not_live_alice_${suffix}`
  }
}

function insertDataset(
  ids: NotificationFeedContractDataset
): Effect.Effect<void, unknown, Database> {
  return Effect.gen(function* () {
    const db = yield* Database
    yield* db.insert(notifications).values([
      {
        id: ids.broadcastUnread,
        workspaceId: WorkspaceId.make('wrk_live'),
        title: 'Live broadcast',
        message: 'An unread workspace broadcast.',
        readAt: null,
        createdAt: '2026-06-10T08:00:00.000Z'
      },
      {
        id: ids.broadcastRead,
        workspaceId: WorkspaceId.make('wrk_live'),
        title: 'Live read broadcast',
        message: 'A broadcast that was read before the case ran.',
        readAt: '2026-06-11T08:00:00.000Z',
        createdAt: '2026-06-10T07:00:00.000Z'
      },
      {
        id: ids.aliceUnread,
        workspaceId: WorkspaceId.make('wrk_live'),
        userId: UserId.make('usr_alice'),
        title: 'Live row for Alice',
        message: 'Only Alice can see this row.',
        readAt: null,
        createdAt: '2026-06-10T06:00:00.000Z'
      }
    ])
  })
}

/** Drops the case's rows from `wrk_live`, keeping the shared fixture lean. */
function dropDataset(
  ids: NotificationFeedContractDataset
): Effect.Effect<void, unknown, Database> {
  return Effect.gen(function* () {
    const db = yield* Database
    yield* db
      .delete(notifications)
      .where(
        inArray(notifications.id, [
          ids.broadcastUnread,
          ids.broadcastRead,
          ids.aliceUnread
        ])
      )
  })
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('live notification feed', (it) => {
  describe('live notification feed contract', () => {
    for (const contractCase of notificationFeedContractCases(freshIds)) {
      it.effect(contractCase.name, () =>
        insertDataset(contractCase.dataset).pipe(
          Effect.andThen(inWorkspace('live-lab', contractCase.assert)),
          Effect.ensuring(dropDataset(contractCase.dataset).pipe(Effect.orDie))
        )
      )
    }
  })

  function insertDatasetFor(
    workspaceId: WorkspaceId,
    ids: NotificationFeedContractDataset
  ): Effect.Effect<void, unknown, Database> {
    return Effect.gen(function* () {
      const db = yield* Database
      yield* db.insert(notifications).values({
        id: ids.aliceUnread,
        workspaceId,
        userId: UserId.make('usr_owner'),
        title: 'Live row for the owner',
        message: 'Only the owner can see this row.',
        readAt: null,
        createdAt: '2026-06-10T06:00:00.000Z'
      })
    })
  }

  it.effect('rechecks workspace membership for email but retains account notices', () =>
    Effect.gen(function* () {
      const ids = freshIds()
      const slug = 'member-contract-lab'
      const workspaceId = WorkspaceId.make('wrk_member_contract')
      const userId = UserId.make('usr_removable')
      const db = yield* Database
      const feed = yield* inWorkspace(slug, NotificationFeed)
      const input = {
        userId,
        kind: 'announcement',
        title: ids.aliceUnread,
        message: 'membership'
      } satisfies Parameters<typeof feed.notifyUser>[0]
      const targeted = yield* feed.create({ ...input, workspaceId })
      yield* feed.notifyUser(input)
      const candidates = feed
        .listDigestCandidates({
          since: '1969-12-31T00:00:00.000Z',
          until: '1970-01-02T00:00:00.000Z'
        })
        .pipe(
          Effect.map((rows) =>
            rows.filter(
              (row) =>
                row.recipient.userId === userId &&
                row.notification.title === ids.aliceUnread
            )
          )
        )
      const before = yield* candidates
      expect(before).toHaveLength(2)
      const account =
        before.find((row) => row.notification.id !== targeted.id)?.notification.id ??
        expect.fail('missing account notice')
      expect(yield* feed.loadForEmail(targeted.id, userId)).not.toBeNull()
      yield* db
        .delete(workspaceMembers)
        .where(eq(workspaceMembers.id, 'mem_mc_removable'))
      yield* db
        .update(workspaces)
        .set({ name: 'Private after removal' })
        .where(eq(workspaces.id, workspaceId))
      expect(yield* candidates).toMatchObject([
        { notification: { id: account }, workspace: null }
      ])
      expect(yield* feed.loadForEmail(targeted.id, userId)).toBeNull()
      expect(yield* feed.loadForEmail(account, userId)).toMatchObject({
        notification: { id: account },
        workspace: null
      })
    })
  )

  describe('record (ADR 0069)', () => {
    it.effect('records a row for one member, who reads it back unread', () =>
      inWorkspace(
        'live-lab',
        Effect.gen(function* () {
          const feed = yield* NotificationFeed
          const before = yield* feed.unreadCount
          yield* feed.record({
            title: 'Connection test failed',
            message: 'The OIDC connection for routed.test failed its test.',
            userId: UserId.make('usr_owner')
          })
          const unread = yield* feed.unreadCount
          expect(unread).toBe(before + 1)
          const listed = yield* feed.list
          expect(listed[0]?.title).toBe('Connection test failed')
          expect(listed[0]?.read).toBe(false)
          const recipient = UserId.make('usr_owner')
          const ordinary = yield* feed.create({
            workspaceId: WorkspaceId.make('wrk_live'),
            userId: recipient,
            kind: 'announcement',
            title: 'ordinary',
            message: 'for email'
          })
          const feedOnly = listed[0]?.id ?? expect.fail('missing notice')
          expect(yield* feed.loadForEmail(feedOnly, recipient)).toBeNull()
          expect(yield* feed.loadForEmail(ordinary.id, recipient)).not.toBeNull()
          const candidates = yield* feed.listDigestCandidates({
            since: '1969-12-31T00:00:00.000Z',
            until: '1970-01-02T00:00:00.000Z'
          })
          const ids = candidates.map((row) => row.notification.id)
          expect(ids).toContain(ordinary.id)
          expect(ids).not.toContain(feedOnly)
        }),
        { userId: UserId.make('usr_owner') }
      )
    )
  })

  it.effect('marks a user-targeted row read for its addressee', () => {
    const ids = freshIds()
    return insertDatasetFor(WorkspaceId.make('wrk_member_contract'), ids).pipe(
      Effect.andThen(
        inWorkspace(
          'member-contract-lab',
          Effect.gen(function* () {
            const feed = yield* NotificationFeed
            const input = [
              ids.aliceUnread,
              ...Array.from({ length: 97 }, (_, index) => String(index)),
              ids.aliceUnread
            ]
            expect(yield* feed.markRead(input)).toBe(1)
            expect(yield* feed.markRead(input)).toBe(0)
            const rows = yield* feed.list
            expect(
              rows.find((notification) => notification.id === ids.aliceUnread)?.read
            ).toBe(true)
          }),
          { userId: UserId.make('usr_owner') }
        )
      ),
      Effect.ensuring(dropDataset(ids).pipe(Effect.orDie))
    )
  })

  it.effect('another member cannot mark a row addressed to someone else', () => {
    const ids = freshIds()
    return insertDatasetFor(WorkspaceId.make('wrk_member_contract'), ids).pipe(
      Effect.andThen(
        inWorkspace(
          'member-contract-lab',
          Effect.gen(function* () {
            const feed = yield* NotificationFeed
            expect(yield* feed.markRead([ids.aliceUnread])).toBe(0)
          }),
          { userId: UserId.make('usr_bystander') }
        )
      ),
      Effect.ensuring(dropDataset(ids).pipe(Effect.orDie))
    )
  })

  // The paging insert-stability case (ADR 0057): a brand-new newest row lands
  // between two page fetches, and the resumed page's keyset window stays
  // frozen exactly where the first page ended.
  it.effect('an insert between page fetches does not shift the unseen window', () => {
    const suffix = 'paging'
    const pageIdA = `not_live_page_a_${suffix}`
    const pageIdB = `not_live_page_b_${suffix}`
    const insertedId = `not_live_page_inserted_${suffix}`
    function listPage(input?: {
      readonly limit?: number
      readonly cursor?: string | undefined
    }) {
      return inWorkspace(
        'live-lab',
        Effect.flatMap(NotificationFeed, (feed) => feed.listPage(input))
      )
    }

    return Effect.gen(function* () {
      const db = yield* Database
      yield* db
        .insert(notifications)
        .values([
          {
            id: pageIdA,
            workspaceId: WorkspaceId.make('wrk_live'),
            title: 'Paging one',
            message: 'older',
            readAt: null,
            createdAt: '2026-07-01T09:00:00.000Z'
          },
          {
            id: pageIdB,
            workspaceId: WorkspaceId.make('wrk_live'),
            title: 'Paging two',
            message: 'newer',
            readAt: null,
            createdAt: '2026-07-02T09:00:00.000Z'
          }
        ])
        .onConflictDoNothing()

      const first = yield* listPage({ limit: 1 })
      expect(first.items.map((notification) => notification.id)).toEqual([pageIdB])
      expect(first.nextCursor).not.toBe(null)

      // A newer row lands between the two fetches — outside the frozen
      // keyset window of the resumed page.
      yield* db.insert(notifications).values({
        id: insertedId,
        workspaceId: WorkspaceId.make('wrk_live'),
        title: 'Inserted between pages',
        message: 'newest',
        readAt: null,
        createdAt: '2026-07-03T09:00:00.000Z'
      })

      const second = yield* listPage({
        limit: 10,
        cursor: first.nextCursor ?? undefined
      })
      expect(second.items.map((notification) => notification.id)).toEqual([pageIdA])
      expect(second.nextCursor).toBe(null)

      // A fresh walk serves the inserted row first, then the untouched
      // original order — nothing the first page emitted moved.
      const fresh = yield* listPage()
      const freshOriginals: Array<string> = []
      for (const notification of fresh.items) {
        if (notification.id === pageIdA || notification.id === pageIdB) {
          freshOriginals.push(notification.id)
        }
      }
      expect(freshOriginals).toEqual([pageIdB, pageIdA])
      expect(fresh.items[0]?.id).toBe(insertedId)

      yield* db
        .delete(notifications)
        .where(inArray(notifications.id, [pageIdA, pageIdB, insertedId]))
    })
  })
})
