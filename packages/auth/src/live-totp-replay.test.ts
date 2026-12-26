import { afterAll, beforeAll, expect, it } from '@effect/vitest'
import { Effect, Result, type Layer } from 'effect'
import { cookieHeader, cookiePairs } from 'effectful-better-auth'
import { Auth } from './index.ts'
import { nextTotpCode } from './test-totp.ts'
import {
  enableTotp,
  buildAuthLayer,
  provisionAuthD1,
  signUpSession,
  type AuthService,
  type ProvisionedAuthD1
} from './test-auth-layer.ts'

let provisioned: ProvisionedAuthD1
let authLayer: Layer.Layer<AuthService>

// oxlint-disable-next-line effect/noTestLifecycleHooks -- owns the workerd process
beforeAll(
  () =>
    // oxlint-disable-next-line starter/no-run-promise-in-tests -- lifecycle bridge for the real D1 process
    Effect.runPromise(
      Effect.gen(function* () {
        provisioned = yield* Effect.promise(() => provisionAuthD1())
        authLayer = buildAuthLayer(provisioned.db)
      })
    ),
  60_000
)
// oxlint-disable-next-line effect/noTestLifecycleHooks -- disposes the workerd process
afterAll(() => provisioned.dispose())

it.live(
  'a consumed authenticator code cannot verify again in the same or another session',
  () =>
    Effect.gen(function* () {
      const auth = yield* Auth.Tag
      const email = 'consumed-code@assurance.test'
      const password = 'correct-horse-battery-staple'
      const signup = yield* signUpSession(email)
      const { code, secret, freshCookieHeader } = yield* enableTotp(signup)
      const headers = new Headers({ cookie: freshCookieHeader })
      const sameSession = yield* Effect.result(
        auth.api.verifyTOTP({ body: { code }, headers })
      )
      expect(Result.isFailure(sameSession)).toBe(true)

      const signIn = yield* auth.full.signInEmail({ body: { email, password } })
      const challengeHeaders = new Headers({
        cookie: cookieHeader(cookiePairs(signIn.headers))
      })
      const anotherSession = yield* Effect.result(
        auth.api.verifyTOTP({ body: { code }, headers: challengeHeaders })
      )
      expect(Result.isFailure(anotherSession)).toBe(true)
      const next = yield* nextTotpCode(secret)
      const attempts = yield* Effect.forEach(
        [0, 1],
        () => Effect.result(auth.api.verifyTOTP({ body: next, headers })),
        { concurrency: 'unbounded' }
      )
      expect(attempts.filter(Result.isSuccess)).toHaveLength(1)
      expect(attempts.filter(Result.isFailure)).toHaveLength(1)
    }).pipe(Effect.provide(authLayer))
)
