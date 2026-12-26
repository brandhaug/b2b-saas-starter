import { Clock, Deferred, Duration, Effect, Fiber } from 'effect'
import { type WireRequest } from '@b2b-saas-starter/failure/http-client'
import { type StripeSubscriptionResponse } from './stripe.ts'

export const testPrice = {
  id: 'price_team',
  active: true,
  currency: 'usd',
  unit_amount: 1200,
  billing_scheme: 'per_unit',
  transform_quantity: null,
  recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }
}
export const testItem = {
  id: 'si_sync',
  quantity: 1,
  price: testPrice,
  current_period_start: 1_788_739_200,
  current_period_end: 1_791_417_600
}
export const testSubscriptionFields = {
  trial_end: null,
  cancel_at_period_end: false,
  latest_invoice: 'in_paid'
}
export function paidInvoice(
  subscription: Pick<StripeSubscriptionResponse, 'id' | 'customer'>
) {
  return {
    id: 'in_paid',
    created: 1_788_739_200,
    customer: subscription.customer,
    amount_paid: 1200,
    status: 'paid',
    parent: { subscription_details: { subscription: subscription.id } },
    status_transitions: { paid_at: 1_788_739_200 }
  }
}

/** Block the first matching HTTP response until the test releases it. */
export function gateStripeRequest(
  path: string,
  respond: (url: string, request: WireRequest) => Promise<Response>
) {
  /* oxlint-disable effect/noNewPromise -- Fetch hands off and waits at a native Promise boundary. */
  const started = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  /* oxlint-enable effect/noNewPromise */
  function fetch(url: string, request: WireRequest) {
    const response = respond(url, request)
    if (new URL(url).pathname !== path) {
      return response
    }
    started.resolve(undefined)
    return release.promise.then(() => response)
  }
  return {
    fetch,
    started: Effect.promise(() => started.promise),
    release: Effect.sync(() => release.resolve(undefined))
  }
}

/** The lease schedules its first retry only after D1 refused the second owner. */
export function contendForLease<A, E, R>(
  operation: Effect.Effect<A, E, R>,
  gate: ReturnType<typeof gateStripeRequest>
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const first = yield* Effect.forkScoped(operation)
      yield* gate.started
      const busy = yield* Deferred.make<undefined>()
      const retry = yield* Deferred.make<undefined>()
      const clock = yield* Clock.Clock
      const second = yield* operation.pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillis: clock.currentTimeMillis,
          currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
          currentTimeNanos: clock.currentTimeNanos,
          currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
          monotonicTimeNanos: clock.monotonicTimeNanos,
          monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
          sleep: (duration) => {
            if (Duration.toMillis(duration) === 50) {
              return Deferred.succeed(busy, undefined).pipe(
                Effect.andThen(Deferred.await(retry))
              )
            }
            return clock.sleep(duration)
          }
        }),
        Effect.forkScoped
      )
      yield* Deferred.await(busy)
      yield* gate.release
      const result = yield* Fiber.join(first).pipe(
        Effect.ensuring(Deferred.succeed(retry, undefined))
      )
      return [result, yield* Fiber.join(second)]
    }).pipe(Effect.ensuring(gate.release))
  )
}
