import { gzipSync } from 'node:zlib'
import {
  WorkspaceExports,
  type WorkspaceExportBucketBinding,
  type WorkspaceExportQueueBinding
} from '@b2b-saas-starter/capabilities/exports/workspace-export'
import { seedWorkspaceRecord } from '@b2b-saas-starter/capabilities/seed-identity'
import { inWorkspace } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { Effect } from 'effect'
import { expect } from 'vite-plus/test'

export const exportArchive = new Uint8Array(gzipSync('workspace export'))

// oxlint-disable effect/noNewPromise -- these stand in for Cloudflare bindings, whose methods return promises

/** The export bindings, with the stored objects and the keys read back. */
export function exportStorage() {
  const objects = new Map<string, Uint8Array>()
  const reads: Array<string> = []
  const queue: WorkspaceExportQueueBinding = { send: () => Promise.resolve() }
  const bucket: WorkspaceExportBucketBinding = {
    put: (key, bytes) => {
      objects.set(key, new Uint8Array(bytes))
      return Promise.resolve()
    },
    get: (key) => {
      reads.push(key)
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
    queue,
    bucket,
    objects,
    reads,
    env: { WORKSPACE_EXPORT_QUEUE: queue, WORKSPACE_EXPORT_BUCKET: bucket }
  }
}

// oxlint-enable effect/noNewPromise

type ExportStorage = ReturnType<typeof exportStorage>

/** Settles a requested Seed Workspace export, as the background worker does. */
export function completeExport(storage: ExportStorage, exportId: string) {
  return inWorkspace(
    seedWorkspaceRecord.slug,
    Effect.flatMap(WorkspaceExports, (exports) =>
      exports.complete({
        exportId,
        workspaceId: seedWorkspaceRecord.id,
        archive: exportArchive
      })
    ),
    undefined,
    { workspaceExports: storage }
  ).pipe(Effect.tap((completed) => Effect.sync(() => expect(completed).toBe(true))))
}

/** A downloadable Seed Workspace export for the calling case alone. */
export const readyExport = Effect.fn('ApiTest.readyExport')(function* (
  storage: ExportStorage
) {
  const requested = yield* inWorkspace(
    seedWorkspaceRecord.slug,
    Effect.flatMap(WorkspaceExports, (exports) => exports.request),
    undefined,
    { workspaceExports: storage }
  )
  yield* completeExport(storage, requested.id)
  return requested.id
})
