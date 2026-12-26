import { selectCapabilitiesLayer } from '@b2b-saas-starter/capabilities/runtime'
import { NotificationEmailQueueMessage } from '@b2b-saas-starter/capabilities/notifications/notification-email-queue'
import { EmailDispatcher, EmailSendError } from '@b2b-saas-starter/email'
import { TestClock } from 'effect/testing'
import { readDelivery } from './queue-consumer.ts'
import { processNotificationEmailMessage } from './notification-email-consumer.ts'
import {
  billingDeadLetterQueueName,
  billingQueueName,
  emailEventsQueueName,
  notificationEmailConsumerSettings,
  notificationEmailQueueName,
  webhookDeadLetterQueueName,
  webhookQueueName,
  workspaceExportQueueName
} from '@b2b-saas-starter/infra'
import { Clock, Duration, Effect, Layer, Random } from 'effect'
import { beforeAll, expect, it } from 'vite-plus/test'

import { applyPoolMigrations, consume, db, row, rows } from './test-pool.ts'

// oxlint-disable-next-line effect/noTestLifecycleHooks -- real worker D1 schema
beforeAll(() => applyPoolMigrations())

it.each([
  webhookQueueName,
  webhookDeadLetterQueueName,
  billingQueueName,
  billingDeadLetterQueueName,
  workspaceExportQueueName,
  notificationEmailQueueName,
  emailEventsQueueName
])('acks malformed bodies on %s without persistent side effects', (queue) =>
  // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker queue/D1 promise boundary
  Effect.runPromise(
    Effect.gen(function* () {
      const bodies = [
        null,
        'not an object',
        { workspaceId: 'untrusted', traceparent: 'invalid' }
      ]
      const result = yield* Effect.promise(() =>
        consume(
          queue,
          bodies.map((body, index) => ({
            id: `malformed-${index}`,
            // oxlint-disable-next-line effect/noGlobals -- platform envelope timestamp
            timestamp: new Date(1000),
            attempts: 1,
            body
          }))
        )
      )
      expect(result.ackAll).toBe(false)
      expect(result.retryBatch.retry).toBe(false)
      expect(result.explicitAcks.toSorted()).toEqual([
        'malformed-0',
        'malformed-1',
        'malformed-2'
      ])
      expect(result.retryMessages).toEqual([])
      for (const table of [
        'webhook_deliveries',
        'webhook_delivery_attempts',
        'workspace_exports',
        'billing_provider_events',
        'email_deliveries',
        'audit_events',
        'notifications'
      ]) {
        expect(yield* Effect.promise(() => rows(`select * from ${table}`))).toEqual([])
      }
    })
  )
)

// The whole retry window requires many reads and writes, so keep the loop inside workerd.
it('schedules transient notification retries through 24 hours within the deployed attempt budget', () =>
  // oxlint-disable-next-line starter/no-run-promise-in-tests -- worker D1 promise boundary
  Effect.runPromise(
    Effect.gen(function* () {
      const createdAt = '2026-09-02T10:00:00.000Z'
      yield* TestClock.setTime(Date.parse(createdAt))
      yield* Effect.promise(() =>
        db().batch([
          db().prepare(
            "insert into user (id,name,email) values ('usr_expiring','Owner','expiring@example.test')"
          ),
          db()
            .prepare(
              "insert into notifications (id,user_id,kind,title,message,created_at) values ('not_expiring','usr_expiring','api_token.created','Token','Token created',?)"
            )
            .bind(createdAt)
        ])
      )
      function attempt(attempts: number) {
        const body = { notificationId: 'not_expiring', recipientUserId: 'usr_expiring' }
        return processNotificationEmailMessage(
          readDelivery(NotificationEmailQueueMessage, { id: 'q1', body, attempts }),
          'https://app.test'
        )
      }
      let attempts = 1
      let outcome = yield* attempt(attempts)
      while (
        attempts <= notificationEmailConsumerSettings.maxRetries &&
        outcome !== 'ack' &&
        outcome !== 'retry'
      ) {
        yield* TestClock.adjust(Duration.seconds(outcome.retryAfterSeconds))
        attempts += 1
        outcome = yield* attempt(attempts)
      }
      expect(outcome).toBe('ack')
      expect(attempts).toBeGreaterThan(1)
      expect(yield* Clock.currentTimeMillis).toBe(
        Date.parse('2026-09-03T10:00:00.000Z')
      )
      expect(
        yield* Effect.promise(() =>
          row(
            'select reason from email_deliveries where id = ?',
            'notification:not_expiring:usr_expiring'
          )
        )
      ).toEqual({ reason: 'retry_window_expired' })
    }).pipe(
      Effect.ensuring(
        Effect.promise(() =>
          db().prepare("delete from user where id='usr_expiring'").run()
        )
      ),
      Effect.provide(
        Layer.mergeAll(
          TestClock.layer(),
          selectCapabilitiesLayer({ DB: db() }),
          Layer.succeed(EmailDispatcher)({
            send: (message) =>
              Effect.fail(
                new EmailSendError({
                  to: message.to,
                  subject: message.subject,
                  message: 'transport unavailable',
                  failureKind: 'transient'
                })
              )
          })
        )
      ),
      Effect.provideService(Random.Random, {
        nextDoubleUnsafe: () => 0,
        nextIntUnsafe: () => 0
      }),
      Effect.scoped
    )
  ))
