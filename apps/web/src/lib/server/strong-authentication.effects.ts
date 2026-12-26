import { attemptPromise } from '@b2b-saas-starter/failure/narrowing'
import { type Session } from '@b2b-saas-starter/auth'
import {
  StrongAuthentication,
  type StrongAuthenticationInput,
  StrongAuthenticationRequired
} from '@b2b-saas-starter/capabilities/governance/strong-authentication'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { Duration, Effect, Exit, Option, Schema } from 'effect'
import { runCapabilities } from '../capabilities'
import { memoizePerRequest } from '../observability'
import { requireRequestSession } from './auth'
import { sessionCall } from './plugin-call'
import { RateLimiter, makeRateLimiterLayer } from '../rate-limit'
import { env } from 'cloudflare:workers'

/** The subtree gate and all page permissions share a successful read for one request and session. */
export const strongAuthenticationStatusFor = Effect.fn('WebAuthentication.status')(
  function* (input: StrongAuthenticationInput) {
    const authentication = yield* StrongAuthentication
    const cached = yield* Effect.cachedWithTTL(authentication.status(input), (exit) =>
      Exit.isSuccess(exit) ? Duration.infinity : Duration.zero
    )
    const key = JSON.stringify([input.userId, input.sessionId])
    const status = yield* Effect.promise(() =>
      memoizePerRequest(`strong-authentication.status:${key}`, () =>
        // oxlint-disable-next-line effect/noNewPromise -- the request memo accepts a promise. Keep the evidence effect in the caller's runtime.
        Promise.resolve(cached)
      )
    )
    return yield* status
  }
)

export const requireWorkspaceAuthentication = Effect.fn(
  'WebAuthentication.requireWorkspace'
)(function* (input: StrongAuthenticationInput, requirement: 'recent' | 'qualified') {
  const status = yield* strongAuthenticationStatusFor(input)
  if (!status[requirement]) {
    return yield* new StrongAuthenticationRequired()
  }
})

export async function readStrongAuthenticationStatus() {
  const session = await requireRequestSession()
  return runCapabilities(
    strongAuthenticationStatusFor({
      userId: session.user.id,
      sessionId: session.session.id
    })
  )
}

export function requireStrongAuthentication(session: Session) {
  return runCapabilities(
    Effect.flatMap(StrongAuthentication, (authentication) =>
      authentication.require({ userId: session.user.id, sessionId: session.session.id })
    )
  )
}

export function requireRecentAuthentication(session: Session) {
  return runCapabilities(
    Effect.flatMap(StrongAuthentication, (authentication) =>
      authentication.requireRecent({
        userId: session.user.id,
        sessionId: session.session.id
      })
    )
  )
}

export async function verifyCurrentPassword(password: string): Promise<boolean> {
  const session = await requireRequestSession()
  if (session.session.impersonatedBy) {
    return false
  }
  return runCapabilities(
    Effect.gen(function* () {
      const limiter = yield* RateLimiter
      if (!(yield* limiter.take({ bucket: 'auth_sign_in', key: session.user.id }))) {
        return false
      }
      return yield* checkCurrentPassword(password)
    }).pipe(Effect.provide(makeRateLimiterLayer(env)), Effect.scoped)
  )
}

const STRONG_AUTHENTICATION = 'strong-authentication'

/** The plugin's code for a password that does not match the account's. */
const INVALID_PASSWORD = 'INVALID_PASSWORD'

const PluginStatus = Schema.Struct({ statusCode: Schema.Finite })
const decodePluginStatus = Schema.decodeUnknownOption(PluginStatus)

/** Why the check failed, in code-owned terms: the plugin's message stays out. */
type PasswordCheckFailure = {
  readonly reason:
    | 'plugin_rate_limited'
    | 'plugin_session_rejected'
    | 'plugin_failed'
    | 'auth_store_unavailable'
}

/** The plugin's status as a code-owned class; `statusCode` belongs to the request's own event. */
function pluginFailure(statusCode: number): PasswordCheckFailure {
  if (statusCode === 429) {
    return { reason: 'plugin_rate_limited' }
  }
  if (statusCode === 401 || statusCode === 403) {
    return { reason: 'plugin_session_rejected' }
  }
  return { reason: 'plugin_failed' }
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the plugin rejects with an unknown value; only its decoded status is read
function passwordCheckFailure(thrown: unknown): PasswordCheckFailure {
  return Option.match(decodePluginStatus(thrown), {
    onNone: () => ({ reason: 'auth_store_unavailable' }),
    onSome: ({ statusCode }) => pluginFailure(statusCode)
  })
}

/**
 * Only the plugin's `INVALID_PASSWORD` is a wrong password. Every other
 * failure — its 5xx, its own 429, a 401 for a session that expired
 * mid-ceremony, a D1 throw or a missing binding — is the check failing, which
 * the page must not present as a wrong password.
 */
function checkCurrentPassword(
  password: string
): Effect.Effect<boolean, CapabilityUnavailable> {
  return attemptPromise({
    try: () =>
      sessionCall((api, headers) =>
        api.verifyPassword({ body: { password }, headers }).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) => error.code === INVALID_PASSWORD,
            () => Effect.succeed(false)
          )
        )
      ),
    narrow: (thrown) =>
      new CapabilityUnavailable({
        capability: STRONG_AUTHENTICATION,
        reason: passwordCheckFailure(thrown).reason
      })
  }).pipe(
    Effect.tapError((error) =>
      annotateWideEvent({ capability: error.capability, reason: error.reason })
    )
  )
}
