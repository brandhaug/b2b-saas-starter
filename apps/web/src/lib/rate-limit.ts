import {
  clientKey,
  makeRateLimiter,
  type CloudflareRateLimit,
  type RateLimiterInterface as GenericRateLimiterInterface
} from '@b2b-saas-starter/rate-limit'
import {
  webFallbackLimits,
  webRateLimitBindingNames,
  type WebRateLimitBindingName,
  type WebRateLimitBucket
} from '@b2b-saas-starter/infra'
import { Context, Layer } from 'effect'

export type RateLimitBindings = Readonly<
  Partial<Record<WebRateLimitBindingName, CloudflareRateLimit>>
>

export { clientKey }

export type RateLimiterInterface = GenericRateLimiterInterface<WebRateLimitBucket>

export class RateLimiter extends Context.Service<RateLimiter, RateLimiterInterface>()(
  '@b2b-saas-starter/web/RateLimiter'
) {}

/**
 * Path suffixes that carry credential material and so land in the tight
 * `auth_sign_in` bucket: password and username sign-in, the magic-link send,
 * the email one-time-code endpoints, and the second-factor check — sending a
 * code or a link is an email-sending primitive, and verifying a code, a link
 * or a TOTP is a guessable-credential check, so all sit in the same bucket as
 * a password guess (ADR 0030). The password-reset request joins them in
 * either spelling: the link flow and its `/email-otp` sibling are the same
 * mail-an-arbitrary-address primitive.
 *
 * The twoFactor plugin's own `otp` method is off in `packages/auth` (TOTP
 * only), so there is no `/two-factor/send-otp` to bucket.
 */
const AUTH_SIGN_IN_SUFFIXES = [
  '/sign-in/email',
  '/sign-in/username',
  '/sign-in/magic-link',
  '/sign-in/email-otp',
  '/email-otp/send-verification-otp',
  '/email-otp/verify-email',
  // The second factor is a six-digit guessable secret; the hop that checks it
  // is as brute-forceable as the password hop that precedes it.
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  // Suffix-matched so both the link flow (`/request-password-reset`) and
  // `/email-otp/request-password-reset` land here — the same reuse-by-suffix
  // the audit exchange table applies to this pair.
  '/request-password-reset',
  '/send-verification-email',
  '/email-otp/reset-password'
]

/**
 * Bucket selection for an auth request: credential sign-in and one-time-code
 * endpoints land in `auth_sign_in`; other POSTs in `auth_write`; everything
 * else in `auth_read`.
 */
export function authRateLimitBucket(
  method: string,
  pathname: string
): WebRateLimitBucket {
  if (method === 'POST') {
    for (const suffix of AUTH_SIGN_IN_SUFFIXES) {
      if (pathname.endsWith(suffix)) {
        return 'auth_sign_in'
      }
    }
  }
  return method === 'POST' ? 'auth_write' : 'auth_read'
}

export function makeRateLimiterLayer(env: RateLimitBindings): Layer.Layer<RateLimiter> {
  return Layer.succeed(RateLimiter)(
    makeRateLimiter({
      binding: (bucket) => env[webRateLimitBindingNames[bucket]],
      fallbackLimits: webFallbackLimits
    })
  )
}
