import { gzipSync } from 'node:zlib'
import {
  UserId,
  WebhookDeliveryId,
  WebhookEndpointId,
  WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { RateLimiter } from '@b2b-saas-starter/api'
import { McpClientConnections } from '@b2b-saas-starter/capabilities/developer-platform/mcp-client-connections'
import {
  StrongAuthentication,
  StrongAuthenticationRequired
} from '@b2b-saas-starter/capabilities/governance/strong-authentication'
import { WebhookPublisher } from '@b2b-saas-starter/capabilities/developer-platform/webhook-publisher'
import { LiveWebhookEndpoints } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints.live'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import {
  LIVE_SUITE_TIMEOUT,
  TestD1
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { SeedWorkspaceDatabase } from '@b2b-saas-starter/capabilities/testing/seed-workspace'
import { layerFromD1 } from '@b2b-saas-starter/db/service'
import { scopedMcpDiscovery } from './mcp-discovery.ts'
import {
  CapabilityUnavailable,
  orUnavailable
} from '@b2b-saas-starter/failure/capability'
import { SEED_API_TOKEN } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { WideEventLoggerLive, withHttpInvocation } from '@b2b-saas-starter/logger'
import { vi } from 'vite-plus/test'
import { expect, layer } from '@effect/vitest'
import { Effect, Layer, Logger, Schema, Result } from 'effect'
import { HttpRouter, HttpServerRequest } from 'effect/http'
import { mcpProtocolLayer } from './mcp.ts'
import { authorizeMcpOperation, type McpCaller } from './mcp-caller.ts'
import { webRequest } from './request-guards.ts'
import { WorkspaceContext } from '@b2b-saas-starter/capabilities/workspace-context'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import { OAuthTokenVerifier } from './oauth-access-token.ts'
import {
  acceptingWebhookQueue,
  exportStorage,
  jsonBody,
  mcpClient,
  callMcpTool as call,
  readyExport,
  seededWebHandler
} from './test-utils.ts'

const decodeTelemetry = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
)

const storage = exportStorage()
const archive = new Uint8Array(gzipSync('workspace export'))

/** The MCP protocol behind the API's wide-event middleware, with a substituted publisher. */
const observedMcpServer = Effect.fn('ApiTest.observedMcpServer')(function* (
  publisher: Layer.Layer<WebhookPublisher>,
  overrides: Layer.Layer<WorkspaceSuspensionService> | Layer.Layer<never> = Layer.empty
) {
  const DB = yield* TestD1
  const capabilities = selectCapabilitiesLayer({ DB })
  // A layer build memoizes by reference: without `fresh` this would reuse the
  // adapter `capabilities` already built around the unconfigured publisher.
  const webhooks = Layer.fresh(LiveWebhookEndpoints).pipe(
    Layer.provide(publisher),
    Layer.provide(capabilities),
    Layer.provide(layerFromD1(DB))
  )
  const observation = HttpRouter.middleware(
    (effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        return yield* withHttpInvocation(
          {
            service: 'api',
            event: 'api.request',
            request: webRequest(request),
            env: {}
          },
          effect
        )
      }).pipe(Effect.provide(WideEventLoggerLive)),
    { global: true }
  )
  return HttpRouter.toWebHandler(
    Layer.mergeAll(
      mcpProtocolLayer({ DB }).pipe(
        Layer.provide(
          Layer.mergeAll(
            capabilities,
            webhooks,
            overrides,
            Layer.succeed(RateLimiter)({ take: () => Effect.succeed(true) }),
            Layer.succeed(OAuthTokenVerifier)({
              verify: () => Effect.die('unexpected OAuth')
            })
          )
        )
      ),
      observation
    ),
    { disableLogger: true }
  )
})

const decodeAudit = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          eventType: Schema.String,
          actorType: Schema.String,
          actor: Schema.String
        })
      )
    })
  )
)

const clientId = 'https://client.example/metadata.json'

function visibleTools(client: ReturnType<typeof mcpClient>) {
  return Effect.promise(() => client.rpc('tools/list')).pipe(
    Effect.flatMap((response) =>
      jsonBody(
        response,
        Schema.Struct({
          result: Schema.Struct({
            tools: Schema.Array(Schema.Struct({ name: Schema.String }))
          })
        })
      )
    ),
    Effect.map((body) => body.result.tools.map((tool) => tool.name))
  )
}

