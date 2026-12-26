import { it } from '@effect/vitest'
import { Effect } from 'effect'
import { withWideEventFacts } from '@b2b-saas-starter/logger'
import { UserId } from '@b2b-saas-starter/db/ids'
import { describe, expect, vi } from 'vite-plus/test'
import { type AuthExchange } from './auth-audit/exchanges'
import {
  notifyCredentialChangedEffect,
  type CredentialChangeSender
} from './credential-change-notification'

const BASE = '/api/auth'

function post(pathname: string): AuthExchange {
  return { method: 'POST', pathname: `${BASE}${pathname}` }
}

function ok(): Response {
  return new Response(null, { status: 200 })
}

describe('notifyCredentialChangedEffect', () => {
  const send = vi.fn<CredentialChangeSender>()

  function context(email?: string) {
    return email === undefined
      ? undefined
      : { actorUserId: UserId.make('usr_1'), actorEmail: email }
  }

  it.effect(
    'emails the actor on a two-factor enable and disable, naming the direction',
    () =>
      Effect.gen(function* () {
        send.mockReset().mockResolvedValue(undefined)
        yield* notifyCredentialChangedEffect(
          post('/two-factor/enable'),
          ok(),
          send,
          context('u@example.com')
        )
        expect(send).toHaveBeenCalledWith({
          email: 'u@example.com',
          change: { kind: 'two-factor', enabled: true }
        })

        yield* notifyCredentialChangedEffect(
          post('/two-factor/disable'),
          ok(),
          send,
          context('u@example.com')
        )
        expect(send).toHaveBeenCalledWith({
          email: 'u@example.com',
          change: { kind: 'two-factor', enabled: false }
        })
      })
  )

  it.effect('emails the actor on a passkey add and remove, naming the direction', () =>
    Effect.gen(function* () {
      send.mockReset().mockResolvedValue(undefined)
      yield* notifyCredentialChangedEffect(
        post('/passkey/verify-registration'),
        ok(),
        send,
        context('u@example.com')
      )
      expect(send).toHaveBeenCalledWith({
        email: 'u@example.com',
        change: { kind: 'passkey', added: true }
      })

      yield* notifyCredentialChangedEffect(
        post('/passkey/delete-passkey'),
        ok(),
        send,
        context('u@example.com')
      )
      expect(send).toHaveBeenCalledWith({
        email: 'u@example.com',
        change: { kind: 'passkey', added: false }
      })
    })
  )

  it.effect(
    'emails the actor on a backup-code rotation — saved codes die with it',
    () =>
      Effect.gen(function* () {
        send.mockReset().mockResolvedValue(undefined)
        yield* notifyCredentialChangedEffect(
          post('/two-factor/generate-backup-codes'),
          ok(),
          send,
          context('u@example.com')
        )
        expect(send).toHaveBeenCalledWith({
          email: 'u@example.com',
          change: { kind: 'backup-codes' }
        })
      })
  )

  it.effect('emails the actor on a signed-in password change', () =>
    Effect.gen(function* () {
      send.mockReset().mockResolvedValue(undefined)
      yield* notifyCredentialChangedEffect(
        post('/change-password'),
        ok(),
        send,
        context('u@example.com')
      )
      expect(send).toHaveBeenCalledWith({
        email: 'u@example.com',
        change: { kind: 'password' }
      })
    })
  )

  it.effect('stays silent on failures, sign-in exchanges, and renames', () =>
    Effect.gen(function* () {
      send.mockReset()
      yield* notifyCredentialChangedEffect(
        post('/passkey/verify-registration'),
        new Response(null, { status: 400 }),
        send,
        context('u@example.com')
      )
      // Sign-in ceremonies open a session; they change no credential.
      yield* notifyCredentialChangedEffect(
        post('/two-factor/verify-totp'),
        ok(),
        send,
        context('u@example.com')
      )
      yield* notifyCredentialChangedEffect(
        post('/passkey/verify-authentication'),
        ok(),
        send,
        context('u@example.com')
      )
      // Renaming is a label change, not a credential change.
      yield* notifyCredentialChangedEffect(
        post('/passkey/update-passkey'),
        ok(),
        send,
        context('u@example.com')
      )
      // The signed-in profile changes record audit rows but email nobody: a
      // name change is benign, and an email change mails its own verification.
      yield* notifyCredentialChangedEffect(
        post('/update-user'),
        ok(),
        send,
        context('u@example.com')
      )
      yield* notifyCredentialChangedEffect(
        post('/change-email'),
        ok(),
        send,
        context('u@example.com')
      )
      yield* notifyCredentialChangedEffect(
        post('/passkey/verify-registration'),
        ok(),
        send,
        undefined
      )
      expect(send).not.toHaveBeenCalled()
    })
  )

  it.effect(
    'preserves the response and reports only a sanitized notification failure',
    () =>
      Effect.gen(function* () {
        send.mockReset().mockRejectedValue(new Error('private provider detail'))
        const response = new Response('plugin')
        const facts: Record<string, unknown> = {}
        yield* withWideEventFacts(
          notifyCredentialChangedEffect(
            post('/two-factor/enable'),
            response,
            send,
            context('u@example.com')
          ),
          (recorded) =>
            Effect.sync(() => {
              Object.assign(facts, recorded)
            })
        )
        expect(send).toHaveBeenCalledOnce()
        expect(facts).toEqual({ authReason: 'credential_notification_failed' })
        expect(yield* Effect.promise(() => response.text())).toBe('plugin')
      })
  )
})
