// #region feature:exports
import { gzipSync } from 'node:zlib'
// #endregion feature:exports
import {
  ApiTokenId,
  WebhookDeliveryId,
  WebhookEndpointId
} from '@b2b-saas-starter/db/ids'
import { WebhookDeliveryAttempt } from '@b2b-saas-starter/capabilities/developer-platform/webhook-delivery-plan'
import { SEED_API_TOKEN } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { LIVE_SUITE_TIMEOUT } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { describe, expect, layer, vi } from '@effect/vitest'
import { Effect, Schema, Result } from 'effect'
import { StarterApi } from '@b2b-saas-starter/api'
import { Unauthorized } from '@b2b-saas-starter/api/errors'
import { FetchHttpClient } from 'effect/http'
import { HttpApiClient } from 'effect/http-api'
import { type ApiEnv } from './env.ts'
import { buildWebHandler } from './http.ts'
import {
  acceptingWebhookQueue,
  ApiHandler,
  // #region feature:exports
  exportStorage,
  // #endregion feature:exports
  jsonBody,
  // #region feature:exports
  readyExport,
  // #endregion feature:exports
  seededApi
} from './test-utils.ts'

// Response bodies are decoded at the boundary rather than cast: a contract
// shape change fails the decode, which is exactly what these tests assert.
const ErrorBody = Schema.Struct({ _tag: Schema.String })
const HealthBody = Schema.Struct({ status: Schema.Literal('ok') })
const OpenApiBody = Schema.Struct({
  openapi: Schema.String,
  paths: Schema.Record(Schema.String, Schema.Unknown)
})
const OverviewBody = Schema.Struct({
  workspace: Schema.Struct({ slug: Schema.String }),
  notifications: Schema.Array(Schema.Unknown)
})
const CreatedTokenBody = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
  scopes: Schema.Array(Schema.String)
})
const CreatedWebhookBody = Schema.Struct({
  url: Schema.String,
  enabled: Schema.Boolean
})
const CreatedEndpointIdBody = Schema.Struct({ id: Schema.String })
const UpdatedWebhookBody = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  enabled: Schema.Boolean,
  events: Schema.Array(Schema.String)
})
const DeletedBody = Schema.Struct({ status: Schema.Literal('deleted') })
const RotatedSecretBody = Schema.Struct({ signingSecret: Schema.String })
const QueuedDeliveryBody = Schema.Struct({
  status: Schema.Literal('queued'),
  deliveryId: WebhookDeliveryId
})
const DeliveriesBody = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    endpointId: WebhookEndpointId,
    eventType: Schema.String,
    status: Schema.String,
    attempts: Schema.Finite,
    responseStatus: Schema.NullOr(Schema.Finite),
    payload: Schema.NullOr(Schema.Unknown),
    requestHeaders: Schema.NullOr(Schema.Record(Schema.String, Schema.String)),
    responseBody: Schema.NullOr(Schema.String),
    replayedFrom: Schema.NullOr(WebhookDeliveryId)
  })
)
const AssistantAnswerBody = Schema.Struct({
  provider: Schema.String,
  assistantConfigured: Schema.Boolean
})
const McpDiscoveryBody = Schema.Struct({ name: Schema.String })
// #region feature:exports
const ExportBody = Schema.Struct({ id: Schema.String, status: Schema.String })
const DownloadLinkBody = Schema.Struct({ url: Schema.String, expiresAt: Schema.String })
// #endregion feature:exports

// Request payloads leave through the same JSON codec the contract decodes.
const encodeJsonBody = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

const bearer = { authorization: `Bearer ${SEED_API_TOKEN}` }

function get(path: string, headers?: Record<string, string>): Request {
  if (!headers) {
    return new Request(`https://api.test${path}`)
  }
  return new Request(`https://api.test${path}`, { headers })
}

