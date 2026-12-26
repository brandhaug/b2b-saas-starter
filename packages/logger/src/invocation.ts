import { Effect, type Scope } from 'effect'

import { makeOtlpLayer, type ObservabilityEnv } from './otlp.ts'
import { annotateWideEvent, withHttpRequestScope } from './wide-event.ts'

/**
 * One HTTP-triggered worker invocation: the wide-event scope *and* the
 * exporters that must live and die with it.
 *
 * HTTP owns one exporter per request, inside the isolate's logger layer
 * (logger/AGENTS.md invariant 3). Queue and cron runners own the exporter
 * around the entire batch of trigger scopes.
 */
export type HttpInvocationOptions = {
  readonly service: string
  readonly event: string
  readonly request: Request
  /**
   * The worker env, read twice: for the wide event's deployment identity and
   * for the OTLP endpoint. Required here — an invocation with no env has no
   * exporter to build.
   */
  readonly env: ObservabilityEnv & object
  readonly metadata?: Record<string, unknown> | undefined
}

export function withHttpInvocation<A extends { readonly status: number }, E, R>(
  options: HttpInvocationOptions,
  body: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> {
  return withHttpRequestScope(
    options,
    body.pipe(
      Effect.tap((response) => annotateWideEvent({ statusCode: response.status }))
    )
  ).pipe(
    // `local: true` forces a fresh build per invocation: a shared memo map
    // would hand every later request the first request's exporters, which are
    // no longer allowed to perform I/O (see `makeOtlpLayer`).
    Effect.provide(makeOtlpLayer(options.service, options.env), { local: true })
  )
}
