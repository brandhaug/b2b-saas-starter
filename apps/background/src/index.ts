import { withTriggerScope } from '@b2b-saas-starter/logger'
import {
  readWideEventEnvironment,
  withCronMonitor
} from '@b2b-saas-starter/logger/providers'
import { Effect, Result } from 'effect'
import { isMaintenanceMode } from '@b2b-saas-starter/env/server'
import {
  enforceSecureEndpoints,
  minimumTlsResponse
} from '@b2b-saas-starter/env/transport'
import { handleStripeRequest } from './stripe-endpoint.ts'
import { consumeBatch, runInvocation, type Env } from './queue-consumer.ts'
import { queueConsumerFor } from './queue-routing.ts'
import { scheduledRun, unknownCronEvent } from './scheduled-routing.ts'

/**
 * A batch from an unrecognized queue. Acking through the webhook consumer
 * would report every message as a malformed webhook, so the batch exits as one
 * annotated wide event instead: the messages ack (redelivery cannot conjure a
 * handler) and the queue name is on the event for the operator who bound it.
 */
function ackUnroutableBatch(env: Env, batch: MessageBatch<unknown>): Promise<void> {
  return runInvocation(
    env,
    withTriggerScope(
      {
        service: 'background',
        event: 'queue_unrouted',
        spanKind: 'consumer',
        env,
        metadata: { queue: batch.queue, messages: batch.messages.length }
      },
      Effect.gen(function* () {
        yield* Effect.annotateLogsScoped({
          outcome: 'failed',
          skipReason: 'unknown_queue'
        })
        yield* Effect.sync(() => {
          for (const message of batch.messages) {
            message.ack()
          }
        })
      })
    )
  )
}

export default {
  // oxlint-disable-next-line effect/noAsyncFunction -- the Workers fetch handler contract is a plain async function; this is the platform adapter boundary
  async fetch(request: Request, env: Env): Promise<Response> {
    enforceSecureEndpoints(env)
    const tlsResponse = minimumTlsResponse(request, env.ENVIRONMENT)
    if (tlsResponse !== undefined) {
      return tlsResponse
    }
    if (isMaintenanceMode(env.MAINTENANCE_MODE)) {
      return Response.json({ error: 'maintenance_mode' }, { status: 503 })
    }
    return handleStripeRequest(request, env)
  },

  queue(batch: MessageBatch<unknown>, env: Env): Promise<void> {
    enforceSecureEndpoints(env)
    const consume = queueConsumerFor(batch.queue)
    if (consume === undefined) {
      return ackUnroutableBatch(env, batch)
    }
    return consumeBatch(env, batch, (message) => consume(message, env))
  },

  scheduled(controller: ScheduledController, env: Env): Promise<void> {
    enforceSecureEndpoints(env)
    if (isMaintenanceMode(env.MAINTENANCE_MODE)) {
      // oxlint-disable-next-line effect/noNewPromise -- the scheduled entry point returns a promise; there is no Effect left to run
      return Promise.resolve()
    }
    const run = scheduledRun(controller.cron, env, controller.scheduledTime)
    if (run === undefined) {
      // Checking in under a different schedule would hide a misconfigured trigger.
      return runInvocation(env, unknownCronEvent(env, controller))
    }
    return withCronMonitor(
      run.monitorSlug,
      () =>
        runInvocation(
          env,
          // Let independent jobs finish before rejecting the tick for any typed failure.
          Effect.all(run.effects, { concurrency: 'unbounded', mode: 'result' }).pipe(
            Effect.flatMap((results) => {
              const failed = results.find(Result.isFailure)
              if (failed) {
                return Effect.fail(failed.failure)
              }
              return Effect.void
            })
          )
        ),
      { service: 'background', ...readWideEventEnvironment(env) }
    )
  }
}