/** Real protocol and authorization, with an issuer and mutable consent fixture. */
const encodeTelemetry = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown))

const authorityHarness = Effect.fn('ApiTest.authorityHarness')(function* () {
  const DB = yield* TestD1
  const telemetry: Array<string> = []
  const logger = Logger.layer([
    Logger.map(Logger.formatStructured, (event) => {
      telemetry.push(encodeTelemetry(event))
    })
  ])
  let userId = UserId.make('usr_demo')
  let workspaceId = WorkspaceId.make('wrk_starter')
  let scopes = ['mcp:read', 'mcp:write']
  let granted = true
  let grantedScopes = ['mcp:read', 'mcp:write']
  let consentBinding = 'consent:0'
  let grantBinding = 'consent:0'
  let sessionId: string | undefined = 'session-test'
  let qualified = true
  let recent = true
  const grants = Layer.succeed(McpClientConnections)({
    getGrant: () =>
      Effect.sync(() => {
        if (!granted) {
          return null
        }
        return { binding: grantBinding, scopes: grantedScopes }
      }).pipe(Effect.tap(() => Effect.log('grant resolved in invocation'))),
    describeClient: () => Effect.succeed(null),
    listForUser: () => Effect.die('unexpected consent list'),
    recordGrant: () => Effect.die('unexpected grant recording'),
    revoke: () => Effect.die('unexpected grant revocation')
  })
  const issuer = Layer.succeed(OAuthTokenVerifier)({
    verify: () =>
      Effect.sync(() => ({
        userId,
        workspaceId,
        workspaceSlug: 'starter-lab',
        workspaceRole: 'owner',
        scopes,
        clientId,
        consentBinding,
        sessionId
      }))
  })
  const assurance = Layer.succeed(StrongAuthentication)({
    status: () =>
      Effect.succeed({
        qualified: true,
        recent: true,
        recovering: false,
        hasFactors: true,
        passwordVerified: true
      }),
    requireRecent: () => {
      if (recent) {
        return Effect.void
      }
      return Effect.fail(new StrongAuthenticationRequired())
    },
    require: () => {
      if (qualified) {
        return Effect.void
      }
      return Effect.fail(new StrongAuthenticationRequired())
    }
  })
  const limiter = Layer.succeed(RateLimiter)({ take: () => Effect.succeed(true) })
  const capabilities = selectCapabilitiesLayer({
    DB,
    WEBHOOK_QUEUE: acceptingWebhookQueue,
    ...storage.env
  })
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        mcpProtocolLayer({ DB }).pipe(
          Layer.provide(
            Layer.mergeAll(capabilities, grants, issuer, limiter, assurance)
          ),
          HttpRouter.provideRequest(logger)
        ),
        { disableLogger: true }
      )
    ),
    (active) => Effect.promise(() => active.dispose())
  )
  return {
    handler: server.handler,
    telemetry,
    setUser: (id: UserId) => {
      userId = id
    },
    setWorkspace: (id: WorkspaceId) => {
      workspaceId = id
    },
    setScopes: (value: Array<string>) => {
      scopes = value
    },
    revoke: () => {
      granted = false
    },
    reduceGrant: () => {
      grantedScopes = ['mcp:read']
      grantBinding = 'consent:1'
    },
    restoreGrant: () => {
      grantedScopes = ['mcp:read', 'mcp:write']
      grantBinding = 'consent:2'
    },
    reconsent: () => {
      granted = true
      grantBinding = 'new-consent:0'
    },
    oldCredential: () => {
      consentBinding = 'old-consent:0'
    },
    clearSession: () => {
      sessionId = undefined
    },
    expireRecent: () => {
      recent = false
    },
    staleAssurance: () => {
      qualified = false
    }
  }
})

const decodeCreated = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.String, token: Schema.String }))
)
const decodeRotated = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ signingSecret: Schema.String }))
)
const decodeLink = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String }))
)

