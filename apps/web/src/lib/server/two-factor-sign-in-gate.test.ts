import { vi } from 'vite-plus/test'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'

import {
  enforceTwoFactorSignIn,
  isEmailOtpSignIn,
  isMagicLinkVerify,
  isSessionMintingSuccess,
  twoFactorRefusal
} from './two-factor-sign-in-gate'

const testAuth = vi.hoisted(async () => {
  const { Context } = await import('effect')
  return Context.Service<{
    api: {
      signOut: () => Effect.Effect<
        never,
        { readonly _tag: string; readonly message: string }
      >
    }
  }>('TwoFactorGateTest')
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- Only the sign-out port is needed for this failure path.
vi.mock('@b2b-saas-starter/auth', async () => ({ Auth: { Tag: await testAuth } }))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Use a real Effect runtime to exercise the gate's own failure reporting.
vi.mock('../auth-runtime', async () => {
  const { Layer, ManagedRuntime } = await import('effect')
  const runtime = ManagedRuntime.make(
    Layer.succeed(await testAuth)({
      api: {
        signOut: () => Effect.fail({ _tag: 'SignOutFailed', message: 'PRIVATE_TOKEN' })
      }
    })
  )
  return { authAvailability: () => ({ available: true, runtime }) }
})
// oxlint-disable-next-line starter/no-vite-module-mocking -- The post-handler gate reads this minted session outside the request cache.
vi.mock('./auth-session-read', () => ({
  readSessionForCookie: async () => ({ user: { twoFactorEnabled: true } })
}))

const EMAIL_OTP = { method: 'POST', pathname: '/api/auth/sign-in/email-otp' }
const MAGIC_LINK = { method: 'GET', pathname: '/api/auth/magic-link/verify' }

it.live(
  'reports a failed revocation once without leaking credentials or returning the minted session',
  () =>
    Effect.gen(function* () {
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const response = yield* enforceTwoFactorSignIn(
          EMAIL_OTP,
          new Response(null, {
            headers: { 'set-cookie': 'better-auth.session_token=PRIVATE_TOKEN; Path=/' }
          })
        )
        expect(response?.status).toBe(403)
        expect(response?.headers.getSetCookie()).toEqual([])
        const reports = logs.mock.calls
          .map(([line]) => String(line))
          .filter((line) => line.includes('auth.two_factor_gate'))
        expect(reports).toHaveLength(1)
        expect(reports[0]).toContain('"ERROR"')
        expect(reports[0]).not.toContain('PRIVATE_TOKEN')
      } finally {
        logs.mockRestore()
      }
    })
)

describe('path matchers', () => {
  it('matches the two mailbox-only sign-ins and nothing else', () => {
    expect(isEmailOtpSignIn(EMAIL_OTP)).toBe(true)
    expect(isMagicLinkVerify(MAGIC_LINK)).toBe(true)
    // The credential path is not this gate's — the plugin's own challenge
    // hop covers it.
    expect(
      isEmailOtpSignIn({ method: 'POST', pathname: '/api/auth/sign-in/email' })
    ).toBe(false)
    expect(
      isMagicLinkVerify({ method: 'POST', pathname: '/api/auth/magic-link/verify' })
    ).toBe(false)
    expect(
      isEmailOtpSignIn({ method: 'GET', pathname: '/api/auth/sign-in/email-otp' })
    ).toBe(false)
    // The passkey bypass is deliberate (ADR 0056) and stays ungated.
    expect(
      isEmailOtpSignIn({
        method: 'POST',
        pathname: '/api/auth/passkey/verify-authentication'
      })
    ).toBe(false)
  })
})

describe('isSessionMintingSuccess', () => {
  it.each([
    { method: 'GET', pathname: '/api/auth/verify-email' },
    { method: 'POST', pathname: '/api/auth/email-otp/verify-email' }
  ])('gates mailbox verification session creation: $pathname', (exchange) => {
    expect(isSessionMintingSuccess(exchange, new Response(null, { status: 200 }))).toBe(
      true
    )
    expect(isSessionMintingSuccess(exchange, new Response(null, { status: 400 }))).toBe(
      false
    )
    expect(twoFactorRefusal(exchange)?.status).toBe(
      exchange.method === 'GET' ? 302 : 403
    )
    expect(twoFactorRefusal(exchange)?.headers.getSetCookie()).toHaveLength(0)
  })

  it('takes only success shapes — every failure passes through untouched', () => {
    expect(
      isSessionMintingSuccess(EMAIL_OTP, new Response(null, { status: 200 }))
    ).toBe(true)
    // The plugin's own failures (wrong code, unknown address, lockout).
    expect(
      isSessionMintingSuccess(EMAIL_OTP, new Response(null, { status: 400 }))
    ).toBe(false)
    expect(
      isSessionMintingSuccess(EMAIL_OTP, new Response(null, { status: 403 }))
    ).toBe(false)
    expect(
      isSessionMintingSuccess(MAGIC_LINK, new Response(null, { status: 302 }))
    ).toBe(true)
    expect(
      isSessionMintingSuccess(MAGIC_LINK, new Response(null, { status: 400 }))
    ).toBe(false)
    // Other exchanges never reach a refusal, whatever they answer.
    expect(
      isSessionMintingSuccess(
        { method: 'POST', pathname: '/api/auth/sign-in/email' },
        new Response(null, { status: 200 })
      )
    ).toBe(false)
  })
})

describe('twoFactorRefusal', () => {
  it('answers the code path with the better-call error body convention', async () => {
    const response = twoFactorRefusal(EMAIL_OTP)
    expect(response?.status).toBe(403)
    expect(response?.headers.get('content-type')).toBe(
      'application/json; charset=utf-8'
    )
    expect(await response?.json()).toEqual({
      code: 'two_factor_required',
      message:
        'This account uses two-factor authentication. Sign in with your password and authenticator.'
    })
  })

  it('answers the link path with the redirect the sign-in page already renders', () => {
    const response = twoFactorRefusal(MAGIC_LINK)
    expect(response?.status).toBe(302)
    expect(response?.headers.get('location')).toBe('/sign-in?error=two_factor_required')
  })

  it('carries no Set-Cookie — the minted session must not survive its refusal', () => {
    expect(twoFactorRefusal(EMAIL_OTP)?.headers.getSetCookie()).toHaveLength(0)
    expect(twoFactorRefusal(MAGIC_LINK)?.headers.getSetCookie()).toHaveLength(0)
  })

  it('stays null for exchanges it does not govern', () => {
    expect(
      twoFactorRefusal({ method: 'POST', pathname: '/api/auth/sign-in/email' })
    ).toBeNull()
    expect(
      twoFactorRefusal({
        method: 'POST',
        pathname: '/api/auth/passkey/verify-authentication'
      })
    ).toBeNull()
  })
})
