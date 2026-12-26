import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { RateLimiter } from '@b2b-saas-starter/api'
import { AssistantConversationsApi } from '@b2b-saas-starter/api/assistant-conversations'
import {
  ConversationAcceptance,
  type ConversationAttempt,
  ConversationList,
  ConversationSummary
} from '@b2b-saas-starter/capabilities/developer-platform/assistant-conversation'
import { type AssistantConversationTransport } from '@b2b-saas-starter/capabilities/developer-platform/assistant-conversation-transport'
import { makeLiveCapabilitiesLayer } from '@b2b-saas-starter/capabilities/layers'
import {
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { session, user } from '@b2b-saas-starter/db/schema/auth'
import { oauthClient, oauthConsent } from '@b2b-saas-starter/db/schema/oauth'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database, layerFromD1 } from '@b2b-saas-starter/db/service'
import { WideEventLoggerLive } from '@b2b-saas-starter/logger'
import { expect, layer } from '@effect/vitest'
import { DateTime, Effect, FileSystem, Layer, Path, Schema } from 'effect'
import { Etag, HttpPlatform, HttpRouter } from 'effect/http'
import { HttpApi, HttpApiBuilder, HttpApiMiddleware } from 'effect/http-api'
import { eq } from 'drizzle-orm'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { assistantConversationsGroup } from './assistant-conversation-handlers.ts'
import { assistantBearerAuth } from './assistant-conversation-guards.ts'
import {
  AssistantOAuthTokenVerifier,
  makeAssistantOAuthTokenVerifier
} from './assistant-oauth-access-token.ts'
import { jsonBody } from './test-utils.ts'

const resource = 'https://api.test/assistant'
const issuer = 'https://web.test/api/auth'
const expiresAt = 4_102_444_800_000
const attempt: ConversationAttempt = {
  id: 'attempt-1',
  questionId: 'question-1',
  createdAt: '2026-09-15T12:00:00.000Z',
  deadline: expiresAt,
  status: 'Running',
  reason: null,
  completedAt: null,
  provider: 'openai-compatible',
  modelId: 'gpt-4o-mini',
  providerRequestId: null,
  finishReason: null,
  inputTokens: null,
  outputTokens: null,
  omittedExchanges: 0,
  evidence: null
}
const accepted: ConversationAcceptance = {
  question: {
    id: 'question-1',
    createdAt: '2026-09-15T12:00:00Z',
    text: 'Explain',
    taskId: null
  },
  attempt,
  joined: false
}
const api = HttpApi.make('b2b-saas-starter').add(AssistantConversationsApi)
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json))
const errorBody = Schema.Struct({ _tag: Schema.String })

/**
 * One member with a workspace, session and consent of their own, so a case can
 * list and revoke without another case's rows.
 */
const insertMember = Effect.fn('AssistantRestTest.insertMember')(function* (
  name: string
) {
  const db = yield* Database
  const member = {
    userId: UserId.make(`usr_${name}`),
    workspaceId: WorkspaceId.make(`wrk_${name}`),
    slug: `${name}-lab`,
    sessionId: `ses_${name}`,
    clientId: `client-${name}`,
    consentId: `consent_${name}`
  }
  yield* db
    .insert(user)
    .values({ id: member.userId, name: 'REST member', email: `${name}@rest.test` })
  yield* db
    .insert(workspaces)
    .values({ id: member.workspaceId, slug: member.slug, name: 'REST lab' })
  yield* db.insert(workspaceMembers).values({
    id: `mem_${name}`,
    workspaceId: member.workspaceId,
    userId: member.userId,
    role: 'member'
  })
  yield* db.insert(session).values({
    id: member.sessionId,
    token: `session-token-${name}`,
    userId: member.userId,
    expiresAt: DateTime.toDate(DateTime.makeUnsafe(expiresAt))
  })
  yield* db
    .insert(oauthClient)
    .values({ id: member.clientId, clientId: member.clientId, redirectUris: [] })
  yield* db.insert(oauthConsent).values({
    id: member.consentId,
    clientId: member.clientId,
    userId: member.userId,
    referenceId: member.workspaceId,
    scopes: ['assistant:read', 'assistant:write'],
    resources: [resource]
  })
  return member
})

