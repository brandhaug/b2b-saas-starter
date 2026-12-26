import { Effect, Layer, Logger, Schema } from 'effect'
import { WideEventLoggerLive, withRequestScope } from '@b2b-saas-starter/logger'
import { render } from 'react-email'
import { describe, expect, it, vi } from '@effect/vitest'
import {
  EmailDispatcher,
  EmailSendError,
  LogEmailDispatcherLayer,
  makeCloudflareEmailDispatcherLayer,
  type SendEmailBinding,
  type SendEmailResult,
  type SendEmailBuilderArgs
} from './index.ts'
import {
  BackupCodesRotatedEmail,
  MagicLinkEmail,
  OneTimeCodeEmail,
  PasswordChangedEmail,
  PasswordResetEmail,
  WorkspaceInvitationEmail
} from './templates.tsx'

const decodeLogJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

describe('EmailDispatcher', () => {
  // oxlint-disable-next-line effect/noAsyncFunction -- exercise production console output outside the test runtime's log suppression
  it('emits one canonical provider event without email contents', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      // oxlint-disable-next-line starter/no-run-promise-in-tests, effect/noAsyncFunction -- real runtime console serialization is the boundary under test
      const result = await Effect.runPromise(
        withRequestScope(
          { service: 'background', event: 'email.send' },
          Effect.gen(function* () {
            const dispatcher = yield* EmailDispatcher
            return yield* dispatcher.send({
              from: 'sender-private@example.com',
              to: 'recipient-private@example.com',
              subject: 'private-subject',
              element: MagicLinkEmail({
                url: 'https://example.com/?token=private-token'
              })
            })
          })
        ).pipe(
          Effect.provide(
            makeCloudflareEmailDispatcherLayer({
              send: () => Promise.resolve({ messageId: 'private-provider-id' })
            }).pipe(Layer.provideMerge(WideEventLoggerLive))
          )
        )
      )
      expect(result.providerMessageId).toBe('private-provider-id')
      expect(output).toHaveBeenCalledTimes(1)
      const serialized = String(output.mock.calls[0]?.[0])
      expect(decodeLogJson(serialized)).toMatchObject({
        annotations: { emailTransport: 'cloudflare-email', status: 'ok' }
      })
      expect(serialized).not.toContain('private')
    } finally {
      output.mockRestore()
    }
  })

  it.effect('logs delivery when no binding is configured', () => {
    const messages: Array<unknown> = []
    const capture = Logger.layer([
      Logger.make(({ message }) => {
        messages.push(message)
      })
    ])
    return Effect.gen(function* () {
      const dispatcher = yield* EmailDispatcher
      const result = yield* dispatcher.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'You are invited',
        element: WorkspaceInvitationEmail({
          workspaceName: 'Starter Lab',
          inviteUrl: 'https://example.com/accept'
        })
      })
      expect(result).toEqual({
        mode: 'log',
        to: 'user@example.com',
        subject: 'You are invited'
      })
      expect(messages).toContainEqual([
        'email.dispatched',
        expect.objectContaining({
          mode: 'log',
          text: expect.stringContaining('https://example.com/accept')
        })
      ])
    }).pipe(Effect.provide(Layer.merge(LogEmailDispatcherLayer, capture)))
  })

  it.effect('logs instead of failing when no sender address resolves', () => {
    const send = vi.fn<(message: SendEmailBuilderArgs) => Promise<SendEmailResult>>(
      () => Promise.resolve({ messageId: 'cfmsg_unused' })
    )

    return Effect.gen(function* () {
      const dispatcher = yield* EmailDispatcher
      // An unconfigured sender is the Optional Provider Module's inactive
      // posture (ADR 0014), not a permanent send failure.
      const result = yield* dispatcher.send({
        to: 'user@example.com',
        subject: 'You are invited',
        element: WorkspaceInvitationEmail({
          workspaceName: 'Starter Lab',
          inviteUrl: 'https://example.com/accept'
        })
      })

      expect(result.mode).toBe('log')
      expect(result.providerMessageId).toBeUndefined()
      expect(send).not.toHaveBeenCalled()
    }).pipe(Effect.provide(makeCloudflareEmailDispatcherLayer({ send })))
  })

  it.effect('renders both html and text, then forwards to the binding', () => {
    const send = vi.fn<(message: SendEmailBuilderArgs) => Promise<SendEmailResult>>(
      () => Promise.resolve({ messageId: 'cfmsg_123' })
    )
    const binding: SendEmailBinding = { send }

    return Effect.gen(function* () {
      const dispatcher = yield* EmailDispatcher
      const result = yield* dispatcher.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Hello from the starter',
        element: WorkspaceInvitationEmail({
          workspaceName: 'Acme',
          inviteUrl: 'https://example.com/accept'
        })
      })

      expect(send).toHaveBeenCalledTimes(1)
      const sent = send.mock.calls[0]?.[0]
      expect(sent?.from).toBe('noreply@example.com')
      expect(sent?.to).toBe('user@example.com')
      expect(sent?.subject).toBe('Hello from the starter')
      expect(sent?.html).toContain('Acme')
      expect(sent?.html).toContain('https://example.com/accept')
      expect(sent?.html).toContain(
        'https://b2b-saas-starter-web.brandhaug.workers.dev/assets/starter-logo.png'
      )
      expect(sent?.html).toContain('alt="B2B SaaS Starter"')
      expect(sent?.text?.toLowerCase()).toContain('acme')
      expect(result.mode).toBe('cloudflare-email')
      expect(result.providerMessageId).toBe('cfmsg_123')
    }).pipe(Effect.provide(makeCloudflareEmailDispatcherLayer(binding)))
  })

  it.effect('classifies and sanitizes provider failures', () => {
    const cases = [
      { code: 'E_RECIPIENT_SUPPRESSED', kind: 'suppressed' },
      { code: 'E_SENDER_NOT_VERIFIED', kind: 'permanent' },
      { code: 'E_RATE_LIMIT_EXCEEDED', kind: 'transient' },
      { code: 'E_INTERNAL_SERVER_ERROR', kind: 'ambiguous' },
      { code: 'E_NEW_FAILURE', kind: 'ambiguous' },
      { code: undefined, kind: 'ambiguous' }
    ] satisfies ReadonlyArray<{
      readonly code: string | undefined
      readonly kind: 'suppressed' | 'permanent' | 'transient' | 'ambiguous'
    }>

    return Effect.gen(function* () {
      for (const { code, kind } of cases) {
        function rejection() {
          if (code === undefined) {
            return Promise.reject(new Error('secret recipient and rendered body'))
          }
          return Promise.reject({ code, message: 'secret recipient and rendered body' })
        }
        const send = vi.fn(rejection)
        const error = yield* Effect.flip(
          Effect.gen(function* () {
            const dispatcher = yield* EmailDispatcher
            yield* dispatcher.send({
              from: 'noreply@example.com',
              to: 'user@example.com',
              subject: 'Failure test',
              element: WorkspaceInvitationEmail({
                workspaceName: 'Acme',
                inviteUrl: 'https://example.com/accept'
              })
            })
          }).pipe(Effect.provide(makeCloudflareEmailDispatcherLayer({ send })))
        )

        expect(error).toBeInstanceOf(EmailSendError)
        if (error._tag === 'EmailSendError') {
          expect(error.failureKind).toBe(kind)
          expect(error).toMatchObject({ message: `email send failed: ${kind}` })
          expect(error.providerCode).toBe(code)
        }
      }
    })
  })
})

