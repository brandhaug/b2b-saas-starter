import { RateLimiter } from '@b2b-saas-starter/api'
import { SEED_API_TOKEN } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { type WebhookQueueBinding } from '@b2b-saas-starter/capabilities/developer-platform/webhook-publisher'
import {
  WorkspaceExports,
  type WorkspaceExportBucketBinding,
  type WorkspaceExportQueueBinding
} from '@b2b-saas-starter/capabilities/governance/workspace-export'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { seedWorkspaceRecord } from '@b2b-saas-starter/capabilities/seed-identity'
import {
  inWorkspace,
  TestD1
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { SeedWorkspaceDatabase } from '@b2b-saas-starter/capabilities/testing/seed-workspace'
import { Context, Effect, Layer, Schema, Stream } from 'effect'
import { McpProtocol, McpServer, McpTest } from 'effect/ai'
import { Sse } from 'effect/encoding'
import { expect } from 'vite-plus/test'
import { type ApiEnv } from './env.ts'
import { buildWebHandler } from './http.ts'
import { HttpRouter } from 'effect/http'
import { createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { mcpProtocolLayer, mcpRegistrations } from './mcp.ts'
import { CurrentMcpRequest } from './mcp-credential-gate.ts'
import {
  makeOAuthTokenVerifierLayer,
  makeOAuthTokenVerifier,
  OAuthTokenVerifier
} from './oauth-access-token.ts'
import { verifyMcpCredential } from './mcp-caller.ts'

/**
 * Shared helpers for the API worker's protocol-driving tests. Imported by
 * `*.test.ts` only — nothing in the worker itself reaches for this module.
 */

export function execute(sql: string, ...values: ReadonlyArray<string | number>) {
  return Effect.flatMap(TestD1, (db) =>
    Effect.promise(() =>
      db
        .prepare(sql)
        .bind(...values)
        .run()
    )
  )
}

export function send(request: Request) {
  return Effect.flatMap(ApiHandler, (handler) => Effect.promise(() => handler(request)))
}

type WebHandler = (request: Request) => Promise<Response>

/**
 * A worker handler of its own over the suite's D1, disposed with the calling
 * scope. For cases that vary the bindings or need isolate state to start empty.
 */
export const seededWebHandler = Effect.fn('ApiTest.seededWebHandler')(function* (
  env: ApiEnv = {}
) {
  const DB = yield* TestD1
  const server = yield* Effect.acquireRelease(
    Effect.sync(() => buildWebHandler({ DB, ...env })),
    (active) => Effect.promise(() => active.dispose())
  )
  return server.handler
})

/** The one handler a suite shares, like production's cached per-isolate handler. */
export class ApiHandler extends Context.Service<ApiHandler, WebHandler>()(
  'api/test/ApiHandler'
) {}

/**
 * The API worker on a D1 holding the Seed Workspace. One per test file: every
 * case shares the database, so a case that needs a row unchanged creates its own.
 */
export function seededApi(env: ApiEnv = {}) {
  return Layer.effect(ApiHandler)(seededWebHandler(env)).pipe(
    Layer.provideMerge(SeedWorkspaceDatabase)
  )
}

// oxlint-disable effect/noNewPromise -- these stand in for Cloudflare bindings, whose methods return promises

/** Accepts every message. Without a queue binding, operator dispatch is refused. */
export const acceptingWebhookQueue: WebhookQueueBinding = {
  send: () => Promise.resolve(),
  sendBatch: () => Promise.resolve()
}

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
export function completeExport(
  storage: ExportStorage,
  exportId: string,
  archive: Uint8Array
) {
  return inWorkspace(
    seedWorkspaceRecord.slug,
    Effect.flatMap(WorkspaceExports, (exports) =>
      exports.complete({ exportId, workspaceId: seedWorkspaceRecord.id, archive })
    ),
    undefined,
    { workspaceExports: storage }
  ).pipe(Effect.tap((completed) => Effect.sync(() => expect(completed).toBe(true))))
}

/** A downloadable Seed Workspace export for the calling case alone. */
export const readyExport = Effect.fn('ApiTest.readyExport')(function* (
  storage: ExportStorage,
  archive: Uint8Array
) {
  const requested = yield* inWorkspace(
    seedWorkspaceRecord.slug,
    Effect.flatMap(WorkspaceExports, (exports) => exports.request),
    undefined,
    { workspaceExports: storage }
  )
  yield* completeExport(storage, requested.id, archive)
  return requested.id
})

const toolEnvelope = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optional(Schema.Boolean),
    content: Schema.Array(
      Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })
    ),
    structuredContent: Schema.optional(Schema.Json)
  })
})

export function callMcpTool(
  client: ReturnType<typeof mcpClient>,
  name: string,
  args: Schema.Json = {}
) {
  return Effect.promise(() => client.rpc('tools/call', { name, arguments: args })).pipe(
    Effect.flatMap((response) => jsonBody(response, toolEnvelope)),
    Effect.map((body) => body.result)
  )
}

