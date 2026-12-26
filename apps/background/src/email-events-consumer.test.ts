import {
  emailEventsConsumerSettings,
  emailEventsQueueName
} from '@b2b-saas-starter/infra'
import { captureWorkerLogs } from './test/worker-logs.ts'
import {
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from '@b2b-saas-starter/capabilities/testing/live-harness'
import { UserId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { Database } from '@b2b-saas-starter/db/service'
import { EmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery'
import { LiveEmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery.live'
import { Predicate, DateTime, Effect, Layer } from 'effect'
import { expect, layer, vi } from '@effect/vitest'

import {
  CloudflareEmailSendingEvent,
  processEmailEventMessage
} from './email-events-consumer.ts'
import worker from './index.ts'
import { readDelivery } from './queue-consumer.ts'

const from = 'noreply@example.com'
const recipient = 'user@example.net'

type EventOptions = {
  readonly type?: string
  readonly sourceType?: string
  readonly sourceDomain?: string
  readonly eventId?: string
  readonly messageId?: string
  readonly sender?: string
  readonly deliveryStatus?: string
  readonly terminal?: boolean
  readonly bounceType?: 'hard' | 'soft'
  readonly rejectionReason?: string
}

function event(options: EventOptions = {}) {
  const payload = {
    eventId: options.eventId ?? 'evt_1',
    messageId: options.messageId ?? 'msg_1',
    sender: options.sender ?? from,
    recipient,
    terminal: options.terminal ?? true,
    delivery: { status: options.deliveryStatus ?? 'delivered' }
  }
  if (options.bounceType !== undefined) {
    Object.assign(payload, { bounce: { type: options.bounceType } })
  }
  if (options.rejectionReason !== undefined) {
    Object.assign(payload, { rejection: { reason: options.rejectionReason } })
  }
  return {
    type: options.type ?? 'cf.email.sending.message.delivered',
    source: {
      type: options.sourceType ?? 'email.sending',
      domain: options.sourceDomain ?? 'example.com'
    },
    payload,
    metadata: { eventTimestamp: '2026-09-07T10:00:00.000Z' }
  }
}

function delivery(body: unknown, attempts = 1) {
  return readDelivery(CloudflareEmailSendingEvent, {
    id: 'queue-event-1',
    body,
    attempts
  })
}

/** The recipient's account, which every send record references. */
const RecipientAccount = Layer.effectDiscard(
  Effect.gen(function* () {
    const db = yield* Database
    yield* db
      .insert(user)
      .values({ id: UserId.make('usr_1'), email: recipient, name: 'Recipient' })
  })
)

const EmailDeliveryOnD1 = Layer.merge(LiveEmailDelivery, RecipientAccount).pipe(
  Layer.provideMerge(TestDatabase)
)

/** Records `email_<name>` as accepted by the provider under `msg_<name>`. */
const acceptEmail = Effect.fn('EmailEventsTest.acceptEmail')(function* (name: string) {
  const emailDelivery = yield* EmailDelivery
  const claim = yield* emailDelivery.claim({
    id: `email_${name}`,
    purpose: 'notification',
    recipient,
    userId: UserId.make('usr_1'),
    workspaceId: null
  })
  if (claim === null) {
    return expect.fail(`expected a send claim for email_${name}`)
  }
  yield* emailDelivery.recordOutcome(`email_${name}`, claim.token, {
    status: 'accepted',
    providerMessageId: `msg_${name}`
  })
})

layer(EmailDeliveryOnD1, { timeout: LIVE_SUITE_TIMEOUT })(
  'processEmailEventMessage',
  (it) => {
    it.effect('applies a trusted delivered event to the stored send record', () =>
      Effect.gen(function* () {
        yield* acceptEmail('delivered')
        const outcome = yield* processEmailEventMessage(
          delivery(event({ messageId: 'msg_delivered' })),
          {
            CLOUDFLARE_EMAIL_FROM: from
          }
        )
        const emails = yield* EmailDelivery
        const record = yield* emails.get('email_delivered')
        expect(outcome).toBe('ack')
        expect(record?.status).toBe('delivered')
        expect(record?.lastEventId).toBe('evt_1')
      })
    )

    it.effect('acks malformed, untrusted, and unconfigured events', () =>
      Effect.gen(function* () {
        const malformed = yield* processEmailEventMessage(
          delivery({ type: 'not-an-email-event' }),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const wrongType = yield* processEmailEventMessage(
          delivery(event({ sourceType: 'other' })),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const wrongDomain = yield* processEmailEventMessage(
          delivery(event({ sourceDomain: 'evil.test' })),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const wrongSender = yield* processEmailEventMessage(
          delivery(event({ sender: 'other@example.com' })),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const inactive = yield* processEmailEventMessage(delivery(event()), {
          CLOUDFLARE_EMAIL_FROM: undefined
        })
        expect([malformed, wrongType, wrongDomain, wrongSender, inactive]).toEqual([
          'ack',
          'ack',
          'ack',
          'ack',
          'ack'
        ])
      })
    )

    it.effect('maps deferred, bounce, rejection, and complaint lifecycle events', () =>
      Effect.gen(function* () {
        const cases = [
          ['cf.email.sending.message.deferred', 'delayed'],
          ['cf.email.sending.message.bounced', 'failed'],
          ['cf.email.sending.message.failed', 'failed'],
          ['cf.email.sending.message.rejected', 'suppressed'],
          ['cf.email.sending.message.complained', 'failed']
        ] satisfies ReadonlyArray<readonly [string, string]>
        for (const [type, status] of cases) {
          let rejectionReason: string | undefined
          if (type === 'cf.email.sending.message.rejected') {
            rejectionReason = 'suppressed'
          }
          let options: EventOptions = {
            type,
            eventId: `evt_${type}`,
            messageId: `msg_${type}`,
            deliveryStatus: type.split('.').at(-1) ?? 'unknown',
            terminal: type !== 'cf.email.sending.message.deferred'
          }
          if (rejectionReason !== undefined) {
            options = { ...options, rejectionReason }
          }
          const body = event(options)
          const emails = yield* EmailDelivery
          yield* acceptEmail(type)
          const outcome = yield* processEmailEventMessage(delivery(body), {
            CLOUDFLARE_EMAIL_FROM: from
          })
          expect(outcome).toBe('ack')
          const record = yield* emails.get(`email_${type}`)
          expect(record?.status).toBe(status)
        }
      })
    )

    it.effect(
      'retries unmatched events and signals exhaustion on the last delivery',
      () =>
        Effect.gen(function* () {
          const finalAttempt = emailEventsConsumerSettings.maxRetries + 1
          const messages = [1, finalAttempt].map((attempts) => ({
            id: `unmatched-${attempts}`,
            body: event(),
            attempts,
            timestamp: DateTime.toDate(DateTime.makeUnsafe(0)),
            ack: vi.fn(),
            retry: vi.fn()
          }))
          const DB = yield* TestD1
          const { events } = yield* captureWorkerLogs(
            Effect.promise(() =>
              worker.queue(
                {
                  queue: emailEventsQueueName,
                  messages,
                  metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
                  retryAll: vi.fn(),
                  ackAll: vi.fn()
                },
                { DB, CLOUDFLARE_EMAIL_FROM: from }
              )
            )
          )
          for (const message of messages) {
            expect(message.retry).toHaveBeenCalledOnce()
            expect(message.ack).not.toHaveBeenCalled()
          }
          expect(
            events.filter(
              (e) =>
                Predicate.hasProperty(e, 'signal') && e.signal === 'queue_exhausted'
            )
          ).toMatchObject([
            {
              evidence: {
                queue: emailEventsQueueName,
                attempts: finalAttempt,
                messageId: `unmatched-${finalAttempt}`
              }
            }
          ])
        })
    )

    it.effect('does not regress a duplicate event and acks it immediately', () =>
      Effect.gen(function* () {
        yield* acceptEmail('duplicate')
        const first = yield* processEmailEventMessage(
          delivery(event({ messageId: 'msg_duplicate' }), 1),
          {
            CLOUDFLARE_EMAIL_FROM: from
          }
        )
        const duplicate = yield* processEmailEventMessage(
          delivery(event({ messageId: 'msg_duplicate' }), 1),
          {
            CLOUDFLARE_EMAIL_FROM: from
          }
        )
        const emails = yield* EmailDelivery
        const record = yield* emails.get('email_duplicate')
        expect(first).toBe('ack')
        expect(duplicate).toBe('ack')
        expect(record?.status).toBe('delivered')
        expect(record?.lastEventId).toBe('evt_1')
      })
    )

    it.effect('lets a later complaint strengthen a prior soft-bounce outcome', () =>
      Effect.gen(function* () {
        const emailDelivery = yield* EmailDelivery
        yield* acceptEmail('complaint')

        const bounced = yield* processEmailEventMessage(
          delivery(
            event({
              type: 'cf.email.sending.message.bounced',
              eventId: 'evt_soft_bounce',
              messageId: 'msg_complaint',
              bounceType: 'soft'
            })
          ),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const complained = yield* processEmailEventMessage(
          delivery(
            event({
              type: 'cf.email.sending.message.complained',
              eventId: 'evt_complaint',
              messageId: 'msg_complaint'
            })
          ),
          { CLOUDFLARE_EMAIL_FROM: from }
        )
        const record = yield* emailDelivery.get('email_complaint')

        expect(bounced).toBe('ack')
        expect(complained).toBe('ack')
        expect(record).toMatchObject({
          status: 'failed',
          reason: 'complaint',
          lastEventId: 'evt_complaint'
        })
      })
    )
  }
)
