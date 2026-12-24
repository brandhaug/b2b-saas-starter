import { databaseIsReady } from '@b2b-saas-starter/db/service'
import { isMaintenanceMode } from '@b2b-saas-starter/env/server'
import {
  annotateWideEventCause,
  annotateWideEvent,
  WideEventLoggerLive,
  withHttpInvocation
} from '@b2b-saas-starter/logger'
import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { RateLimiter, StarterApi } from '@b2b-saas-starter/api'
import { selectAssistantLayer } from '@b2b-saas-starter/ai'
import { apiFallbackLimits, apiRateLimitBindingNames } from '@b2b-saas-starter/infra'
import { makeRateLimiter } from '@b2b-saas-starter/rate-limit'
import { Cause, ErrorReporter, FileSystem, Layer, Path, Effect, Scope } from 'effect'
import {
  Etag,
  HttpPlatform,
  HttpRouter,
  type HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
  HttpServerRespondable
} from 'effect/http'
import {
  HttpApiBuilder,
  HttpApiScalar,
  HttpApiMiddleware,
  HttpApiError
} from 'effect/http-api'
import { starterEnv, type ApiEnv } from './env.ts'
import {
  apiTokenGroup,
  assistantGroup,
  healthGroup,
  mcpGroup,
  webhookGroup,
  // #region feature:workspace-exports
  workspaceExportGroup,
  // #endregion feature:workspace-exports
  workspaceGroup
} from './handlers.ts'
// #region feature:workspace-exports
import { exportDownloadLayer } from './export-download.ts'
// #endregion feature:workspace-exports
import { annotateRequestFailure, bearerAuth, webRequest } from './request-guards.ts'
import { mcpProtocolLayer } from './mcp.ts'
import {
  makeOAuthTokenVerifierLayer,
  oauthResourceConfig,
  protectedResourceMetadata
} from './oauth-access-token.ts'

import { assistantConversationsGroup } from './assistant-conversation-handlers.ts'
import { assistantBearerAuth } from './assistant-conversation-guards.ts'
import {
  makeAssistantOAuthTokenVerifierLayer,
  assistantOAuthResourceConfig,
  assistantProtectedResourceMetadata
} from './assistant-oauth-access-token.ts'

/**
 * The rate-limit mechanism behind the contract's `RateLimiter` service: the
 * binding names and fallback limits come from `@b2b-saas-starter/infra` — the
 * same records Alchemy uses for bindings, so this wiring owns only dispatch; the mechanism
 * itself (dispatch, in-memory fallback, degraded-mode telemetry, clientKey)
 * lives in the shared package.
 */
function makeRateLimiterLayer(env: ApiEnv): Layer.Layer<RateLimiter> {
  return Layer.succeed(RateLimiter)(
    makeRateLimiter({
      binding: (bucket) => env[apiRateLimitBindingNames[bucket]],
      fallbackLimits: apiFallbackLimits
    })
  )
}

// Web-standard platform with no filesystem. HttpApiBuilder requires HttpPlatform
// + FileSystem + Path + Etag for file/multipart responses we never emit; the
// no-op FileSystem and posix Path keep the dependency satisfied on Workers,
// which have no Node runtime.
const PlatformLive = Layer.mergeAll(
  Path.layer,
  Etag.layer,
  FileSystem.layerNoop({}),
  HttpPlatform.layer.pipe(Layer.provide(FileSystem.layerNoop({})))
)

function requestObservation(env: ApiEnv) {
  return HttpRouter.middleware<{
    provides: Scope.Scope
    handles: HttpServerError.HttpServerError
  }>()(
    (effect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const requestScope = yield* Scope.Scope
        return yield* withHttpInvocation(
          {
            service: 'api',
            event: 'api.request',
            request: webRequest(request),
            env
          },
          effect.pipe(
            // Streaming responses retain the HTTP scope after the canonical
            // completion and its exporters close. MCP transfers this scope.
            Effect.provideService(Scope.Scope, requestScope),
            Effect.catchTag('HttpServerError', (error) =>
              annotateRequestFailure(error).pipe(
                Effect.andThen(HttpServerRespondable.toResponse(error))
              )
            ),
            Effect.catchDefect((defect) =>
              // oxlint-disable-next-line eslint/no-restricted-properties -- preserve an existing defect for sanitized diagnostics; no typed failure is converted
              annotateWideEventCause(Cause.die(defect)).pipe(
                Effect.andThen(
                  HttpServerRespondable.toResponse(
                    new HttpApiError.InternalServerErrorProblem()
                  )
                )
              )
            )
          )
        )
      }).pipe(Effect.provide(WideEventLoggerLive)),
    { global: true }
  )
}

const routeIdentity = HttpRouter.middleware((effect) =>
  Effect.gen(function* () {
    const context = yield* HttpRouter.RouteContext
    yield* annotateWideEvent({ routeTemplate: context.route.path })
    return yield* effect
  })
).layer

// The root index — a tiny machine-readable directory for clients and humans
// who curl the origin. It rides beside the contract like the MCP protocol
// route (see mcp.ts): static metadata, not a REST operation, so it never
// appears in the OpenAPI document or the permission matrix. Paths are
// relative so the index is correct on any host.
const rootIndexLayer = HttpRouter.add('GET', '/', () =>
  Effect.succeed(
    HttpServerResponse.jsonUnsafe({
      name: 'b2b-saas-starter-api',
      description:
        'Starter REST + MCP API. Workspace REST uses API tokens. Private assistant conversations require member OAuth for the assistant resource. POST /mcp accepts API tokens or MCP OAuth.',
      health: '/health',
      openapi: '/openapi.json',
      docs: '/reference',
      mcp: '/mcp',
      mcpDiscovery: '/mcp/discovery',
      oauthProtectedResource: '/.well-known/oauth-protected-resource/mcp',
      assistantConversations: '/assistant/conversations',
      assistantOAuthProtectedResource: '/.well-known/oauth-protected-resource/assistant'
    })
  )
)

