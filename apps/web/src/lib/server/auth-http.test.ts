import type * as SsoAudit from './auth-audit/sso-sign-in'
import { deferred } from '@/test/deferred'
import { withTriggerScope, WideEventLoggerLive } from '@b2b-saas-starter/logger'
import { admin } from 'better-auth/plugins/admin'
import type * as AuthModule from '@b2b-saas-starter/auth'
import { type Session } from '@b2b-saas-starter/auth'
import { type Context, Effect, Layer, Schema } from 'effect'
import type * as RateLimitModule from '@/lib/rate-limit'
import type * as BetterAuthModule from 'effectful-better-auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'

/**
 * The catchall's own contract, and only that: the request reaches the plugin
 * exactly once, a refusal skips every post-handler step, and the Turnstile
 * gate holds for the paths that mail an address. The guard's own decisions
 * (classification, refusal order, the session read) belong to
 * `auth-request-guard.test.ts`, which drives the real refusal modules — so
 * the guard is NOT mocked here either. Mocked below: the plugin boundary, the
 * capability runtime, and the post-handler collaborators this file asserts
 * were (or were not) reached.
 */
const state = vi.hoisted(() => ({
  plugin: vi.fn(),
  provider: vi.fn(),
  cookieUnavailable: false,
  findSession: vi.fn<(token: string) => Promise<{ user: { id: string } } | null>>(),
  twoFactor: vi.fn(),
  audit: vi.fn(),
  ssoAudit: vi.fn(),
  notification: vi.fn(),
  evidence: vi.fn(),
  /**
   * The Turnstile verdict the double answers with. Neither flag set is the
   * unconfigured provider (`inactive`), which is what local development and
   * these tests run with.
   */
  turnstile: { rejected: false, unavailable: false },
  turnstileTokens: new Array<string>()
}))

