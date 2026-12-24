import { UserId, WebhookEndpointId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { webhookEndpoints } from '@b2b-saas-starter/db/schema/developer-platform'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { expect, layer } from '@effect/vitest'
import { sql } from 'drizzle-orm'
import { DateTime, Deferred, Effect, Fiber, Layer, Queue } from 'effect'

import { WebhookDeliveries } from '../developer-platform/webhook-deliveries.ts'
import { NotificationFeed } from '../notifications/notification-feed.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { liveWorkspaceContext, WorkspaceCaller } from '../workspace-context.ts'
import { AUDIT_EVENT_PAGE_SIZE } from '../governance/audit-event-log.ts'
import {
  WorkspaceExportGeneration,
  WorkspaceExportGenerationLayer
} from './workspace-export-generation.ts'
import { collectWorkspaceExportSnapshot } from './workspace-export-snapshot.ts'
import { WorkspaceExports } from './workspace-export.ts'

/**
 * What an archive could get wrong: a private Notification leaves with the
 * Workspace, a long audit trail is cut short without saying so, or a Workspace
 * with many endpoints opens a D1 read for each of them at once.
 */

// The runaway guard of `walkKeysetPages`: 25 pages of the audit read's own size.
const AUDIT_WALK_BOUND = 25 * AUDIT_EVENT_PAGE_SIZE

const owner = { userId: UserId.make('usr_owner') }
let cases = 0

const freshWorkspace = Effect.fn('ExportSnapshotTest.freshWorkspace')(function* () {
  const db = yield* Database
  cases += 1
  const id = WorkspaceId.make(`wrk_snapshot_${cases}`)
  const slug = `snapshot-${cases}`
  yield* db.insert(workspaces).values({ id, slug, name: 'Snapshot', planId: 'team' })
  yield* db.insert(workspaceMembers).values({
    id: `mem_snapshot_${cases}`,
    workspaceId: id,
    userId: owner.userId,
    role: 'owner'
  })
  return { id, slug }
})

const insertAuditTrail = Effect.fn('ExportSnapshotTest.insertAuditTrail')(function* (
  workspaceId: WorkspaceId,
  count: number
) {
  const db = yield* Database
  yield* db.run(sql`
    with recursive trail(n) as (select 1 union all select n + 1 from trail where n < ${count})
    insert into ${auditEvents} (id, workspace_id, actor_type, event_type, target_type, target_id, metadata, created_at)
    select ${workspaceId} || '_' || n, ${workspaceId}, 'system', 'workspace.renamed', 'workspace', ${workspaceId}, '{}',
      strftime('%Y-%m-%dT%H:%M:%fZ', '2026-01-01', '+' || n || ' seconds')
    from trail`)
})

const snapshot = collectWorkspaceExportSnapshot({
  exportId: 'exp_snapshot',
  generatedAt: DateTime.makeUnsafe(0)
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'workspace export snapshot over D1',
  (it) => {
    it.effect('carries broadcasts and leaves private Notifications out', () =>
      Effect.gen(function* () {
        const { id, slug } = yield* freshWorkspace()
        const broadcast = yield* inWorkspace(
          slug,
          Effect.gen(function* () {
            const feed = yield* NotificationFeed
            function announce(userId: UserId | null) {
              return feed.create({
                workspaceId: id,
                userId,
                kind: 'announcement',
                title: 'Announcement',
                message: 'Who may read this depends on the recipient.'
              })
            }
            yield* announce(owner.userId)
            return yield* announce(null)
          })
        )
        // The export worker resolves the Workspace as the system, not a Member.
        const collected = yield* inWorkspace(slug, snapshot)
        expect(collected.notifications.map((notice) => notice.id)).toEqual([
          broadcast.id
        ])
      })
    )

    it.effect('collects every event when the trail sits exactly on the bound', () =>
      Effect.gen(function* () {
        const { id, slug } = yield* freshWorkspace()
        yield* insertAuditTrail(id, AUDIT_WALK_BOUND)
        const collected = yield* inWorkspace(slug, snapshot)
        expect(new Set(collected.auditEvents.map((event) => event.id)).size).toBe(
          AUDIT_WALK_BOUND
        )
      })
    )

    it.effect('fails the export instead of truncating a trail past the bound', () =>
      Effect.gen(function* () {
        const { id, slug } = yield* freshWorkspace()
        yield* insertAuditTrail(id, AUDIT_WALK_BOUND + 1)
        const database = yield* Effect.context<Database>()
        const stored: Array<string> = []
        const bindings = {
          workspaceExports: {
            queue: { send: () => Promise.resolve() },
            bucket: {
              put: (key: string) => {
                stored.push(key)
                return Promise.resolve()
              },
              get: () => Promise.resolve(null)
            }
          }
        }
        yield* inWorkspace(
          slug,
          Effect.gen(function* () {
            const exports = yield* WorkspaceExports
            const requested = yield* exports.request
            const generation = yield* WorkspaceExportGeneration
            yield* generation.generate({
              message: { exportId: requested.id, workspaceId: id, workspaceSlug: slug },
              finalAttempt: true
            })
            expect(
              (yield* exports.list).find((row) => row.id === requested.id)
            ).toMatchObject({
              status: 'failed',
              failureReason: 'unavailable: audit_trail_exceeds_export_walk_bound'
            })
          }).pipe(
            Effect.provide(
              WorkspaceExportGenerationLayer((workspaceSlug) =>
                liveWorkspaceContext(workspaceSlug, WorkspaceCaller.system).pipe(
                  Layer.provide(Layer.succeedContext(database))
                )
              )
            )
          ),
          owner,
          bindings
        )
        expect(stored).toEqual([])
      })
    )

    it.effect('reads at most four endpoints’ deliveries at once', () =>
      Effect.gen(function* () {
        const db = yield* Database
        const { id, slug } = yield* freshWorkspace()
        const endpointIds = Array.from({ length: 20 }, (_, index) =>
          WebhookEndpointId.make(`whe_snapshot_${index}`)
        )
        for (const endpointId of endpointIds) {
          yield* db.insert(webhookEndpoints).values({
            id: endpointId,
            workspaceId: id,
            url: 'https://hooks.example.com/snapshot',
            events: ['api_token.created'],
            signingSecret: 'whsec_snapshot',
            createdAt: '2026-07-03T09:00:00.000Z'
          })
        }
        // Every started read waits on the gate, so none can finish and free a
        // slot: once four have started, a fifth can only have started if the
        // fan-out ignores its bound.
        const gate = yield* Deferred.make<undefined>()
        const starts = yield* Queue.unbounded<string>()
        let inFlight = 0
        let peak = 0
        const read: Array<string> = []
        yield* inWorkspace(
          slug,
          Effect.gen(function* () {
            const deliveries = yield* WebhookDeliveries
            const collecting = yield* snapshot.pipe(
              Effect.provideService(
                WebhookDeliveries,
                WebhookDeliveries.of({
                  ...deliveries,
                  listDeliveries: Effect.fn('ExportSnapshotTest.listDeliveries')(
                    function* ({ endpointId }) {
                      read.push(endpointId)
                      inFlight += 1
                      peak = Math.max(peak, inFlight)
                      yield* Queue.offer(starts, endpointId)
                      yield* Deferred.await(gate)
                      inFlight -= 1
                      return []
                    }
                  )
                })
              ),
              Effect.forkChild
            )
            for (let index = 0; index < 4; index += 1) {
              yield* Queue.take(starts)
            }
            yield* Deferred.succeed(gate, undefined)
            const collected = yield* Fiber.join(collecting)
            expect(
              collected.webhookEndpoints.map((endpoint) => endpoint.id).toSorted()
            ).toEqual(endpointIds.toSorted())
          })
        )
        expect(read.toSorted()).toEqual(endpointIds.toSorted())
        expect(peak).toBe(4)
      })
    )
  }
)