describe('OneTimeCodeEmail', () => {
  // The purposes the starter's UI sends; `change-email` has no UI surface.
  type SentPurpose = 'sign-in' | 'email-verification' | 'forget-password'
  type PurposeCase = { readonly purpose: SentPurpose; readonly heading: string }

  describe.each([
    { purpose: 'sign-in', heading: 'Sign in to B2B SaaS Starter' },
    { purpose: 'email-verification', heading: 'Verify your email address' },
    { purpose: 'forget-password', heading: 'Reset your password' }
  ] satisfies ReadonlyArray<PurposeCase>)(
    'the $purpose code',
    ({ purpose, heading }) => {
      it.effect('renders the code and its purpose in both bodies', () =>
        Effect.gen(function* () {
          const html = yield* Effect.promise(() =>
            render(OneTimeCodeEmail({ code: '034135', purpose }))
          )
          const text = yield* Effect.promise(() =>
            render(OneTimeCodeEmail({ code: '034135', purpose }), { plainText: true })
          )
          // The code itself is the payload: it must survive both renders intact.
          expect(html).toContain('034135')
          expect(text).toContain('034135')
          expect(html).toContain(heading)
          // react-email's plain-text pass uppercases headings.
          expect(text.toLowerCase()).toContain(heading.toLowerCase())
          // The stated limits are the plugin's own; the copy is where a drift
          // between them and the email would be caught first.
          expect(text).toContain('ten minutes')
          expect(text).toContain('three failed attempts')
        })
      )
    }
  )
})

