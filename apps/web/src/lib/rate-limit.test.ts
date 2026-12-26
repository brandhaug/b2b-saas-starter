import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  authRateLimitBucket,
  clientKey,
  makeRateLimiterLayer,
  RateLimiter
} from './rate-limit'

function request(headers: Record<string, string>): Request {
  return new Request('http://localhost:3071/api/auth/sign-in', { headers })
}

describe('rate limiter fallback (no Cloudflare bindings)', () => {
  for (const [bucket, limit] of [
    ['auth_write', 20],
    ['auth_sign_in', 5]
  ] as const) {
    it.effect(`enforces the ${bucket} limit across per-request layer rebuilds`, () =>
      Effect.gen(function* () {
        function take(key: string) {
          return Effect.flatMap(RateLimiter, (limiter) =>
            limiter.take({ bucket, key })
          ).pipe(Effect.provide(makeRateLimiterLayer({})))
        }
        const key = `test-${Date.now()}-${Math.random()}`
        for (let index = 0; index < limit; index += 1) {
          expect(yield* take(key)).toBe(true)
        }
        expect(yield* take(key)).toBe(false)
        expect(yield* take(`${key}-other`)).toBe(true)
      })
    )
  }
})

describe('authRateLimitBucket', () => {
  it.each([
    ['POST', '/api/auth/sign-in/email', 'auth_sign_in'],
    ['POST', '/api/auth/sign-in/username', 'auth_sign_in'],
    // Email one-time codes are credential material: sending and verifying
    // them sit in the same tight bucket as a password guess.
    ['POST', '/api/auth/sign-in/email-otp', 'auth_sign_in'],
    ['POST', '/api/auth/email-otp/send-verification-otp', 'auth_sign_in'],
    ['POST', '/api/auth/email-otp/verify-email', 'auth_sign_in'],
    // The link-based reset send: same mail-an-arbitrary-address primitive as
    // its /email-otp sibling, so the same tight bucket.
    ['POST', '/api/auth/request-password-reset', 'auth_sign_in'],
    ['POST', '/api/auth/email-otp/request-password-reset', 'auth_sign_in'],
    ['POST', '/api/auth/email-otp/reset-password', 'auth_sign_in'],
    // The second factor is a six-digit guessable secret, so its verification
    // hops share the sign-in budget with the password hop before them.
    ['POST', '/api/auth/two-factor/verify-totp', 'auth_sign_in'],
    ['POST', '/api/auth/two-factor/verify-backup-code', 'auth_sign_in'],
    // Session-management and other POSTs keep the generic write bucket.
    ['POST', '/api/auth/list-sessions', 'auth_write'],
    ['POST', '/api/auth/two-factor/enable', 'auth_write'],
    ['GET', '/api/auth/get-session', 'auth_read']
  ])('%s %s → %s', (method, pathname, expected) => {
    expect(authRateLimitBucket(method, pathname)).toBe(expected)
  })
})

describe('clientKey', () => {
  it('uses cf-connecting-ip and ignores attacker-controlled x-forwarded-for', () => {
    const key = clientKey(
      request({
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': '198.51.100.1, 10.0.0.1'
      })
    )
    expect(key).toBe('203.0.113.7')
  })

  it('falls back to a per-path shared bucket with no client ip', () => {
    const key = clientKey(request({ 'x-forwarded-for': '198.51.100.1' }))
    expect(key).toBe('unkeyed:/api/auth/sign-in')
  })
})
