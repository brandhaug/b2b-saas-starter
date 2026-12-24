import { SEED_API_TOKEN } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { LIVE_SUITE_TIMEOUT } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { describe, expect, layer } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import {
  completeExport,
  exportArchive,
  exportStorage,
  readyExport
} from './export-test-utils.ts'
import { ApiHandler, jsonBody, mcpClient, seededApi } from './test-utils.ts'

const ErrorBody = Schema.Struct({ _tag: Schema.String })
const OpenApiBody = Schema.Struct({
  paths: Schema.Record(Schema.String, Schema.Unknown)
})
const ExportBody = Schema.Struct({ id: Schema.String, status: Schema.String })
const DownloadLinkBody = Schema.Struct({ url: Schema.String, expiresAt: Schema.String })
const ToolBody = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.Array(Schema.Struct({ text: Schema.String }))
  })
})

const decodeExport = Schema.decodeEffect(Schema.fromJsonString(ExportBody))
const decodeLink = Schema.decodeEffect(Schema.fromJsonString(DownloadLinkBody))

const bearer = { authorization: `Bearer ${SEED_API_TOKEN}` }
const storage = exportStorage()

function get(path: string): Request {
  return new Request(`https://api.test${path}`)
}

function post(path: string): Request {
  return new Request(`https://api.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...bearer },
    body: '{}'
  })
}

function send(request: Request) {
  return Effect.flatMap(ApiHandler, (handler) => Effect.promise(() => handler(request)))
}

/** An initialized MCP session with the seeded admin token. */
const mcpSession = Effect.fn('ApiTest.mcpSession')(function* (origin?: string) {
  const handler = yield* ApiHandler
  const client = mcpClient(handler, bearer.authorization, origin)
  yield* Effect.promise(() => client.initialize())
  return (name: string, args: Schema.Json = {}) =>
    Effect.promise(() => client.rpc('tools/call', { name, arguments: args })).pipe(
      Effect.flatMap((response) => jsonBody(response, ToolBody)),
      Effect.map(({ result }) => ({
        isError: result.isError === true,
        text: result.content[0]?.text ?? ''
      }))
    )
})

// Exports expire against the wall clock the worker handler reads.
layer(seededApi(storage.env), {
  timeout: LIVE_SUITE_TIMEOUT,
  excludeTestServices: true
})((it) => {
  describe('workspace exports over REST (ADR 0055)', () => {
    it.effect(
      'POST /workspaces/:slug/exports requests an export with the owner-set token',
      () =>
        Effect.gen(function* () {
          const res = yield* send(post('/workspaces/starter-lab/exports'))
          expect(res.status).toBe(202)
          const body = yield* jsonBody(res, ExportBody)
          // 202 with a `pending` row: the request commits the row and leaves the
          // archive to the background worker.
          expect(body.status).toBe('pending')
        })
    )

    it.effect(
      'POST …/exports/:exportId/download-link mints a link on this origin',
      () =>
        Effect.gen(function* () {
          const exportId = yield* readyExport(storage)
          const res = yield* send(
            post(`/workspaces/starter-lab/exports/${exportId}/download-link`)
          )
          expect(res.status).toBe(200)
          const body = yield* jsonBody(res, DownloadLinkBody)
          const link = new URL(body.url)
          expect(`${link.origin}${link.pathname}`).toBe(
            `https://api.test/exports/${exportId}/download`
          )
          expect(link.search).toMatch(/^\?expires=\d+&signature=[0-9a-f]{64}$/)
          // The public route honours the minted link.
          const download = yield* send(new Request(body.url))
          expect(download.status).toBe(200)
          expect(download.headers.get('content-type')).toContain('application/gzip')
          expect(download.headers.get('content-disposition')).toContain(
            `starter-lab-export-${exportId}.json.gz`
          )
          const bytes = new Uint8Array(
            yield* Effect.promise(() => download.arrayBuffer())
          )
          expect(bytes).toEqual(exportArchive)
        })
    )

    it.effect('download-link resolves origin per request on the same handler', () =>
      Effect.gen(function* () {
        const exportId = yield* readyExport(storage)
        for (const origin of ['https://first.api.test', 'https://second.api.test']) {
          const response = yield* send(
            new Request(
              `${origin}/workspaces/starter-lab/exports/${exportId}/download-link`,
              { method: 'POST', headers: bearer }
            )
          )
          expect(response.status).toBe(200)
          const link = yield* jsonBody(response, DownloadLinkBody)
          expect(new URL(link.url).origin).toBe(origin)
        }
      })
    )

    it.effect(
      'download-link answers 404 for an export this workspace cannot hand out',
      () =>
        Effect.gen(function* () {
          const res = yield* send(
            post('/workspaces/starter-lab/exports/exp_nope/download-link')
          )
          expect(res.status).toBe(404)
          expect((yield* jsonBody(res, ErrorBody))._tag).toBe(
            'WorkspaceExportNotDownloadable'
          )
        })
    )

    it.effect('the signed download route is not advertised by the contract', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/openapi.json'))
        const doc = yield* jsonBody(res, OpenApiBody)
        expect(doc.paths['/exports/{exportId}/download']).toBeUndefined()
        expect(doc.paths['/workspaces/{slug}/exports']).toBeDefined()
      })
    )
  })

  describe('workspace exports over MCP', () => {
    it.effect('requests an archive and hands out a working link once it is ready', () =>
      Effect.gen(function* () {
        const call = yield* mcpSession()
        const requested = yield* call('request_workspace_export')
        expect(requested.isError).toBe(false)
        const { id } = yield* decodeExport(requested.text)
        yield* completeExport(storage, id)
        const linked = yield* call('get_workspace_export_download_link', {
          exportId: id
        })
        const { url } = yield* decodeLink(linked.text)
        expect(new URL(url).origin).toBe('https://api.test')
        expect((yield* send(new Request(url))).status).toBe(200)
        const audit = yield* call('list_audit_events')
        expect(audit.text).toContain('workspace.export_requested')
        expect(audit.text).not.toContain(url)
      })
    )

    it.effect('refuses an export this workspace does not own', () =>
      Effect.gen(function* () {
        const call = yield* mcpSession()
        const refused = yield* call('get_workspace_export_download_link', {
          exportId: 'foreign-export'
        })
        expect(refused.text).toBe('workspace export not downloadable')
      })
    )

    it.effect('links use each invocation origin on the same worker', () =>
      Effect.gen(function* () {
        const exportId = yield* readyExport(storage)
        for (const origin of ['https://first.example', 'https://second.example']) {
          const call = yield* mcpSession(origin)
          const linked = yield* call('get_workspace_export_download_link', { exportId })
          const { url } = yield* decodeLink(linked.text)
          expect(new URL(url).origin).toBe(origin)
        }
      })
    )
  })
})
