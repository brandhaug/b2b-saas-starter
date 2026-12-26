import { createElement } from 'react'
import { UserId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { Database, layerFromD1 } from '@b2b-saas-starter/db/service'
import { provisionTestD1 } from '@b2b-saas-starter/db/testing'
import {
  EmailDelivery,
  type ClaimEmail
} from '@b2b-saas-starter/capabilities/email-delivery/email-delivery'
import { LiveEmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery.live'
import { expect, layer, vi } from '@effect/vitest'
import { Effect, Layer } from 'effect'

import {
  EmailDispatcher,
  makeCloudflareEmailDispatcherLayer,
  EmailSendError,
  type EmailDeliveryResult,
  type EmailMessage
} from './index.ts'
import { dispatchTrackedEmail } from './tracked.ts'
import { WorkspaceInvitationEmail } from './templates.tsx'

const recipientEmail = {
  purpose: 'notification',
  recipient: 'user@example.com',
  userId: UserId.make('usr_1'),
  workspaceId: null
} satisfies Omit<ClaimEmail, 'id'>

const message: EmailMessage = {
  to: recipientEmail.recipient,
  subject: 'A notification',
  element: WorkspaceInvitationEmail({
    workspaceName: 'Starter Lab',
    inviteUrl: 'https://example.com/invite'
  })
}

function dispatcherLayer(
  send: EmailDispatcher['Service']['send']
): Layer.Layer<EmailDispatcher> {
  return Layer.succeed(EmailDispatcher, { send })
}

/** A migrated D1 holding the account every send record references. */
const EmailDeliveryOnD1 = LiveEmailDelivery.pipe(
  Layer.provide(
    Layer.unwrap(
      Effect.gen(function* () {
        const { d1 } = yield* Effect.acquireRelease(
          Effect.promise(() => provisionTestD1()),
          (testD1) => Effect.promise(() => testD1.dispose())
        )
        const database = layerFromD1(d1)
        yield* Effect.gen(function* () {
          const db = yield* Database
          yield* db.insert(user).values({
            id: recipientEmail.userId,
            email: recipientEmail.recipient,
            name: 'Recipient'
          })
        }).pipe(Effect.provide(database))
        return database
      })
    )
  )
)

layer(EmailDeliveryOnD1, { timeout: '120 seconds' })('dispatchTrackedEmail', (it) => {
  it.effect('persists provider acceptance and suppresses a duplicate send', () => {
    const send = vi.fn(() =>
      Effect.succeed({
        mode: 'cloudflare-email',
        to: message.to,
        subject: message.subject,
        providerMessageId: 'provider_1'
      } satisfies EmailDeliveryResult)
    )

    return Effect.gen(function* () {
      const input = { ...recipientEmail, id: 'email_accepted' }
      const first = yield* dispatchTrackedEmail(input, message)
      const second = yield* dispatchTrackedEmail(input, message)
      const delivery = yield* EmailDelivery
      const record = yield* delivery.get(input.id)

      expect(first).toEqual({ status: 'accepted' })
      expect(second).toEqual({ status: 'skipped' })
      expect(send).toHaveBeenCalledTimes(1)
      expect(record).toMatchObject({
        status: 'accepted',
        providerMessageId: 'provider_1',
        acceptedAt: expect.any(String)
      })
      expect(record?.reason).toBeNull()
    }).pipe(Effect.provide(dispatcherLayer(send)))
  })

  it.effect('stores a sanitized transient outcome for a failed provider send', () => {
    const send = vi.fn(() =>
      Effect.fail(
        new EmailSendError({
          message: 'email send failed: transient',
          to: message.to,
          subject: message.subject,
          failureKind: 'transient',
          providerCode: 'E_RATE_LIMIT_EXCEEDED'
        })
      )
    )

    return Effect.gen(function* () {
      const input = { ...recipientEmail, id: 'email_transient' }
      const result = yield* Effect.result(dispatchTrackedEmail(input, message))
      const delivery = yield* EmailDelivery
      const record = yield* delivery.get(input.id)

      expect(result._tag).toBe('Failure')
      expect(record).toMatchObject({
        status: 'temporary_failure',
        reason: 'transport_unavailable'
      })
      expect(record?.providerMessageId).toBeNull()
    }).pipe(Effect.provide(dispatcherLayer(send)))
  })

  it.effect('records a terminal render failure without contacting the provider', () => {
    const send = vi.fn(() => Promise.resolve({ messageId: 'unexpected' }))
    const element = createElement(function BrokenTemplate(): never {
      throw new Error('private template text')
    })
    return Effect.gen(function* () {
      const input = { ...recipientEmail, id: 'email_render' }
      const failure = yield* Effect.flip(
        dispatchTrackedEmail(input, { ...message, element })
      )
      expect(failure._tag).toBe('EmailRenderError')
      const delivery = yield* EmailDelivery
      expect(yield* delivery.get(input.id)).toMatchObject({
        status: 'failed',
        reason: 'render_failed',
        providerMessageId: null
      })
      expect(yield* dispatchTrackedEmail(input, message)).toEqual({ status: 'skipped' })
      expect(send).not.toHaveBeenCalled()
    }).pipe(
      Effect.provide(
        makeCloudflareEmailDispatcherLayer(
          { send },
          { defaultFrom: 'sender@example.com' }
        )
      )
    )
  })

  it.effect(
    'distinguishes unknown acceptance from confirmed rejection or suppression',
    () => {
      const cases = [
        {
          id: 'email_ambiguous',
          failureKind: 'ambiguous',
          status: 'ambiguous',
          reason: 'acceptance_unknown'
        },
        {
          id: 'email_permanent',
          failureKind: 'permanent',
          status: 'failed',
          reason: 'provider_rejected'
        },
        {
          id: 'email_suppressed',
          failureKind: 'suppressed',
          status: 'suppressed',
          reason: 'provider_suppressed'
        }
      ] as const

      function runCase(current: (typeof cases)[number]) {
        return Effect.gen(function* () {
          const currentInput = { ...recipientEmail, id: current.id }
          yield* Effect.result(dispatchTrackedEmail(currentInput, message))
          const delivery = yield* EmailDelivery
          const record = yield* delivery.get(currentInput.id)
          expect(record).toMatchObject({
            status: current.status,
            reason: current.reason
          })
        }).pipe(
          Effect.provide(
            dispatcherLayer((sent) =>
              Effect.fail(
                new EmailSendError({
                  message: `email send failed: ${current.failureKind}`,
                  to: sent.to,
                  subject: sent.subject,
                  failureKind: current.failureKind,
                  providerCode: 'E_RECIPIENT_SUPPRESSED'
                })
              )
            )
          )
        )
      }

      return Effect.forEach(cases, runCase)
    }
  )
})