export const signedMcpServer = Effect.gen(function* () {
  const DB = yield* TestD1
  const issuer = 'https://issuer.test/api/auth'
  const audience = 'https://api.test/mcp'
  const keys = yield* Effect.promise(() => generateKeyPair('EdDSA'))
  const jwk = yield* Effect.promise(() => exportJWK(keys.publicKey))
  const verifier = Layer.succeed(OAuthTokenVerifier)(
    makeOAuthTokenVerifier({ issuer, audience }, createLocalJWKSet({ keys: [jwk] }))
  )
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        mcpProtocolLayer({ DB }).pipe(
          Layer.provide(
            Layer.mergeAll(
              selectCapabilitiesLayer({ DB }),
              verifier,
              Layer.succeed(RateLimiter)({ take: () => Effect.succeed(true) })
            )
          )
        ),
        { disableLogger: true }
      )
    ),
    (active) => Effect.promise(() => active.dispose())
  )
  return { issuer, audience, privateKey: keys.privateKey, handler: server.handler }
})

const decodeJsonObject = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.JsonObject)
)

const protocolBearer = SEED_API_TOKEN
const protocolAuthority = McpServer.middleware<{ provides: CurrentMcpRequest }>()(
  Effect.gen(function* () {
    const caller = yield* verifyMcpCredential(protocolBearer)
    return (effect) =>
      Effect.provideService(effect, CurrentMcpRequest, {
        caller,
        origin: 'https://api.test',
        rateKey: 'mcp-protocol-test',
        bearer: protocolBearer
      })
  })
)

/** Real registrations over JSON-RPC, with a fixed verified admin-token caller.
 * HTTP authentication, sessions and tenant isolation stay in transport tests.
 */
export const mcpProtocolClient = Effect.gen(function* () {
  const DB = yield* TestD1
  return yield* McpTest.makeClient(
    mcpRegistrations({ DB }).pipe(Layer.provide(protocolAuthority.layer)),
    { protocols: [McpProtocol.v2025_11_25] }
  ).pipe(
    Effect.provide([
      selectCapabilitiesLayer({ DB }),
      makeOAuthTokenVerifierLayer({}),
      Layer.succeed(RateLimiter, { take: () => Effect.succeed(true) })
    ])
  )
})

/** Decode one JSON-RPC response, allowing SSE notifications before it. */
export function jsonBody<S extends Schema.Top>(response: Response, schema: S) {
  return Effect.gen(function* () {
    const text = yield* Effect.promise(() => response.text())
    if (!response.headers.get('content-type')?.includes('text/event-stream')) {
      return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text)
    }
    const responses = yield* Stream.make(text).pipe(
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.mapEffect((event) => decodeJsonObject(event.data)),
      Stream.filter(
        (message) => 'id' in message && ('result' in message || 'error' in message)
      ),
      Stream.runCollect
    )
    expect(responses).toHaveLength(1)
    return yield* Schema.decodeEffect(schema)(responses[0])
  })
}

/**
 * The streamable-HTTP MCP session a stock client opens against the worker:
 * one `initialize` exchange (which mints the `mcp-session-id` the transport
 * requires on every later request), then JSON-RPC request/response over
 * per-request POSTs carrying the session and protocol-version headers. Plain
 * promise chains, not Effect: this is wire driving, not behavior under test.
 */
export function mcpClient(
  handler: WebHandler,
  authorization: string,
  origin = 'https://api.test'
) {
  let nextId = 0
  let sessionId: string | undefined

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the client writes raw JSON-RPC envelopes; it is the wire format's encoder, and the server under test is the decoder
  function sendRpc(method: string, payload: unknown): Promise<Response> {
    const headers = new Headers({
      authorization,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream'
    })
    if (sessionId !== undefined) {
      headers.set('mcp-session-id', sessionId)
      headers.set('mcp-protocol-version', '2025-11-25')
    }
    return handler(
      new Request(`${origin}/mcp`, {
        method: 'POST',
        headers,
        // oxlint-disable-next-line effect/noGlobals -- the client is the wire format's encoder
        body: JSON.stringify(payload)
      })
    )
  }

  return {
    initialize() {
      nextId += 1
      return sendRpc('initialize', {
        jsonrpc: '2.0',
        id: nextId,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' }
        }
      }).then((response) => {
        const issued = response.headers.get('mcp-session-id')
        if (response.status !== 200 || issued === null) {
          // oxlint-disable-next-line effect/noThrowStatement, effect/noNewError -- a failed initialize fails the test through the promise rejection; there is no caller left to model an error channel for
          throw new Error(
            `initialize failed: ${response.status} ${issued ?? 'no session id'}`
          )
        }
        sessionId = issued
        return { sessionId: issued }
      })
    },
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- raw JSON-RPC params, encoded onto the wire one line below
    rpc(method: string, params?: unknown) {
      nextId += 1
      if (params === undefined) {
        return sendRpc(method, { jsonrpc: '2.0', id: nextId, method })
      }
      return sendRpc(method, { jsonrpc: '2.0', id: nextId, method, params })
    },
    notify(method: string) {
      return sendRpc(method, { jsonrpc: '2.0', method })
    }
  }
}