function post(
  path: string,
  body: Schema.Json,
  headers?: Record<string, string>
): Request {
  return new Request(`https://api.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: encodeJsonBody(body)
  })
}

/**
 * Drives the handler every case shares, so one request's mutation is visible to
 * the next. The fetch boundary is the promise edge.
 */
function send(request: Request) {
  return Effect.flatMap(ApiHandler, (handler) => Effect.promise(() => handler(request)))
}

/** Drives a handler with exactly these bindings, and so no database. */
function sendWith(env: ApiEnv, request: Request): Effect.Effect<Response> {
  return Effect.promise(() => buildWebHandler(env).handler(request))
}

// #region feature:exports
const storage = exportStorage()
const archive = new Uint8Array(gzipSync('workspace export'))
// #endregion feature:exports

/**
 * The one canonical line per request, as `Logger.consoleJson` prints it. The
 * shape is decoded rather than cast, so a logger format change fails here
 * instead of reading `undefined`.
 */
const WideEventLine = Schema.Struct({
  message: Schema.Unknown,
  annotations: Schema.Record(Schema.String, Schema.Unknown)
})
const decodeWideEventLine = Schema.decodeUnknownSync(
  Schema.fromJsonString(WideEventLine)
)

const encodeWideEventLines = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(WideEventLine))
)

const apiEnv = {
  WEBHOOK_QUEUE: acceptingWebhookQueue,
  // #region feature:exports
  ...storage.env
  // #endregion feature:exports
}

// Exports expire against the wall clock the worker handler reads.
layer(seededApi(apiEnv), {
  timeout: LIVE_SUITE_TIMEOUT,
  excludeTestServices: true
})((it) => {
  describe('contract-served routes', () => {
    it.effect(
      'the derived client decodes a problem into the declared domain error',
      () =>
        Effect.gen(function* () {
          const handler = yield* ApiHandler
          const client = yield* HttpApiClient.make(StarterApi, {
            baseUrl: 'https://api.test'
          })
          const outcome = yield* client.workspace
            .overview({ params: { slug: 'starter-lab' } })
            .pipe(
              Effect.provideService(FetchHttpClient.Fetch, (input, init) =>
                handler(new Request(input, init))
              ),
              Effect.result
            )
          expect(Result.isFailure(outcome)).toBe(true)
          if (Result.isFailure(outcome)) {
            expect(outcome.failure).toBeInstanceOf(Unauthorized)
          }
        }).pipe(Effect.provide(FetchHttpClient.layer))
    )

    it.effect(
      'validation problems do not disclose the submitted payload or schema',
      () =>
        Effect.gen(function* () {
          const response = yield* send(
            post(
              '/workspaces/starter-lab/webhooks',
              { url: { secret: 'must-not-echo' } },
              bearer
            )
          )
          expect(response.status).toBe(400)
          expect(response.headers.get('content-type')).toContain(
            'application/problem+json'
          )
          expect(yield* jsonBody(response, Schema.Json)).toEqual({
            type: 'about:blank',
            title: 'Bad Request',
            status: 400,
            detail: 'Request validation failed'
          })
        })
    )

    it.effect('unexpected REST defects return a generic problem', () =>
      Effect.gen(function* () {
        const response = yield* sendWith(
          {
            get RATE_LIMITER_REST(): never {
              // Inject a synchronous host-binding defect at the HTTP boundary.
              throw new Error('private binding diagnostics')
            }
          },
          get('/workspaces/starter-lab/overview', bearer)
        )
        expect(response.status).toBe(500)
        expect(response.headers.get('content-type')).toContain(
          'application/problem+json'
        )
        expect(yield* jsonBody(response, Schema.Json)).toEqual({
          type: 'about:blank',
          title: 'Internal Server Error',
          status: 500
        })
      })
    )

    it.effect('GET /health is public and returns ok', () =>
      Effect.gen(function* () {
        const res = yield* sendWith({}, get('/health'))
        expect(res.status).toBe(200)
        expect(yield* jsonBody(res, HealthBody)).toEqual({ status: 'ok' })
      })
    )

    it.effect('GET /ready reports missing database dependency', () =>
      Effect.gen(function* () {
        const res = yield* sendWith({}, get('/ready'))
        expect(res.status).toBe(503)
        expect(
          yield* jsonBody(res, Schema.Struct({ status: Schema.Literal('not_ready') }))
        ).toEqual({
          status: 'not_ready'
        })
      })
    )

    it.effect('data routes are unavailable without a database', () =>
      Effect.gen(function* () {
        const res = yield* sendWith({}, get('/workspaces/starter-lab/overview', bearer))
        expect(res.status).toBe(503)
        expect((yield* jsonBody(res, ErrorBody))._tag).toBe('CapabilityUnavailable')
      })
    )

    it.effect('GET /openapi.json is generated from the contract', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/openapi.json'))
        expect(res.status).toBe(200)
        const doc = yield* jsonBody(res, OpenApiBody)
        expect(doc.openapi).toBeDefined()
        expect(doc.paths['/workspaces/{slug}/overview']).toBeDefined()
        expect(doc.paths['/workspaces/{slug}/webhooks']).toBeDefined()
        expect(doc.paths['/health']).toBeDefined()
        // The published contract must not advertise a surface the worker cannot
        // serve. See the 404 test below.
        expect(doc.paths['/workspaces/{slug}/invitations']).toBeUndefined()
      })
    )

    it.effect('GET /reference serves the Scalar UI', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/reference'))
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toContain('text/html')
      })
    )

    it.effect('protected routes require a bearer token', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/workspaces/starter-lab/overview'))
        expect(res.status).toBe(401)
        expect(res.headers.get('content-type')).toContain('application/problem+json')
        const problem = yield* jsonBody(
          res.clone(),
          Schema.Struct({
            type: Schema.String,
            title: Schema.String,
            status: Schema.Literal(401)
          })
        )
        expect(problem.type).toBe('urn:b2b-saas-starter:problem:Unauthorized')
        expect((yield* jsonBody(res, ErrorBody))._tag).toBe('Unauthorized')
      })
    )

    it.effect('unknown bearer tokens are authentication failures', () =>
      Effect.gen(function* () {
        const res = yield* send(
          get('/workspaces/starter-lab/overview', {
            authorization: 'Bearer bsk_live_bogus'
          })
        )
        expect(res.status).toBe(401)
      })
    )

    it.effect('workspace tokens cannot cross workspace slugs', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/workspaces/does-not-exist/overview', bearer))
        expect(res.status).toBe(403)
        expect((yield* jsonBody(res, ErrorBody))._tag).toBe('AuthorizationDenied')
      })
    )

    // The read-only token's whole route table lives in `permission-matrix.test.ts`,
    // which asserts every gated operation the contract advertises. Keeping one
    // permitted read and two denials here as well only duplicated three of its rows.

    it.effect('GET workspace overview returns the DTO for the seed token', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/workspaces/starter-lab/overview', bearer))
        expect(res.status).toBe(200)
        const body = yield* jsonBody(res, OverviewBody)
        expect(body.workspace.slug).toBe('starter-lab')
        expect(Array.isArray(body.notifications)).toBe(true)
      })
    )

    it.effect('POST create api token returns 201 with the created token', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post(
            '/workspaces/starter-lab/api-tokens',
            { name: 'CI token', scopes: ['read'] },
            bearer
          )
        )
        expect(res.status).toBe(201)
        const text = yield* Effect.promise(() => res.clone().text())
        const body = yield* jsonBody(res, CreatedTokenBody)
        // The one-time reveal: the contract encoder writes the plaintext once.
        expect(body.token).toMatch(/^bsk_/)
        expect(text.split(body.token)).toHaveLength(2)
        expect(body.scopes).toEqual(['read'])
        const auditResponse = yield* send(
          get(
            '/workspaces/starter-lab/audit-events?eventType=api_token.created',
            bearer
          )
        )
        expect(auditResponse.status).toBe(200)
        const audit = yield* jsonBody(
          auditResponse,
          Schema.Struct({
            items: Schema.Array(
              Schema.Struct({
                targetId: Schema.NullOr(Schema.String),
                actorType: Schema.String
              })
            )
          })
        )
        expect(audit.items.find((event) => event.targetId === body.id)?.actorType).toBe(
          'api_token'
        )
      })
    )

    it.effect(
      'revoking removes the token projection and repeated revocation still succeeds',
      () =>
        Effect.gen(function* () {
          const created = yield* send(
            post(
              '/workspaces/starter-lab/api-tokens',
              {
                name: 'Revocation test',
                scopes: ['read']
              },
              bearer
            )
          )
          expect(created.status).toBe(201)
          const token = yield* jsonBody(created, CreatedTokenBody)
          const TokenPage = Schema.Struct({
            items: Schema.Array(Schema.Struct({ id: Schema.String }))
          })
          const before = yield* send(get('/workspaces/starter-lab/api-tokens', bearer))
          expect(
            (yield* jsonBody(before, TokenPage)).items.some(
              (item) => item.id === token.id
            )
          ).toBe(true)
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const revoked = yield* send(
              new Request(
                `https://api.test/workspaces/starter-lab/api-tokens/${token.id}`,
                {
                  method: 'DELETE',
                  headers: bearer
                }
              )
            )
            expect(revoked.status).toBe(200)
            expect(
              yield* jsonBody(
                revoked,
                Schema.Struct({ status: Schema.Literal('revoked') })
              )
            ).toEqual({ status: 'revoked' })
          }
          const after = yield* send(get('/workspaces/starter-lab/api-tokens', bearer))
          expect(
            (yield* jsonBody(after, TokenPage)).items.some(
              (item) => item.id === token.id
            )
          ).toBe(false)
        })
    )

    for (const route of [
      { path: 'webhooks/wh_absent/rotate-secret', tag: 'WebhookEndpointNotFound' },
      { path: 'webhooks/wh_absent/test-event', tag: 'WebhookEndpointNotFound' },
      { path: 'webhooks/deliveries/whd_absent/replay', tag: 'WebhookDeliveryNotFound' }
    ]) {
      it.effect(`${route.path} preserves the typed 404`, () =>
        Effect.gen(function* () {
          const response = yield* send(
            post(`/workspaces/starter-lab/${route.path}`, {}, bearer)
          )
          expect(response.status).toBe(404)
          expect((yield* jsonBody(response, ErrorBody))._tag).toBe(route.tag)
        })
      )
    }

    it.effect('POST create webhook rejects invalid destinations', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post(
            '/workspaces/starter-lab/webhooks',
            { url: 'http://insecure.example.com/hook', events: ['api_token.created'] },
            bearer
          )
        )
        expect(res.status).toBe(400)
        expect((yield* jsonBody(res, ErrorBody))._tag).toBe('InvalidWebhookUrl')
      })
    )

    it.effect('POST create webhook accepts https destinations', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post(
            '/workspaces/starter-lab/webhooks',
            { url: 'https://example.com/hook', events: ['api_token.created'] },
            bearer
          )
        )
        expect(res.status).toBe(201)
        const body = yield* jsonBody(res, CreatedWebhookBody)
        expect(body.url).toBe('https://example.com/hook')
        expect(body.enabled).toBe(true)
      })
    )

    it.effect('PATCH webhook endpoint updates the provided fields', () =>
      Effect.gen(function* () {
        function patch(payload: Schema.Json) {
          return send(
            new Request('https://api.test/workspaces/starter-lab/webhooks/wh_release', {
              method: 'PATCH',
              headers: { 'content-type': 'application/json', ...bearer },
              body: encodeJsonBody(payload)
            })
          )
        }
        const res = yield* patch({ enabled: false })
        expect(res.status).toBe(200)
        const body = yield* jsonBody(res, UpdatedWebhookBody)
        // Only the provided field changed; URL and subscriptions are intact.
        expect(body.enabled).toBe(false)
        expect(body.url).toBe('https://example.com/webhooks/starter')
        expect(body.events).toEqual(['api_token.created'])
        // Put the endpoint back: later tests dispatch to it.
        const reEnabled = yield* patch({ enabled: true })
        expect((yield* jsonBody(reEnabled, UpdatedWebhookBody)).enabled).toBe(true)
      })
    )

    it.effect('PATCH webhook endpoint re-validates the URL and 404s unknown ids', () =>
      Effect.gen(function* () {
        function patch(endpointId: WebhookEndpointId, payload: Schema.Json) {
          return send(
            new Request(
              `https://api.test/workspaces/starter-lab/webhooks/${endpointId}`,
              {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', ...bearer },
                body: encodeJsonBody(payload)
              }
            )
          )
        }
        const invalid = yield* patch(WebhookEndpointId.make('wh_release'), {
          url: 'http://localhost/hook'
        })
        expect(invalid.status).toBe(400)
        expect((yield* jsonBody(invalid, ErrorBody))._tag).toBe('InvalidWebhookUrl')
        const missing = yield* patch(WebhookEndpointId.make('wh_missing'), {
          enabled: true
        })
        expect(missing.status).toBe(404)
        expect((yield* jsonBody(missing, ErrorBody))._tag).toBe(
          'WebhookEndpointNotFound'
        )
      })
    )

    it.effect('DELETE webhook endpoint removes it and 404s when nothing matches', () =>
      Effect.gen(function* () {
        // Create a throwaway endpoint so the seed fixture stays intact for the
        // other tests in this file.
        const created = yield* send(
          post(
            '/workspaces/starter-lab/webhooks',
            { url: 'https://example.com/doomed', events: ['api_token.revoked'] },
            bearer
          )
        )
        const createdBody = yield* jsonBody(created, CreatedEndpointIdBody)
        const res = yield* send(
          new Request(
            `https://api.test/workspaces/starter-lab/webhooks/${createdBody.id}`,
            {
              method: 'DELETE',
              headers: bearer
            }
          )
        )
        expect(res.status).toBe(200)
        expect(yield* jsonBody(res, DeletedBody)).toEqual({ status: 'deleted' })
        const again = yield* send(
          new Request(
            `https://api.test/workspaces/starter-lab/webhooks/${createdBody.id}`,
            {
              method: 'DELETE',
              headers: bearer
            }
          )
        )
        expect(again.status).toBe(404)
      })
    )

    it.effect('POST rotate-secret returns the new secret once', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post('/workspaces/starter-lab/webhooks/wh_release/rotate-secret', {}, bearer)
        )
        expect(res.status).toBe(200)
        const text = yield* Effect.promise(() => res.clone().text())
        const body = yield* jsonBody(res, RotatedSecretBody)
        // The capability hands the secret over Redacted; the contract's encoder
        // is the one place it becomes plaintext, exactly once in the body.
        expect(body.signingSecret).toMatch(/^whsec_/)
        expect(text.split(body.signingSecret)).toHaveLength(2)
        const missing = yield* send(
          post('/workspaces/starter-lab/webhooks/wh_missing/rotate-secret', {}, bearer)
        )
        expect(missing.status).toBe(404)
      })
    )

    it.effect('POST test-event queues a synthetic webhook.test_event delivery', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post('/workspaces/starter-lab/webhooks/wh_release/test-event', {}, bearer)
        )
        expect(res.status).toBe(201)
        const body = yield* jsonBody(res, QueuedDeliveryBody)
        expect(body.status).toBe('queued')
        expect(body.deliveryId).toBeTruthy()
        // The pending delivery lists back through the read surface.
        const deliveries = yield* send(
          get('/workspaces/starter-lab/webhooks/wh_release/deliveries', bearer)
        )
        const rows = yield* jsonBody(deliveries, DeliveriesBody)
        const pending = rows.find((row) => row.id === body.deliveryId)
        expect(pending).toMatchObject({
          status: 'pending',
          attempts: 0,
          eventType: 'webhook.test_event'
        })
      })
    )

    it.effect(
      'POST replay-delivery re-enqueues a failed delivery as a pending copy',
      () =>
        Effect.gen(function* () {
          const res = yield* send(
            post(
              '/workspaces/starter-lab/webhooks/deliveries/whd_seed_failed/replay',
              {},
              bearer
            )
          )
          expect(res.status).toBe(201)
          const body = yield* jsonBody(res, QueuedDeliveryBody)
          expect(body.deliveryId).not.toBe(WebhookDeliveryId.make('whd_seed_failed'))

          const deliveries = yield* send(
            get('/workspaces/starter-lab/webhooks/wh_release/deliveries', bearer)
          )
          const rows = yield* jsonBody(deliveries, DeliveriesBody)
          const copy = rows.find((row) => row.id === body.deliveryId)
          expect(copy).toMatchObject({
            status: 'pending',
            attempts: 0,
            replayedFrom: WebhookDeliveryId.make('whd_seed_failed')
          })
          // The recorded payload rides on the copy verbatim.
          expect(copy?.payload).toEqual({
            tokenId: ApiTokenId.make('tok_docs'),
            name: 'Docs automation'
          })

          // A delivered row refuses the replay; an unknown id reads as not found.
          const delivered = yield* send(
            post(
              `/workspaces/starter-lab/webhooks/deliveries/${body.deliveryId}/replay`,
              {},
              bearer
            )
          )
          expect(delivered.status).toBe(409)
          expect((yield* jsonBody(delivered, ErrorBody))._tag).toBe(
            'WebhookDispatchRejected'
          )
          const missing = yield* send(
            post(
              '/workspaces/starter-lab/webhooks/deliveries/whd_missing/replay',
              {},
              bearer
            )
          )
          expect(missing.status).toBe(404)
        })
    )

    it.effect('GET webhook deliveries lists recorded evidence for one endpoint', () =>
      Effect.gen(function* () {
        const res = yield* send(
          get('/workspaces/starter-lab/webhooks/wh_release/deliveries', bearer)
        )
        expect(res.status).toBe(200)
        const rows = yield* jsonBody(res, DeliveriesBody)
        const failed = rows.find(
          (row) => row.id === WebhookDeliveryId.make('whd_seed_failed')
        )
        expect(failed).toMatchObject({
          status: 'failed',
          responseStatus: 500,
          replayedFrom: null
        })
        expect(failed?.requestHeaders?.['webhook-id']).toBe(
          WebhookDeliveryId.make('whd_seed_failed')
        )
        expect(failed?.responseBody).toContain('upstream')
      })
    )

    it.effect(
      'GET attempt history returns retained evidence and hides missing deliveries',
      () =>
        Effect.gen(function* () {
          const response = yield* send(
            get(
              '/workspaces/starter-lab/webhooks/deliveries/whd_seed_failed/attempts',
              bearer
            )
          )
          expect(response.status).toBe(200)
          const attempts = yield* jsonBody(
            response,
            Schema.Array(WebhookDeliveryAttempt)
          )
          expect(attempts.length).toBeGreaterThan(0)
          expect(
            attempts.every(
              (attempt) =>
                attempt.deliveryId === WebhookDeliveryId.make('whd_seed_failed')
            )
          ).toBe(true)
          const missing = yield* send(
            get(
              '/workspaces/starter-lab/webhooks/deliveries/whd_foreign/attempts',
              bearer
            )
          )
          expect(missing.status).toBe(200)
          expect(
            yield* jsonBody(missing, Schema.Array(WebhookDeliveryAttempt))
          ).toEqual([])
        })
    )

    // The worker has no session to offer Better Auth's organization
    // plugin, so it cannot persist an invitation. The endpoint used to email a
    // link carrying no invitation id, which no recipient could ever accept, so
    // the route is gone rather than left emailing a dead link.
    it.effect('POST invitations is not served: the worker cannot persist one', () =>
      Effect.gen(function* () {
        const res = yield* send(
          post(
            '/workspaces/starter-lab/invitations',
            { to: 'invitee@example.com' },
            bearer
          )
        )
        expect(res.status).toBe(404)
      })
    )

    it.effect(
      'POST assistant answer returns a mock reply when authorized and unconfigured',
      () =>
        Effect.gen(function* () {
          const res = yield* send(
            post(
              '/assistant/answer',
              { workspaceSlug: 'starter-lab', question: 'What is this?' },
              bearer
            )
          )
          expect(res.status).toBe(200)
          const body = yield* jsonBody(res, AssistantAnswerBody)
          expect(body.provider).toBe('mock')
          expect(body.assistantConfigured).toBe(false)
        })
    )

    it.effect('GET /mcp/discovery returns the discovery document when authorized', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/mcp/discovery', bearer))
        expect(res.status).toBe(200)
        expect((yield* jsonBody(res, McpDiscoveryBody)).name).toBe(
          'b2b-saas-starter-mcp'
        )
      })
    )

    it.effect('a denying rate-limit binding short-circuits with 429', () =>
      Effect.gen(function* () {
        const denyAssistant: ApiEnv = {
          RATE_LIMITER_ASSISTANT: { limit: () => Promise.resolve({ success: false }) }
        }
        const res = yield* sendWith(
          denyAssistant,
          post('/assistant/answer', {
            workspaceSlug: 'starter-lab',
            question: 'Hi'
          })
        )
        expect(res.status).toBe(429)
        expect((yield* jsonBody(res, ErrorBody))._tag).toBe('RateLimited')
      })
    )

    it.effect('GET / serves the root index', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/'))
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toContain('application/json')
        const body = yield* jsonBody(
          res,
          Schema.Struct({
            name: Schema.Literal('b2b-saas-starter-api'),
            health: Schema.Literal('/health'),
            openapi: Schema.Literal('/openapi.json'),
            docs: Schema.Literal('/reference'),
            mcp: Schema.Literal('/mcp'),
            mcpDiscovery: Schema.Literal('/mcp/discovery')
          })
        )
        expect(body.docs).toBe('/reference')
      })
    )

    it.effect('unknown routes are 404', () =>
      Effect.gen(function* () {
        const res = yield* send(get('/nope'))
        expect(res.status).toBe(404)
      })
    )
  })

  describe('request observability', () => {
    it.effect(
      'the wide event carries the Cloudflare colo the request arrived at',
      () => {
        const lines: Array<typeof WideEventLine.Type> = []
        const captureLine = vi
          .spyOn(console, 'log')
          .mockImplementation((...args: ReadonlyArray<unknown>) => {
            lines.push(decodeWideEventLine(args[0]))
          })
        const request = get('/health?token=customer-sensitive-canary')
        // What Cloudflare hands a Worker: the `cf` object the envelope mines for
        // the colo. `undici`'s `Request` has none, so the platform field is
        // attached here the way the runtime would.
        Object.defineProperty(request, 'cf', { value: { colo: 'ARN' } })

        return Effect.gen(function* () {
          const res = yield* sendWith({}, request)
          expect(res.status).toBe(200)

          const events = lines.filter((line) => line.message === 'api.request')
          // Exactly one event per request, and it names the colo as its region.
          expect(events).toHaveLength(1)
          expect(encodeWideEventLines(events)).not.toContain(
            'customer-sensitive-canary'
          )
          expect(events[0]?.annotations['pathname']).toBeUndefined()
          expect(events[0]?.annotations).toMatchObject({
            service: 'api',
            status: 'ok',
            operation: 'request.health',
            statusCode: 200,
            method: 'GET',
            region: 'ARN'
          })
        }).pipe(Effect.ensuring(Effect.sync(() => captureLine.mockRestore())))
      }
    )
  })

  // #region feature:exports
  describe('workspace exports (ADR 0055)', () => {
    it.effect(
      'POST /workspaces/:slug/exports requests an export with the owner-set token',
      () =>
        Effect.gen(function* () {
          const res = yield* send(post('/workspaces/starter-lab/exports', {}, bearer))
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
          const exportId = yield* readyExport(storage, archive)
          const res = yield* send(
            post(
              `/workspaces/starter-lab/exports/${exportId}/download-link`,
              {},
              bearer
            )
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
          expect(bytes).toEqual(archive)
        })
    )

    it.effect('download-link resolves origin per request on the same handler', () =>
      Effect.gen(function* () {
        const exportId = yield* readyExport(storage, archive)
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
            post('/workspaces/starter-lab/exports/exp_nope/download-link', {}, bearer)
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
  // #endregion feature:exports
})