describe('MagicLinkEmail', () => {
  it.effect('renders html and text that both carry the sign-in link', () => {
    const send = vi.fn<(message: SendEmailBuilderArgs) => Promise<SendEmailResult>>(
      () => Promise.resolve({ messageId: 'cfmsg_magic_link' })
    )

    return Effect.gen(function* () {
      const dispatcher = yield* EmailDispatcher
      yield* dispatcher.send({
        from: 'noreply@example.com',
        to: 'user@example.com',
        subject: 'Your sign-in link',
        element: MagicLinkEmail({
          url: 'http://localhost:3071/api/auth/magic-link/verify?token=tok'
        })
      })

      const sent = send.mock.calls[0]?.[0]
      expect(sent?.html).toContain(
        'http://localhost:3071/api/auth/magic-link/verify?token=tok'
      )
      expect(sent?.html).toContain('ten minutes')
      expect(sent?.text).toContain(
        'http://localhost:3071/api/auth/magic-link/verify?token=tok'
      )
    }).pipe(Effect.provide(makeCloudflareEmailDispatcherLayer({ send })))
  })
})

describe('PasswordResetEmail', () => {
  it.effect('names the thirty-minute window the auth config pins', () =>
    Effect.gen(function* () {
      const text = yield* Effect.promise(() =>
        render(PasswordResetEmail({ url: 'http://localhost:3071/x' }), {
          plainText: true
        })
      )
      // `resetPasswordTokenExpiresIn: 60 * 30` in packages/auth — the copy
      // is where a drift between the config and the promise would surface.
      expect(text).toContain('thirty minutes')
      expect(text).not.toContain('hour')
    })
  )
})

describe('PasswordChangedEmail', () => {
  describe.each([
    {
      via: 'reset',
      heading: 'Your password was reset',
      flow: 'was just reset.'
    },
    {
      via: 'password-change',
      heading: 'Your password was changed',
      flow: 'changed from your account'
    }
  ] satisfies ReadonlyArray<{
    readonly via: 'reset' | 'password-change'
    readonly heading: string
    readonly flow: string
  }>)('the $via flow', ({ via, heading, flow }) => {
    it.effect('names what happened', () =>
      Effect.gen(function* () {
        const html = yield* Effect.promise(() => render(PasswordChangedEmail({ via })))
        const text = yield* Effect.promise(() =>
          render(PasswordChangedEmail({ via }), { plainText: true })
        )
        expect(html).toContain(heading)
        expect(text.toLowerCase()).toContain(heading.toLowerCase())
        expect(text).toContain(flow)
      })
    )
  })

  it.effect(
    'renders no action link — a sign-in button in this email is a phishing assist',
    () =>
      Effect.gen(function* () {
        const html = yield* Effect.promise(() =>
          render(PasswordChangedEmail({ via: 'reset' }))
        )
        expect(html).not.toContain('href=')
      })
  )
})

describe('BackupCodesRotatedEmail', () => {
  it.effect('warns that the previously saved codes stopped working, with no link', () =>
    Effect.gen(function* () {
      const text = yield* Effect.promise(() =>
        render(BackupCodesRotatedEmail(), { plainText: true })
      )
      expect(text).toContain('stopped working')
      const html = yield* Effect.promise(() => render(BackupCodesRotatedEmail()))
      expect(html).not.toContain('href=')
    })
  )
})