const fixture = Effect.fn('AssistantRestTest.fixture')(function* (name: string) {
  const member = yield* insertMember(name)
  const db = yield* Database
  const DB = yield* TestD1
  const keys = yield* Effect.promise(() => generateKeyPair('EdDSA'))
  const jwk = yield* Effect.promise(() => exportJWK(keys.publicKey))
  let refusal: { status: number; body: Schema.Json } | undefined
  const calls: Array<Parameters<AssistantConversationTransport['request']>[0]> = []
  const transport: AssistantConversationTransport = {
    request: (input) => {
      calls.push(input)
      if (refusal !== undefined) {
        return Promise.resolve(Response.json(refusal.body, { status: refusal.status }))
      }
      if (input.action === 'events') {
        return Promise.resolve(
          new Response(
            'id: opaque-replay-2\nevent: snapshot\ndata: {"status":"Completed","text":"Saved answer"}\n\n',
            {
              headers: {
                'content-type': 'text/event-stream',
                'cache-control': 'no-store'
              }
            }
          )
        )
      }
      if (input.action === 'send' || input.action === 'retry') {
        return Promise.resolve(Response.json(accepted, { status: 202 }))
      }
      if (input.action === 'stop') {
        return Promise.resolve(
          Response.json({
            ...attempt,
            status: 'Stopped',
            completedAt: '2026-09-15T12:00:01.000Z',
            reason: 'stopped'
          } satisfies ConversationAttempt)
        )
      }
      if (input.action === 'history') {
        return Promise.resolve(
          Response.json({
            items: [
              {
                question: accepted.question,
                attempts: [{ ...attempt, text: 'Saved answer' }]
              }
            ],
            nextCursor: null,
            policyRevision: 0
          })
        )
      }
      return Promise.resolve(
        Response.json({
          id: input.address.id,
          workspaceId: input.address.workspaceId,
          createdAt: '2026-09-15T12:00:00Z',
          title: 'Explain',
          activeAttempt: attempt,
          policyRevision: 0
        })
      )
    }
  }
  const dependencies = Layer.mergeAll(
    makeLiveCapabilitiesLayer({
      assistantTransport: transport,
      assistantResource: resource
    }).pipe(Layer.provide(layerFromD1(DB))),
    Layer.succeed(RateLimiter, { take: () => Effect.succeed(true) }),
    Layer.succeed(
      AssistantOAuthTokenVerifier,
      makeAssistantOAuthTokenVerifier(
        { issuer, audience: resource },
        createLocalJWKSet({ keys: [{ ...jwk, kid: 'rest-key', alg: 'EdDSA' }] })
      )
    )
  )
  const platform = Layer.mergeAll(
    Path.layer,
    Etag.layer,
    FileSystem.layerNoop({}),
    HttpPlatform.layer.pipe(Layer.provide(FileSystem.layerNoop({})))
  )
  const server = yield* Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        HttpApiBuilder.layer(api).pipe(
          Layer.provide(assistantConversationsGroup),
          Layer.provide(assistantBearerAuth),
          Layer.provide(HttpApiMiddleware.layerProblemDetails()),
          HttpRouter.provideRequest(dependencies),
          Layer.provide(dependencies),
          Layer.provide(platform),
          Layer.provide(WideEventLoggerLive)
        ),
        { disableLogger: true }
      )
    ),
    (active) => Effect.promise(active.dispose)
  )
  function token(options: { scope?: string; audience?: string; userId?: UserId } = {}) {
    return Effect.promise(() =>
      new SignJWT({
        sub: options.userId ?? member.userId,
        client_id: member.clientId,
        scope: options.scope ?? 'assistant:read assistant:write',
        starter_workspace_id: member.workspaceId,
        starter_session_id: member.sessionId,
        starter_consent_binding: `${member.consentId}:0`
      })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'rest-key' })
        .setIssuer(issuer)
        .setAudience(options.audience ?? resource)
        .setExpirationTime(expiresAt / 1000)
        .sign(keys.privateKey)
    )
  }
  function request(
    bearer: string,
    method: string,
    path: string,
    body?: Schema.Json,
    headers: Record<string, string> = {}
  ) {
    const options: RequestInit = {
      method,
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        ...headers
      }
    }
    if (body !== undefined) {
      options.body = encodeJson(body)
    }
    return Effect.promise(() =>
      server.handler(new Request(`https://api.test${path}`, options))
    )
  }
  return {
    slug: member.slug,
    token,
    request,
    calls,
    refuse: (value: { status: number; body: Schema.Json }) => {
      refusal = value
    },
    removeMember: db
      .delete(workspaceMembers)
      .where(eq(workspaceMembers.userId, member.userId))
  }
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })('private assistant REST', (it) => {
  it.effect(
    'uses the same saved conversation for sends, Retry, Stop, history and SSE catch-up',
    () =>
      Effect.gen(function* () {
        const client = yield* fixture('shared-history')
        const token = yield* client.token()
        const created = yield* client.request(
          token,
          'POST',
          '/assistant/conversations',
          { workspaceSlug: client.slug }
        )
        expect(created.status).toBe(201)
        const conversation = yield* jsonBody(created, ConversationSummary)
        const path = `/assistant/conversations/${conversation.id}`
        const sent = yield* client.request(token, 'POST', `${path}/messages`, {
          question: 'Explain',
          idempotencyKey: 'send-1'
        })
        expect(sent.status).toBe(202)
        expect((yield* jsonBody(sent, ConversationAcceptance)).attempt.id).toBe(
          'attempt-1'
        )
        expect(
          (yield* client.request(token, 'POST', `${path}/attempts/attempt-1/retry`, {
            idempotencyKey: 'retry-1'
          })).status
        ).toBe(202)
        expect(
          (yield* client.request(token, 'POST', `${path}/attempts/attempt-1/stop`))
            .status
        ).toBe(200)
        expect((yield* client.request(token, 'GET', `${path}/messages`)).status).toBe(
          200
        )
        const observed = yield* client.request(
          token,
          'GET',
          `${path}/attempts/attempt-1/events`,
          undefined,
          { 'last-event-id': 'expired-cursor' }
        )
        expect(observed.headers.get('content-type')).toContain('text/event-stream')
        expect(yield* Effect.promise(() => observed.text())).toContain('Saved answer')
        expect(client.calls.find((call) => call.action === 'events')?.lastEventId).toBe(
          'expired-cursor'
        )
        expect(client.calls.map(({ action, address }) => [action, address.id])).toEqual(
          ['send', 'retry', 'stop', 'history', 'events'].map((action) => [
            action,
            conversation.id
          ])
        )
        const listed = yield* jsonBody(
          yield* client.request(
            token,
            'GET',
            `/assistant/conversations?workspaceSlug=${client.slug}`
          ),
          ConversationList
        )
        expect(listed.items.map((item) => item.id)).toEqual([conversation.id])
        expect((yield* client.request(token, 'DELETE', path)).status).toBe(202)
        expect((yield* client.request(token, 'GET', path)).status).toBe(404)
      })
  )

  it.effect(
    'rejects wrong audiences, foreign identities, missing write scope and revoked membership',
    () =>
      Effect.gen(function* () {
        const client = yield* fixture('refused-identity')
        const token = yield* client.token()
        const created = yield* jsonBody(
          yield* client.request(token, 'POST', '/assistant/conversations', {
            workspaceSlug: client.slug
          }),
          ConversationSummary
        )
        const path = `/assistant/conversations/${created.id}`
        expect(
          (yield* client.request(
            yield* client.token({ audience: 'https://api.test/mcp' }),
            'GET',
            path
          )).status
        ).toBe(401)
        expect((yield* client.request('workspace-api-token', 'GET', path)).status).toBe(
          401
        )
        expect(
          (yield* client.request(
            yield* client.token({ userId: UserId.make('another-member') }),
            'GET',
            path
          )).status
        ).toBe(404)
        expect(
          (yield* client.request(
            yield* client.token({ scope: 'assistant:read' }),
            'POST',
            `${path}/messages`,
            { question: 'Explain', idempotencyKey: 'denied' }
          )).status
        ).toBe(403)
        expect(
          (yield* client.request(
            token,
            'GET',
            '/assistant/conversations?workspaceSlug=foreign-lab'
          )).status
        ).toBe(404)
        yield* client.removeMember
        const denied = yield* client.request(token, 'GET', path)
        expect(denied.status).toBe(404)
        expect((yield* jsonBody(denied, errorBody))._tag).toBe('ConversationNotFound')
        expect(client.calls).toHaveLength(0)
      })
  )

  it.effect(
    'preserves typed input, idempotency, admission and configuration refusals on REST',
    () =>
      Effect.gen(function* () {
        const client = yield* fixture('typed-refusal')
        const token = yield* client.token()
        const created = yield* jsonBody(
          yield* client.request(token, 'POST', '/assistant/conversations', {
            workspaceSlug: client.slug
          }),
          ConversationSummary
        )
        for (const refusal of [
          {
            status: 400,
            body: {
              _tag: 'ConversationInputRejected',
              reason: 'current_context_budget'
            }
          },
          {
            status: 409,
            body: { _tag: 'ConversationConflict', reason: 'idempotency_key_reused' }
          },
          {
            status: 429,
            body: {
              _tag: 'AssistantAdmissionRefused',
              reason: 'concurrency_limit',
              retryAfterSeconds: 30
            }
          },
          {
            status: 503,
            body: { _tag: 'ConversationUnavailable', reason: 'configuration' }
          }
        ]) {
          client.refuse(refusal)
          const response = yield* client.request(
            token,
            'POST',
            `/assistant/conversations/${created.id}/messages`,
            { question: 'Explain', idempotencyKey: 'send-1' }
          )
          expect(response.status).toBe(refusal.status)
          expect((yield* jsonBody(response, errorBody))._tag).toBe(refusal.body._tag)
        }
      })
  )
})