// Exports expire against the wall clock the worker handler reads.
layer(SeedWorkspaceDatabase, {
  timeout: LIVE_SUITE_TIMEOUT,
  excludeTestServices: true
})('MCP write authority', (it) => {
  it.effect('REST discovery propagates a suspension lookup outage', () =>
    Effect.gen(function* () {
      const DB = yield* TestD1
      const outage = new CapabilityUnavailable({
        capability: 'suspension',
        reason: 'private'
      })
      const result = yield* scopedMcpDiscovery(
        { DB },
        {
          kind: 'token',
          token: {
            id: 'api-test',
            workspaceSlug: 'starter-lab',
            workspaceId: WorkspaceId.make('wrk_starter'),
            scopes: ['admin']
          }
        }
      ).pipe(
        Effect.provide(
          Layer.merge(
            selectCapabilitiesLayer({ DB }),
            Layer.mock(WorkspaceSuspensionService, {
              requireAllowed: () => Effect.fail(outage)
            })
          )
        ),
        Effect.result
      )
      expect(result).toEqual(Result.fail(outage))
    })
  )
  for (const mode of ['unavailable', 'defect']) {
    it.effect(`resource reads record a safe summary of the ${mode} failure`, () =>
      Effect.gen(function* () {
        const server = yield* observedMcpServer(
          Layer.mock(WebhookPublisher, {}),
          Layer.mock(WorkspaceSuspensionService, {
            requireAllowed: () => {
              if (mode === 'defect') {
                return Effect.die(new TypeError('private detail'))
              }
              return Effect.fail(
                new CapabilityUnavailable({
                  capability: 'suspension',
                  reason: 'private detail'
                })
              )
            }
          })
        )
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const info = vi.spyOn(console, 'log').mockImplementation(() => {})
        try {
          const client = mcpClient(server.handler, `Bearer ${SEED_API_TOKEN}`)
          yield* Effect.promise(() => client.initialize())
          function logged() {
            const calls = [...info.mock.calls, ...error.mock.calls]
            expect(calls).toHaveLength(1)
            const line = String(calls[0]?.[0])
            expect(line).not.toContain('private detail')
            return decodeTelemetry(line)
          }
          info.mockClear()
          if (mode === 'unavailable') {
            expect(yield* visibleTools(client)).toEqual([])
            expect(logged()).toMatchObject({
              annotations: { errorTag: 'CapabilityUnavailable' }
            })
            info.mockClear()
            error.mockClear()
          }
          const response = yield* Effect.promise(() =>
            client.rpc('resources/read', { uri: 'workspace://overview' })
          )
          const body = yield* jsonBody(response, Schema.JsonObject)
          expect(body.error).toMatchObject({ code: -32_603 })
          expect(encodeTelemetry(body)).not.toContain('private detail')
          if (mode === 'defect') {
            expect(logged()).toMatchObject({
              annotations: {
                errorKind: 'defect',
                errorSummary: expect.stringContaining('TypeError')
              }
            })
          } else {
            expect(logged()).toMatchObject({
              annotations: { errorTag: 'CapabilityUnavailable' }
            })
          }
        } finally {
          yield* Effect.promise(() => server.dispose())
          error.mockRestore()
          info.mockRestore()
        }
      })
    )
  }
  it.effect(
    'names the narrowed failure behind an MCP tool error on the wide event',
    () =>
      Effect.gen(function* () {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const info = vi.spyOn(console, 'log').mockImplementation(() => {})
        const server = yield* observedMcpServer(
          Layer.succeed(WebhookPublisher)({
            publish: () => Effect.void,
            publishForWorkspace: () => Effect.void,
            enqueue: () =>
              Effect.fail({ _tag: 'SqlError' }).pipe(orUnavailable('webhook-publisher'))
          })
        )
        try {
          const client = mcpClient(server.handler, `Bearer ${SEED_API_TOKEN}`)
          yield* Effect.promise(() => client.initialize())
          info.mockClear()
          const response = yield* call(client, 'send_webhook_test_event', {
            endpointId: WebhookEndpointId.make('wh_release')
          })
          expect(response.isError).toBe(true)
          const lines = [...info.mock.calls, ...error.mock.calls].map((args) =>
            decodeTelemetry(String(args[0]))
          )
          expect(lines).toHaveLength(1)
          expect(lines[0]).toMatchObject({
            annotations: { errorTag: 'CapabilityUnavailable', causeTag: 'SqlError' }
          })
        } finally {
          yield* Effect.promise(() => server.dispose())
          info.mockRestore()
          error.mockRestore()
        }
      })
  )

  it.effect(
    'reports a mutation defect once while preserving the MCP tool-error response',
    () =>
      Effect.gen(function* () {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {})
        const info = vi.spyOn(console, 'log').mockImplementation(() => {})
        const publisher = Layer.succeed(WebhookPublisher)({
          publish: () => Effect.void,
          publishForWorkspace: () => Effect.void,
          enqueue: () => Effect.die(new TypeError('private-provider-payload'))
        })
        const server = yield* observedMcpServer(publisher)
        try {
          const client = mcpClient(server.handler, `Bearer ${SEED_API_TOKEN}`)
          yield* Effect.promise(() => client.initialize())
          info.mockClear()
          const response = yield* call(client, 'send_webhook_test_event', {
            endpointId: WebhookEndpointId.make('wh_release')
          })
          expect(response.isError).toBe(true)
          expect(info).not.toHaveBeenCalled()
          expect(error).toHaveBeenCalledTimes(1)
          const serialized = String(error.mock.calls[0]?.[0])
          expect(decodeTelemetry(serialized)).toMatchObject({
            annotations: {
              statusCode: 200,
              status: 'error',
              errorKind: 'defect',
              errorSummary: expect.stringContaining('TypeError')
            }
          })
          expect(serialized).not.toContain('private-provider-payload')
        } finally {
          yield* Effect.promise(() => server.dispose())
          info.mockRestore()
          error.mockRestore()
        }
      })
  )

  it.effect('OAuth privileged calls fail without current session-bound assurance', () =>
    Effect.gen(function* () {
      const harness = yield* authorityHarness()
      const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
      yield* Effect.promise(() => oauth.initialize())
      harness.clearSession()
      expect(yield* visibleTools(oauth)).toEqual([])
      expect(
        (yield* call(oauth, 'create_api_token', {
          name: 'missing session',
          scopes: ['read']
        })).isError
      ).toBe(true)
    })
  )
  it.effect(
    'OAuth qualified access fails with stale proof despite a live session',
    () =>
      Effect.gen(function* () {
        const harness = yield* authorityHarness()
        const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
        yield* Effect.promise(() => oauth.initialize())
        expect(yield* visibleTools(oauth)).toContain('create_api_token')
        harness.staleAssurance()
        expect(yield* visibleTools(oauth)).toEqual([])
        expect(
          (yield* call(oauth, 'create_api_token', {
            name: 'stale assurance',
            scopes: ['read']
          })).isError
        ).toBe(true)
      })
  )

  it.effect(
    'OAuth sensitive writes require recent proof while reads retain privileged access',
    () =>
      Effect.gen(function* () {
        const harness = yield* authorityHarness()
        const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
        yield* Effect.promise(() => oauth.initialize())
        harness.expireRecent()
        expect(yield* visibleTools(oauth)).not.toContain('create_api_token')
        expect(yield* visibleTools(oauth)).toContain('list_api_tokens')
        const denied = yield* call(oauth, 'create_api_token', {
          name: 'must not exist',
          scopes: ['read']
        })
        expect(denied.isError).toBe(true)
        const listed = yield* call(oauth, 'list_api_tokens', {})
        expect(listed.isError).not.toBe(true)
        // oxlint-disable-next-line effect/noGlobals -- inspect the complete protocol result for leaked mutation output
        expect(JSON.stringify(listed)).not.toContain('must not exist')
      })
  )

  it.effect(
    'MCP authorization checks system admins even with a member workspace role',
    () =>
      Effect.gen(function* () {
        const caller: McpCaller = {
          kind: 'oauth',
          token: {
            userId: UserId.make('usr_system_member'),
            workspaceId: WorkspaceId.make('wrk_starter'),
            workspaceSlug: 'starter-lab',
            workspaceRole: 'member',
            scopes: ['mcp:read'],
            clientId,
            consentBinding: 'binding:current',
            sessionId: 'session:current'
          }
        }
        const callerUserId = UserId.make('usr_system_member')
        const connections = Layer.succeed(McpClientConnections)({
          getGrant: () =>
            Effect.succeed({ binding: 'binding:current', scopes: ['mcp:read'] }),
          describeClient: () => Effect.succeed(null),
          listForUser: () => Effect.succeed([]),
          recordGrant: () => Effect.void,
          revoke: () => Effect.succeed(false)
        })
        const suspension = Layer.succeed(WorkspaceSuspensionService)({
          list: Effect.succeed([]),
          get: () => Effect.die('unused'),
          requireAllowed: () => Effect.void,
          transition: () => Effect.die('unused')
        })
        function context(systemRole: 'admin' | 'user') {
          return Layer.succeed(WorkspaceContext)({
            workspace: {
              id: WorkspaceId.make('wrk_starter'),
              slug: 'starter-lab',
              name: 'Starter',
              planId: 'starter'
            },
            actor: { userId: callerUserId, role: 'member', systemRole, banned: false },
            actorType: 'user'
          })
        }
        const weakAssurance = Layer.succeed(StrongAuthentication)({
          status: () =>
            Effect.succeed({
              qualified: false,
              recent: false,
              recovering: false,
              hasFactors: true,
              passwordVerified: false
            }),
          requireRecent: () => Effect.fail(new StrongAuthenticationRequired()),
          require: () => Effect.fail(new StrongAuthenticationRequired())
        })
        function authorize(systemRole: 'admin' | 'user') {
          return authorizeMcpOperation(
            caller,
            { notification: ['read'] },
            'mcp:read'
          ).pipe(
            Effect.result,
            Effect.provide(
              Layer.mergeAll(
                context(systemRole),
                connections,
                suspension,
                weakAssurance
              )
            )
          )
        }
        const denied = yield* authorize('admin')
        expect(Result.isFailure(denied)).toBe(true)
        if (Result.isFailure(denied)) {
          expect(denied.failure._tag).toBe('StrongAuthenticationRequired')
        }
        const member = yield* authorize('user')
        expect(member._tag).toBe('Success')
      })
  )

  it.effect('OAuth writes require a write grant', () =>
    Effect.gen(function* () {
      const harness = yield* authorityHarness()
      const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
      yield* Effect.promise(() => oauth.initialize())
      harness.setScopes(['mcp:read'])
      expect(yield* visibleTools(oauth)).toContain('get_workspace_overview')
      expect(yield* visibleTools(oauth)).not.toContain('create_webhook')
      const before = yield* call(oauth, 'list_audit_events')
      expect(
        (yield* call(oauth, 'create_api_token', { name: 'denied', scopes: ['read'] }))
          .isError
      ).toBe(true)
      expect(yield* call(oauth, 'list_audit_events')).toEqual(before)
    })
  )

  it.effect('OAuth token minting and replacement cannot exceed the current role', () =>
    Effect.gen(function* () {
      const harness = yield* authorityHarness()
      const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
      yield* Effect.promise(() => oauth.initialize())
      const source = yield* call(oauth, 'create_api_token', {
        name: 'replacement source',
        scopes: ['admin', 'read']
      })
      const sourceToken = yield* decodeCreated(source.content[0]?.text)
      harness.setUser(UserId.make('usr_ops'))
      const beforeReplacement = yield* call(oauth, 'list_audit_events')
      expect(
        (yield* call(oauth, 'replace_api_token', {
          tokenId: sourceToken.id,
          scopes: ['admin'],
          overlapSeconds: 0
        })).isError
      ).toBe(true)
      expect(yield* call(oauth, 'list_audit_events')).toEqual(beforeReplacement)
      expect(
        (yield* call(oauth, 'replace_api_token', {
          tokenId: sourceToken.id,
          scopes: ['read'],
          overlapSeconds: 0
        })).isError
      ).not.toBe(true)
      expect(
        (yield* call(oauth, 'create_api_token', {
          name: 'escalation',
          scopes: ['admin']
        })).isError
      ).toBe(true)
      expect((yield* call(oauth, 'request_workspace_export')).isError).toBe(true)
      expect(
        (yield* call(oauth, 'create_api_token', {
          name: 'permitted',
          scopes: ['write']
        })).isError
      ).not.toBe(true)
    })
  )

  it.effect('OAuth writes follow the current role, membership and Workspace', () =>
    Effect.gen(function* () {
      const harness = yield* authorityHarness()
      const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
      yield* Effect.promise(() => oauth.initialize())
      harness.setUser(UserId.make('usr_dev'))
      expect(yield* visibleTools(oauth)).not.toContain('delete_webhook')
      expect(
        (yield* call(oauth, 'delete_webhook', {
          endpointId: WebhookEndpointId.make('wh_release')
        })).isError
      ).toBe(true)
      harness.setUser(UserId.make('removed-user'))
      expect(yield* visibleTools(oauth)).toEqual([])
      expect(
        (yield* call(oauth, 'delete_webhook', {
          endpointId: WebhookEndpointId.make('wh_release')
        })).content[0]?.text
      ).toBe('workspace not found')
      harness.setUser(UserId.make('usr_demo'))
      harness.setWorkspace(WorkspaceId.make('foreign-workspace'))
      expect(yield* visibleTools(oauth)).toEqual([])
      expect(
        (yield* call(oauth, 'delete_webhook', {
          endpointId: WebhookEndpointId.make('wh_release')
        })).isError
      ).toBe(true)
    })
  )

  for (const revoke of [
    'revoke',
    'reduceGrant',
    'oldCredential'
  ] satisfies ReadonlyArray<'revoke' | 'reduceGrant' | 'oldCredential'>) {
    it.effect(
      `OAuth ${revoke} is resolved on the next invocation of the same session`,
      () =>
        Effect.gen(function* () {
          const harness = yield* authorityHarness()
          const client = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
          yield* Effect.promise(() => client.initialize())
          expect(
            (yield* call(client, 'create_api_token', {
              name: 'first',
              scopes: ['read']
            })).isError
          ).not.toBe(true)
          const observer = mcpClient(harness.handler, `Bearer ${SEED_API_TOKEN}`)
          yield* Effect.promise(() => observer.initialize())
          const before = yield* call(observer, 'list_audit_events')
          harness[revoke]()
          expect(yield* visibleTools(client)).toEqual([])
          const resources = yield* Effect.promise(() =>
            client.rpc('resources/list')
          ).pipe(
            Effect.flatMap((response) =>
              jsonBody(
                response,
                Schema.Struct({
                  result: Schema.Struct({ resources: Schema.Array(Schema.Unknown) })
                })
              )
            )
          )
          expect(resources.result.resources).toEqual([])
          expect(
            (yield* call(client, 'delete_webhook', {
              endpointId: WebhookEndpointId.make('wh_release')
            })).isError
          ).toBe(true)
          expect((yield* call(client, 'list_audit_events')).isError).toBe(true)
          expect(yield* call(observer, 'list_audit_events')).toEqual(before)
        })
    )
  }

  it.effect(
    'API token and OAuth writes record truthful actor provenance without secret telemetry',
    () =>
      Effect.gen(function* () {
        const harness = yield* authorityHarness()
        const oauth = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
        const apiToken = mcpClient(harness.handler, `Bearer ${SEED_API_TOKEN}`)
        yield* Effect.promise(() => oauth.initialize())
        yield* Effect.promise(() => apiToken.initialize())
        for (const client of [oauth, apiToken]) {
          expect(
            (yield* call(client, 'create_api_token', {
              name: 'attribution',
              scopes: ['read']
            })).isError
          ).not.toBe(true)
        }
        const audit = yield* call(oauth, 'list_audit_events')
        const page = yield* decodeAudit(audit.content[0]?.text)
        const created = page.items
          .filter((event) => event.eventType === 'api_token.created')
          .slice(0, 2)
        expect(created).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ actorType: 'user', actor: 'Demo Admin' }),
            expect.objectContaining({ actorType: 'api_token', actor: 'system' })
          ])
        )
      })
  )

  it.effect(
    'failed queue writes retain one pending row and are never retried or reported as queued',
    () =>
      Effect.gen(function* () {
        let attempts = 0
        const DB = yield* TestD1
        const pendingDeliveries = Effect.promise(() =>
          DB.prepare(
            `SELECT id FROM webhook_deliveries WHERE endpoint_id='wh_release' AND status='pending'`
          ).all()
        ).pipe(Effect.map((rows) => rows.results.length))
        const handler = yield* seededWebHandler({
          WEBHOOK_QUEUE: {
            send: () => {
              attempts += 1
              return Promise.reject('send acknowledgement lost')
            },
            sendBatch: () => Promise.resolve()
          }
        })
        const client = mcpClient(handler, `Bearer ${SEED_API_TOKEN}`)
        yield* Effect.promise(() => client.initialize())
        const pendingBefore = yield* pendingDeliveries
        for (const [name, args] of [
          [
            'send_webhook_test_event',
            { endpointId: WebhookEndpointId.make('wh_release') }
          ],
          [
            'replay_webhook_delivery',
            { deliveryId: WebhookDeliveryId.make('whd_seed_failed') }
          ]
        ] satisfies ReadonlyArray<[string, Schema.Json]>) {
          const failure = yield* call(client, name, args)
          expect(failure.isError).toBe(true)
          expect(failure.content[0]?.text).toContain(
            'pending delivery may have been saved'
          )
        }
        expect(attempts).toBe(2)
        expect(yield* pendingDeliveries).toBe(pendingBefore + 2)
        const deliveries = yield* call(client, 'list_webhook_deliveries', {
          endpointId: WebhookEndpointId.make('wh_release')
        })
        expect(deliveries.content[0]?.text).toContain('pending')
      })
  )

  it.effect('one-time secrets and signed URLs never enter invocation telemetry', () =>
    Effect.gen(function* () {
      const harness = yield* authorityHarness()
      const client = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
      yield* Effect.promise(() => client.initialize())
      const created = yield* call(client, 'create_api_token', {
        name: 'telemetry test',
        scopes: ['read']
      })
      const rotated = yield* call(client, 'rotate_webhook_secret', {
        endpointId: WebhookEndpointId.make('wh_release')
      })
      const exportId = yield* readyExport(storage, archive)
      const link = yield* call(client, 'get_workspace_export_download_link', {
        exportId
      })
      const token = yield* decodeCreated(created.content[0]?.text)
      const replaced = yield* call(client, 'replace_api_token', {
        tokenId: token.id,
        scopes: ['read'],
        overlapSeconds: 0
      })
      expect(replaced.isError).not.toBe(true)
      const replacement = yield* decodeCreated(replaced.content[0]?.text)
      const secret = yield* decodeRotated(rotated.content[0]?.text)
      // The tool result is the one-time reveal: plaintext on the wire, once.
      expect(secret.signingSecret).toMatch(/^whsec_/)
      expect(rotated.content[0]?.text.split(secret.signingSecret)).toHaveLength(2)
      const signed = yield* decodeLink(link.content[0]?.text)
      expect(harness.telemetry.length).toBeGreaterThan(0)
      const telemetry = harness.telemetry.join('\n')
      expect(telemetry).toContain('grant resolved in invocation')
      for (const value of [
        token.token,
        replacement.token,
        secret.signingSecret,
        signed.url,
        new URL(signed.url).search
      ]) {
        expect(telemetry).not.toContain(value)
      }
    })
  )

  for (const change of ['reconsent', 'restoreGrant'] satisfies ReadonlyArray<
    'reconsent' | 'restoreGrant'
  >) {
    it.effect(`OAuth ${change} cannot revive a previously issued credential`, () =>
      Effect.gen(function* () {
        const harness = yield* authorityHarness()
        const client = mcpClient(harness.handler, 'Bearer signed.oauth.jwt')
        yield* Effect.promise(() => client.initialize())
        const endpointId = WebhookEndpointId.make('wh_release')
        expect(
          (yield* call(client, 'rotate_webhook_secret', { endpointId })).isError
        ).not.toBe(true)
        if (change === 'reconsent') {
          harness.revoke()
          harness.reconsent()
        } else {
          harness.reduceGrant()
          harness.restoreGrant()
        }
        const denial = yield* call(client, 'delete_webhook', { endpointId })
        expect(denial.isError).toBe(true)
        expect(denial.content[0]?.text).toBe('denied: insufficient_permission')
      })
    )
  }
})