const testAuth = vi.hoisted(async () => {
  const { Context } = await import('effect')
  class TestAuth extends Context.Service<
    TestAuth,
    {
      readonly api: { readonly getSession: () => Effect.Effect<Session> }
      readonly instance: {
        readonly $context: Promise<{
          internalAdapter: { findSession: typeof state.findSession }
        }>
      }
    }
  >()('AuthHttpTest') {}
  return { TestAuth }
})

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('@b2b-saas-starter/auth', async (importOriginal) => {
  const { TestAuth } = await testAuth
  const { brandSession } = await importOriginal<typeof AuthModule>()
  return { Auth: { Tag: TestAuth }, brandSession }
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- Drive the HTTP plugin boundary without a live authentication runtime.
vi.mock('@/lib/auth-runtime', async () => {
  const { TestAuth } = await testAuth
  const { fixtureSession } = await import('@/test/fixture-session')
  return {
    authAvailability: () => ({
      available: true,
      runtime: {
        runPromise: <A, E>(
          effect: Effect.Effect<A, E, Context.Service.Identifier<typeof TestAuth>>
        ) =>
          // oxlint-disable-next-line starter/no-run-promise-in-tests -- bridges the HTTP handler's promise runtime with the test Auth service
          Effect.runPromise(
            effect.pipe(
              Effect.provideService(TestAuth, {
                instance: {
                  // Better Auth exposes its adapter context as a Promise.
                  $context: Promise.resolve({
                    internalAdapter: { findSession: state.findSession }
                  })
                },
                api: {
                  getSession: () =>
                    state.cookieUnavailable
                      ? Effect.die('secret session detail')
                      : Effect.succeed(fixtureSession({ userId: 'usr_actor' }))
                }
              }),
              Effect.scoped
            )
          )
      }
    })
  }
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- Isolate the request scope from Worker telemetry exporters.
vi.mock('@/lib/observability', () => ({
  withWebRequestScope: (
    metadata: { readonly event: string },
    effect: Effect.Effect<unknown>
  ) =>
    withTriggerScope({ service: 'web', event: metadata.event }, effect).pipe(
      Effect.provide(WideEventLoggerLive)
    ),
  memoizePerRequest: <A>(_key: string, make: () => Promise<A>) => make()
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the Worker rate limit binding without consuming shared quota.
vi.mock('@/lib/rate-limit', async () => {
  const actual = await vi.importActual<typeof RateLimitModule>('@/lib/rate-limit')
  return {
    ...actual,
    makeRateLimiterLayer: () =>
      Layer.succeed(actual.RateLimiter)({
        take: () => Effect.succeed(true)
      })
  }
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- Isolate the Worker runtime that provides D1 and queue bindings.
vi.mock('@/lib/capabilities', () => ({
  runCapabilities: state.provider
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Observe the imported audit writer at the authentication boundary.
vi.mock('@/lib/server/auth-audit/record', () => ({
  recordAuthAudit: state.audit
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Observe the imported audit writer at the authentication boundary.
vi.mock('@/lib/server/auth-audit/sso-sign-in', () => ({
  recordSsoSignInAudit: state.ssoAudit
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the directly imported two-factor-sign-in-gate operation outside its Worker runtime.
vi.mock('@/lib/server/two-factor-sign-in-gate', () => ({
  enforceTwoFactorSignIn: state.twoFactor
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the directly imported credential-change-notification operation outside its Worker runtime.
vi.mock('@/lib/server/credential-change-notification', () => ({
  notifyCredentialChangedEffect: state.notification
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Capture evidence without posting to the configured remote sink.
vi.mock('@/lib/server/security-evidence-sink', () => ({
  recordEvidence: state.evidence
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Intercept mail delivery at the imported adapter without sending email.
vi.mock('@/lib/server/auth-emails', () => ({
  recipientLocale: vi.fn(),
  sendBackupCodesRotatedEmail: vi.fn(),
  sendPasskeyChangedEmail: vi.fn(),
  sendPasswordChangedEmail: vi.fn(),
  sendTwoFactorChangedEmail: vi.fn()
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the external challenge verdict without contacting Cloudflare.
vi.mock('@/lib/server/turnstile.effects', async () => {
  const effect = await import('effect')
  const { TurnstileVerifier } =
    await import('@b2b-saas-starter/capabilities/governance/turnstile-verification')
  return {
    makeTurnstileLayer: () =>
      effect.Layer.succeed(TurnstileVerifier)({
        // "Configured" is exactly "not the inactive verdict".
        enabled: state.turnstile.rejected || state.turnstile.unavailable,
        verify: (input: { readonly token: string }) => {
          state.turnstileTokens.push(input.token)
          // The verdict shape is the capability's: `rejected` names the
          // siteverify error codes, the others carry nothing.
          if (state.turnstile.rejected) {
            return effect.Effect.succeed({
              outcome: 'rejected',
              codes: ['invalid-input-response']
            })
          }
          return effect.Effect.succeed({
            outcome: state.turnstile.unavailable ? 'unavailable' : 'inactive'
          })
        }
      })
  }
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- Drive the HTTP plugin boundary without a live authentication runtime.
vi.mock('effectful-better-auth', async () => {
  const actual = await vi.importActual<typeof BetterAuthModule>('effectful-better-auth')
  return { ...actual, handleWebRequest: state.plugin }
})

import { handleAuth } from './auth-http'

function request(pathname: string, headers: Record<string, string> = {}) {
  return new Request(`https://example.test${pathname}`, { method: 'POST', headers })
}

const CapturedLine = Schema.Struct({
  message: Schema.String,
  annotations: Schema.Record(Schema.String, Schema.Unknown)
})
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(CapturedLine))
const lines: Array<typeof CapturedLine.Type> = []

beforeEach(() => {
  vi.clearAllMocks()
  lines.length = 0
  state.provider.mockReset().mockResolvedValue({ qualified: true, recent: true })
  state.cookieUnavailable = false
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(decodeLine(line))
  })
  state.findSession.mockResolvedValue({ user: { id: 'usr_target' } })
  state.plugin.mockReturnValue(Effect.succeed(new Response('plugin')))
  state.twoFactor.mockReturnValue(Effect.succeed(null))
  state.audit.mockReturnValue(Effect.succeed('skipped'))
  state.ssoAudit.mockReturnValue(Effect.undefined)
  state.notification.mockReturnValue(Effect.undefined)
  state.evidence.mockReturnValue(Effect.undefined)
  state.turnstile.rejected = false
  state.turnstile.unavailable = false
  state.turnstileTokens = []
})

afterEach(() => vi.restoreAllMocks())

const { recordSsoSignInAudit } = await vi.importActual<typeof SsoAudit>(
  './auth-audit/sso-sign-in'
)

describe('auth HTTP handler', () => {
  it.each(['/sso/callback/%zz', '/sso/saml2/sp/acs/%FF'])(
    'preserves the plugin response and reports a malformed provider at %s',
    async (path) => {
      state.ssoAudit.mockImplementationOnce(recordSsoSignInAudit)
      const failure = new Response('plugin', { status: 400 })
      state.plugin.mockReturnValueOnce(Effect.succeed(failure))
      expect(await handleAuth(request(`/api/auth${path}`))).toBe(failure)
      expect(state.provider).not.toHaveBeenCalled()
      expect(
        lines.find((line) => line.message === 'auth.request')?.annotations
      ).toMatchObject({ skipReason: 'sso_audit_invalid_provider' })
    }
  )

  it.each([false, true])(
    'reports failed provider resolution and distinguishes cookie failure (%s)',
    async (cookieUnavailable) => {
      state.ssoAudit.mockImplementationOnce(recordSsoSignInAudit)
      state.cookieUnavailable = cookieUnavailable
      state.provider.mockRejectedValueOnce(new Error('secret provider detail'))
      const redirect = new Response(null, {
        status: 302,
        headers: {
          location: 'https://example.test/',
          'set-cookie': 'better-auth.session_token=private'
        }
      })
      state.plugin.mockReturnValueOnce(Effect.succeed(redirect))
      expect(await handleAuth(request('/api/auth/sso/callback/acme'))).toBe(redirect)
      const facts = lines.find((line) => line.message === 'auth.request')?.annotations
      expect(facts).toMatchObject({ auditFailureReason: 'sso_provider_lookup_failed' })
      expect(JSON.stringify(facts)).not.toMatch(/private|secret/)
      if (cookieUnavailable) {
        expect(facts).toMatchObject({ skipReason: 'sso_audit_session_read_failed' })
        expect(state.provider).toHaveBeenCalledOnce()
      } else {
        expect(facts).not.toHaveProperty('skipReason')
        expect(state.provider).toHaveBeenCalledTimes(2)
      }
    }
  )

  // Failure mode: a completed admin mutation loses its recovery evidence when
  // audit processing stalls and the request ends before the append is attempted.
  it.each([
    { endpoint: admin().endpoints.banUser, kind: 'account_banned' },
    { endpoint: admin().endpoints.setRole, kind: 'system_role_changed' }
  ])(
    'records $endpoint.path recovery evidence before waiting for audit',
    async ({ endpoint, kind }) => {
      const order: Array<string> = []
      const { promise: auditStarted, resolve: markAuditStarted } = deferred<undefined>()
      const { promise: auditCompletion, resolve: releaseAudit } = deferred<string>()
      state.plugin.mockReturnValue(
        Effect.sync(() => {
          order.push('mutation')
          return new Response('{}')
        })
      )
      state.twoFactor.mockReturnValue(
        Effect.sync(() => {
          order.push('final_response')
          return null
        })
      )
      state.evidence.mockReturnValue(
        Effect.sync(() => {
          order.push('evidence')
        })
      )
      state.audit.mockReturnValue(
        Effect.promise(() => {
          order.push('audit')
          markAuditStarted(undefined)
          return auditCompletion
        })
      )
      state.ssoAudit.mockReturnValue(
        Effect.sync(() => {
          order.push('sso_audit')
        })
      )
      state.notification.mockReturnValue(
        Effect.sync(() => {
          order.push('notification')
        })
      )
      const pending = handleAuth(
        new Request(`https://example.test/api/auth${endpoint.path}`, {
          method: 'POST',
          body: JSON.stringify({ userId: 'usr_target', role: 'user' })
        })
      )
      try {
        await auditStarted
        expect([...order]).toEqual(['mutation', 'final_response', 'evidence', 'audit'])
        expect(state.evidence).toHaveBeenCalledExactlyOnceWith(kind, 'usr_target')
        expect(state.ssoAudit).not.toHaveBeenCalled()
        expect(state.notification).not.toHaveBeenCalled()
      } finally {
        releaseAudit('skipped')
        await pending
      }
      expect(order).toEqual([
        'mutation',
        'final_response',
        'evidence',
        'audit',
        'sso_audit',
        'notification'
      ])
    }
  )

  it.each([
    { endpoint: admin().endpoints.banUser, kind: 'account_banned' },
    { endpoint: admin().endpoints.setRole, kind: 'system_role_changed' }
  ])(
    'emits target evidence only for successful $endpoint.path responses',
    async ({ endpoint, kind }) => {
      function makeRequest() {
        return new Request(`https://example.test/api/auth${endpoint.path}`, {
          method: 'POST',
          body: JSON.stringify({ userId: 'usr_target', role: 'user' })
        })
      }
      const success = await handleAuth(makeRequest())
      expect(success.status).toBe(200)
      expect(state.evidence).toHaveBeenCalledExactlyOnceWith(kind, 'usr_target')
      state.evidence.mockClear()
      state.plugin.mockReturnValue(Effect.succeed(new Response('{}', { status: 400 })))
      const failure = await handleAuth(makeRequest())
      expect(failure.status).toBe(400)
      expect(state.evidence).not.toHaveBeenCalled()
    }
  )

  it('resolves the actual admin endpoint sessionToken before deletion and shares its target', async () => {
    const endpoint = admin().endpoints.revokeUserSession
    state.plugin.mockImplementation(() => {
      expect(state.findSession).toHaveBeenCalledWith('target-token')
      state.findSession.mockResolvedValue(null)
      return Effect.succeed(new Response('{}'))
    })
    const response = await handleAuth(
      new Request(`https://example.test/api/auth${endpoint.path}`, {
        method: 'POST',
        body: JSON.stringify({ sessionToken: 'target-token', userId: 'untrusted' })
      })
    )
    expect(response.status).toBe(200)
    expect(state.audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ actorUserId: 'usr_actor', targetUserId: 'usr_target' })
    )
    expect(state.evidence).toHaveBeenCalledWith('sessions_revoked', 'usr_target')
    expect(state.findSession).toHaveBeenCalledOnce()
  })

  it('refuses destructive plugin calls when the token target lookup fails', async () => {
    state.findSession.mockRejectedValue(new Error('database unavailable'))
    const endpoint = admin().endpoints.revokeUserSession
    const response = await handleAuth(
      new Request(`https://example.test/api/auth${endpoint.path}`, {
        method: 'POST',
        body: JSON.stringify({ sessionToken: 'target-token' })
      })
    )
    expect(response.status).toBe(503)
    expect(state.plugin).not.toHaveBeenCalled()
    expect(state.evidence).not.toHaveBeenCalled()
  })

  it.each(['{', JSON.stringify({ sessionToken: 42 })])(
    'reports unreadable token bodies in audit diagnostics while preserving the plugin rejection: %s',
    async (body) => {
      const endpoint = admin().endpoints.revokeUserSession
      const rejection = new Response('{}', { status: 400 })
      state.plugin.mockReturnValue(Effect.succeed(rejection))

      const response = await handleAuth(
        new Request(`https://example.test/api/auth${endpoint.path}`, {
          method: 'POST',
          body
        })
      )

      const canonical = lines.find((line) => line.message === 'auth.request')
      expect(canonical?.annotations).toMatchObject({
        authAuditBodyErrorTag: 'AuthAuditBodyUnreadable'
      })
      expect(canonical?.annotations).not.toHaveProperty('authAuditBodyError')
      expect(response).toBe(rejection)
      expect(state.plugin).toHaveBeenCalledOnce()
      expect(state.audit).toHaveBeenCalledOnce()
      expect(state.findSession).not.toHaveBeenCalled()
      expect(state.evidence).not.toHaveBeenCalled()
    }
  )

  it('returns a pre-handler refusal without running the plugin or post handlers', async () => {
    // A workspace mutation on the plugin's own HTTP surface: the guard
    // refuses it as a capability route.
    const response = await handleAuth(request('/api/auth/organization/update'))

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toEqual({
      code: 'capability_route_required'
    })
    expect(
      lines.find((line) => line.message === 'auth.request')?.annotations
    ).toMatchObject({ outcome: 'capability_route_required' })
    expect(state.plugin).not.toHaveBeenCalled()
    expect(state.twoFactor).not.toHaveBeenCalled()
    expect(state.audit).not.toHaveBeenCalled()
    expect(state.ssoAudit).not.toHaveBeenCalled()
    expect(state.notification).not.toHaveBeenCalled()
    expect(state.evidence).not.toHaveBeenCalled()
  })

  it('runs post-handler processing after the guard allows the plugin response', async () => {
    const response = await handleAuth(request('/api/auth/sign-out'))

    expect(response.status).toBe(200)
    expect(state.plugin).toHaveBeenCalledOnce()
    expect(state.twoFactor).toHaveBeenCalledOnce()
    expect(state.audit).toHaveBeenCalledOnce()
    expect(state.ssoAudit).toHaveBeenCalledOnce()
    expect(state.notification).toHaveBeenCalledOnce()
    expect(state.evidence).toHaveBeenCalledWith('sessions_revoked', 'usr_actor')
  })
})

describe('the Turnstile gate', () => {
  const gated = [
    '/api/auth/sign-up/email',
    '/api/auth/sign-in/magic-link',
    '/api/auth/email-otp/send-verification-otp',
    '/api/auth/request-password-reset',
    '/api/auth/email-otp/request-password-reset',
    '/api/auth/send-verification-email'
  ]

  it('verifies every mail-an-address send and refuses a rejected challenge', async () => {
    state.turnstile.rejected = true
    for (const path of gated) {
      state.plugin.mockClear()
      const response = await handleAuth(request(path, { 'x-turnstile-token': 'tok' }))
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ code: 'captcha_rejected' })
      expect(state.plugin).not.toHaveBeenCalled()
    }
    expect(state.turnstileTokens).toEqual(gated.map(() => 'tok'))
  })

  it('refuses with 503 when siteverify itself is unreachable', async () => {
    state.turnstile.unavailable = true
    const response = await handleAuth(
      request('/api/auth/request-password-reset', { 'x-turnstile-token': 'tok' })
    )
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ code: 'captcha_unavailable' })
  })

  it('stays inactive with the provider unconfigured, token or not', async () => {
    for (const path of gated) {
      state.plugin.mockClear()
      const response = await handleAuth(request(path))
      expect(response.status).toBe(200)
      expect(state.plugin).toHaveBeenCalledOnce()
    }
    // The gate still asked — `inactive` is the verifier's answer, not a
    // skipped check — with the empty token an unconfigured screen sends.
    expect(state.turnstileTokens).toEqual(gated.map(() => ''))
  })

  it('leaves the sign-in and code-verification hops ungated', async () => {
    // A challenge on the sign-in hop would break password managers and the
    // programmatic clients; the rate limiter caps those instead.
    state.turnstile.rejected = true
    for (const path of [
      '/api/auth/sign-in/email',
      '/api/auth/sign-in/email-otp',
      '/api/auth/email-otp/verify-email',
      '/api/auth/email-otp/reset-password'
    ]) {
      state.plugin.mockClear()
      const response = await handleAuth(request(path))
      expect(response.status).toBe(200)
      expect(state.plugin).toHaveBeenCalledOnce()
    }
    expect(state.turnstileTokens).toEqual([])
  })
})
