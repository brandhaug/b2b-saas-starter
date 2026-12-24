import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { gunzipSync } from 'node:zlib'
import { expect, layer } from '@effect/vitest'
import { Effect, Option, Schema } from 'effect'
import { Database } from '@b2b-saas-starter/db/service'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { eq } from 'drizzle-orm'
import {
  WorkspaceExports,
  type WorkspaceExportBucketBinding,
  type WorkspaceExportQueueBinding,
  type WorkspaceExportQueueMessage
} from '@b2b-saas-starter/capabilities/exports/workspace-export'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { buildWorkspaceExport } from './export-consumer.ts'
import { envelope, queued, twoWorkspaces } from './test/isolation.ts'

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))
const suspensionActions: ReadonlyArray<'suspend' | 'unsuspend'> = [
  'suspend',
  'unsuspend'
]

function exportPorts() {
  const exports: Array<WorkspaceExportQueueMessage> = []
  const objects = new Map<string, Uint8Array>()
  const failures = { put: false }
  const exportQueue: WorkspaceExportQueueBinding = {
    send: (message) => {
      exports.push(message)
      return Promise.resolve()
    }
  }
  const bucket: WorkspaceExportBucketBinding = {
    put: (key, value) => {
      if (failures.put) {
        return Promise.reject(new Error('test R2 outage'))
      }
      objects.set(key, new Uint8Array(value))
      return Promise.resolve()
    },
    get: (key) => {
      const bytes = objects.get(key)
      if (!bytes) {
        return Promise.resolve(null)
      }
      const copy = new ArrayBuffer(bytes.length)
      new Uint8Array(copy).set(bytes)
      return Promise.resolve({
        size: bytes.length,
        arrayBuffer: () => Promise.resolve(copy)
      })
    }
  }
  return {
    exports,
    objects,
    failures,
    bindings: { workspaceExports: { queue: exportQueue, bucket } },
    env: { WORKSPACE_EXPORT_QUEUE: exportQueue, WORKSPACE_EXPORT_BUCKET: bucket }
  }
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'queued export isolation',
  (it) => {
    it.effect(
      'exports retain their Workspace through R2 retry and duplicate execution',
      () =>
        Effect.gen(function* () {
          const { a, b } = yield* twoWorkspaces('archive')
          const ports = exportPorts()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          for (const workspace of [a, b]) {
            yield* inWorkspace(
              workspace.slug,
              Effect.flatMap(WorkspaceExports, (exports) => exports.request),
              { userId: UserId.make(workspace.userId) },
              ports.bindings
            )
          }
          const messageA = queued(ports.exports, 0)
          const messageB = queued(ports.exports, 1)
          expect(
            yield* buildWorkspaceExport(
              envelope({ ...messageA, workspaceId: b.id, workspaceSlug: b.slug }),
              env
            )
          ).toBe('ack')
          expect(ports.objects.size).toBe(0)
          ports.failures.put = true
          expect(yield* buildWorkspaceExport(envelope(messageA), env)).toBe('retry')
          ports.failures.put = false
          expect(yield* buildWorkspaceExport(envelope(messageA, 2), env)).toBe('ack')
          expect(yield* buildWorkspaceExport(envelope(messageB), env)).toBe('ack')
          const archiveA = queued([...ports.objects.values()], 0)
          const archiveB = queued([...ports.objects.values()], 1)
          const textA = new TextDecoder().decode(gunzipSync(archiveA))
          const textB = new TextDecoder().decode(gunzipSync(archiveB))
          expect(decodeJson(textA)).toMatchObject({
            workspace: { id: a.id },
            members: [{ email: 'owner@live.test' }]
          })
          expect(decodeJson(textB)).toMatchObject({
            workspace: { id: b.id },
            members: [{ email: 'outsider@live.test' }]
          })
          expect(textA).not.toContain('outsider@live.test')
          expect(textA).not.toContain(b.id)
          expect(textB).not.toContain('owner@live.test')
          expect(textB).not.toContain(a.id)
          const db = yield* Database
          yield* db
            .update(workspaces)
            .set({ name: 'Changed after export' })
            .where(eq(workspaces.id, WorkspaceId.make(a.id)))
          expect(yield* buildWorkspaceExport(envelope(messageA, 3), env)).toBe('ack')
          expect([...ports.objects.values()]).toEqual([archiveA, archiveB])
        })
    )

    it.effect(
      'requester removal preserves scheduled export authority but prevents new member access',
      () =>
        Effect.gen(function* () {
          const { a, b } = yield* twoWorkspaces('requester-removed')
          const db = yield* Database
          yield* db.insert(workspaceMembers).values({
            id: 'mem_export_remaining_owner',
            workspaceId: a.id,
            userId: UserId.make('usr_bystander'),
            role: 'owner'
          })
          const ports = exportPorts()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          const job = yield* inWorkspace(
            a.slug,
            Effect.flatMap(WorkspaceExports, (exports) => exports.request),
            { userId: UserId.make(a.userId) },
            ports.bindings
          )
          yield* db
            .delete(workspaceMembers)
            .where(eq(workspaceMembers.id, `mem_${a.id}`))
          expect(
            yield* buildWorkspaceExport(envelope(queued(ports.exports)), env)
          ).toBe('ack')
          const archive = queued([...ports.objects.values()])
          const text = new TextDecoder().decode(gunzipSync(archive))
          expect(decodeJson(text)).toMatchObject({
            exportId: job.id,
            workspace: { id: a.id },
            members: [{ id: UserId.make('usr_bystander'), role: 'owner' }]
          })
          expect(text).not.toContain('outsider@live.test')
          const denied = yield* inWorkspace(
            a.slug,
            Effect.flatMap(WorkspaceExports, (exports) =>
              exports.issueDownloadLink({
                recipient: { type: 'api_token' },
                exportId: job.id
              })
            ),
            { userId: UserId.make(a.userId) },
            ports.bindings
          ).pipe(Effect.flip)
          expect(denied._tag).toBe('WorkspaceNotFound')
          const other = yield* inWorkspace(
            b.slug,
            Effect.flatMap(WorkspaceExports, (exports) => exports.list),
            { userId: UserId.make(b.userId) },
            ports.bindings
          )
          expect(other).toEqual([])
        })
    )

    it.effect(
      'suspended and reassigned-slug exports never become downloadable after recovery',
      () =>
        Effect.gen(function* () {
          const { a, b } = yield* twoWorkspaces('export-suppression')
          const ports = exportPorts()
          const DB = yield* TestD1
          const env = { DB, ...ports.env }
          for (const workspace of [a, b]) {
            yield* inWorkspace(
              workspace.slug,
              Effect.flatMap(WorkspaceExports, (exports) => exports.request),
              { userId: UserId.make(workspace.userId) },
              ports.bindings
            )
          }
          const messageA = queued(ports.exports, 0)
          const messageB = queued(ports.exports, 1)
          for (const action of suspensionActions) {
            yield* inWorkspace(
              a.slug,
              Effect.flatMap(WorkspaceSuspensionService, (suspension) =>
                suspension.transition({
                  workspaceId: WorkspaceId.make(a.id),
                  action,
                  actor: { userId: UserId.make('usr_sysadmin') },
                  internalReason: 'Isolation test',
                  customerExplanation: 'Test workspace paused'
                })
              ),
              undefined,
              ports.bindings
            )
            expect(yield* buildWorkspaceExport(envelope(messageA), env)).toBe('ack')
          }
          const db = yield* Database
          yield* db
            .update(workspaces)
            .set({ slug: `${b.slug}-renamed` })
            .where(eq(workspaces.id, WorkspaceId.make(b.id)))
          yield* db
            .update(workspaces)
            .set({ slug: b.slug })
            .where(eq(workspaces.id, WorkspaceId.make(a.id)))
          expect(yield* buildWorkspaceExport(envelope(messageB), env)).toBe('ack')
          expect(ports.objects.size).toBe(0)
          for (const { slug, message } of [
            { slug: b.slug, message: messageA },
            { slug: `${b.slug}-renamed`, message: messageB }
          ]) {
            const status = yield* inWorkspace(
              slug,
              Effect.flatMap(WorkspaceExports, (exports) => exports.list),
              undefined,
              ports.bindings
            )
            expect(status).toMatchObject([{ id: message.exportId, status: 'failed' }])
            const link = yield* inWorkspace(
              slug,
              Effect.flatMap(WorkspaceExports, (exports) =>
                exports.issueDownloadLink({
                  recipient: { type: 'api_token' },
                  exportId: message.exportId
                })
              ),
              undefined,
              ports.bindings
            )
            expect(Option.isNone(link)).toBe(true)
          }
        })
    )
  }
)