/**
 * RFC 9728 Protected Resource Metadata for the MCP server, at the well-known
 * root and at the resource-path-inserted alias MCP clients try first. Static
 * like the root index, so it rides beside the contract too. With OAuth
 * unconfigured (`MCP_OAUTH_ISSUER` / `MCP_RESOURCE_URL` unset) there is no
 * authorization server to point at, and the documents are 404 — a client then
 * knows `/mcp` takes API Tokens only.
 */
function protectedResourceLayer(env: ApiEnv) {
  const config = oauthResourceConfig(env)
  function respond(): Effect.Effect<HttpServerResponse.HttpServerResponse> {
    if (config === undefined) {
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: 'oauth_not_configured' },
          { status: 404 }
        )
      )
    }
    return Effect.succeed(
      HttpServerResponse.jsonUnsafe(protectedResourceMetadata(config))
    )
  }
  return Layer.mergeAll(
    HttpRouter.add('GET', '/.well-known/oauth-protected-resource', respond),
    HttpRouter.add('GET', '/.well-known/oauth-protected-resource/mcp', respond)
  )
}

function makeApiLayer(env: ApiEnv): Layer.Layer<never, never, HttpRouter.HttpRouter> {
  const capabilities = Layer.mergeAll(
    selectCapabilitiesLayer(starterEnv(env)),
    selectAssistantLayer(env),
    makeRateLimiterLayer(env),
    // The OAuth access-token verifier for `POST /mcp` (ADR 0068): one per
    // isolate, so its cached JWKS outlives the request. Inactive when the
    // issuer env is unset.
    makeOAuthTokenVerifierLayer(env),
    makeAssistantOAuthTokenVerifierLayer(env)
  )

  const groups = Layer.mergeAll(
    healthGroup,
    workspaceGroup(env),
    apiTokenGroup(env),
    webhookGroup(env),
    // #region feature:workspace-exports
    workspaceExportGroup(env),
    // #endregion feature:workspace-exports
    assistantGroup(env),
    assistantConversationsGroup,
    mcpGroup(env)
  )

  const api = HttpApiBuilder.layer(StarterApi, { openapiPath: '/openapi.json' }).pipe(
    Layer.provide(groups),
    // The contract's bearer gate: declared in `packages/api`, implemented in
    // `request-guards.ts`, attached to every group but `health`.
    Layer.provide(bearerAuth),
    Layer.provide(assistantBearerAuth),
    Layer.provide(HttpApiMiddleware.layerProblemDetails())
  )

  return Layer.mergeAll(
    requestObservation(env),
    api,
    // The MCP protocol route rides beside the contract: same router, same
    // capability layer, but a JSON-RPC wire shape the OpenAPI document must
    // not describe. See `mcp.ts`.
    mcpProtocolLayer(env),
    // The root directory — see the comment on `rootIndexLayer`.
    rootIndexLayer,
    // #region feature:workspace-exports
    // The signed export download (ADR 0055): a public route whose credential
    // is the signature in its query string, not a bearer token, so it rides
    // beside the contract like `/mcp`. See `export-download.ts`.
    exportDownloadLayer(env),
    // #endregion feature:workspace-exports
    protectedResourceLayer(env),
    HttpRouter.add('GET', '/.well-known/oauth-protected-resource/assistant', () => {
      const config = assistantOAuthResourceConfig(env)
      if (config === undefined) {
        return Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: 'assistant_oauth_not_configured' },
            { status: 404 }
          )
        )
      }
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(assistantProtectedResourceMetadata(config))
      )
    }),
    // Readiness is intentionally outside the public API contract: it probes
    // the dependency the worker cannot serve without, while `/health` stays
    // a cheap liveness probe for uptime monitors.
    HttpRouter.add('GET', '/ready', () =>
      databaseIsReady(env.DB).pipe(
        Effect.map((available) => {
          const ready = available && !isMaintenanceMode(env.MAINTENANCE_MODE)
          if (ready) {
            return HttpServerResponse.jsonUnsafe({ status: 'ready' })
          }
          return HttpServerResponse.jsonUnsafe({ status: 'not_ready' }, { status: 503 })
        })
      )
    ),
    HttpApiScalar.layer(StarterApi, { path: '/reference' })
  ).pipe(
    HttpRouter.provideRequest(capabilities),
    Layer.provide(routeIdentity),
    // `BearerAuth` resolves its services (token registry, rate limiter) from
    // the group layers' build context rather than per request, so the same
    // `capabilities` layer value is provided here too. One value, one build:
    // the memo map `provideRequest` forks reuses what this provide already
    // constructed, so the middleware and the handlers share one instance of
    // every capability service.
    Layer.provide(capabilities),
    Layer.provide(PlatformLive),
    // Exporters live inside requestObservation; console loggers are isolate-level.
    Layer.provide(WideEventLoggerLive),
    Layer.provide(ErrorReporter.layer([]))
  )
}

export function buildWebHandler(env: ApiEnv): {
  readonly handler: (request: Request) => Promise<Response>
  readonly dispose: () => Promise<void>
} {
  return HttpRouter.toWebHandler(makeApiLayer(env), { disableLogger: true })
}

let cached: ((request: Request) => Promise<Response>) | undefined
export function getWebHandler(env: ApiEnv): (request: Request) => Promise<Response> {
  if (!cached) {
    cached = buildWebHandler(env).handler
  }
  return cached
}
