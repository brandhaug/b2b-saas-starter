import {
  Cause,
  Context,
  Clock,
  Duration,
  Effect,
  Exit,
  Logger,
  Metric,
  Option,
  Predicate,
  References,
  Struct,
  type Layer,
  type Scope,
  type Tracer
} from 'effect'

import {
  readCfColo,
  readWideEventEnvironment,
  type WideEventEnvironment
} from './environment.ts'
import {
  parentSpanFromHeaders,
  readTraceHeader,
  type TraceContinuation
} from './trace.ts'
import {
  diagnosticAnnotations,
  diagnosticErrorSummary,
  diagnosticLabel
} from './sanitization.ts'
import { narrowedCauseTag } from '@b2b-saas-starter/failure/narrowing'

class WideEventFacts extends Context.Service<WideEventFacts, Record<string, unknown>>()(
  'logger/WideEventFacts'
) {}

/** Adds application facts to the current canonical event without requiring a business-service Scope. */
export const annotateWideEvent = Effect.fn('Logger.annotateWideEvent')(function* (
  fields: Readonly<Record<string, unknown>>
) {
  const facts = yield* Effect.serviceOption(WideEventFacts)
  if (Option.isSome(facts)) {
    Object.assign(facts.value, fields)
  }
})

/** Isolates facts for an operation and consumes them before its context is restored. */
export function withWideEventFacts<A, E, R, R2>(
  body: Effect.Effect<A, E, R>,
  consume: (
    facts: Readonly<Record<string, unknown>>,
    exit: Exit.Exit<A, E>
  ) => Effect.Effect<void, never, R2>
): Effect.Effect<A, E, R | R2> {
  return Effect.suspend(() => {
    const facts: Record<string, unknown> = {}
    return body.pipe(
      Effect.onExit((exit) => consume(facts, exit)),
      Effect.provideService(WideEventFacts, facts)
    )
  })
}

/**
 * The failure half of a wide event's outcome, classified from the `Cause`.
 * Fields the cause cannot supply stay absent rather than `undefined`, so a
 * successful event carries no empty error columns.
 */
type WideEventFailure = {
  readonly errorKind: 'fail' | 'interrupt' | 'defect'
  readonly errorTag?: string
  /** Narrowed failures only: the identity of the failure the narrowing replaced. */
  readonly causeTag?: string
  /** Defects only: scrubbed error name and top frame (see `sanitization.ts`). */
  readonly errorSummary?: string
}

function failureMetadata(head: unknown): WideEventFailure {
  const causeTag = narrowedCauseTag(head)
  const base: WideEventFailure = {
    errorKind: 'fail',
    ...(causeTag !== undefined && { causeTag })
  }
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- one `_tag` read off an arbitrary failure value; there is no contract to parse it against
  if (!Predicate.hasProperty(head, '_tag') || typeof head._tag !== 'string') {
    return base
  }
  return { ...base, errorTag: head._tag }
}

/**
 * The wide event's safe failure facts for a cause: kind, tag, the narrowed
 * failure's `causeTag`, or a defect's scrubbed summary. Every adapter that
 * translates a failure into a response records these, so the facts match the
 * ones a failed scope emits.
 */
export function failureFacts(cause: Cause.Cause<unknown>): WideEventFailure {
  const failure = Cause.findErrorOption(cause)
  if (Option.isSome(failure)) {
    return failureMetadata(failure.value)
  }
  if (Cause.hasInterruptsOnly(cause)) {
    return { errorKind: 'interrupt' }
  }
  // A defect carries no `_tag` to group by, so the scrubbed name-and-frame
  // summary is the only handle an error tracker gets on it.
  const summary = diagnosticErrorSummary(cause.reasons.find(Cause.isDieReason)?.defect)
  if (summary === undefined) {
    return { errorKind: 'defect' }
  }
  return { errorKind: 'defect', errorSummary: summary }
}

/** Preserve safe failure identity before an HTTP adapter translates the cause to a response. */
export function annotateWideEventCause(
  cause: Cause.Cause<unknown>
): Effect.Effect<void> {
  return annotateWideEvent(failureFacts(cause))
}

export type WideEventScopeOptions = TraceContinuation & {
  readonly service: string
  readonly event: string
  readonly traceId?: string | undefined
  readonly environment?: WideEventEnvironment | undefined
  readonly metadata?: Record<string, unknown> | undefined
}

/** The wide event's outcome fields: `ok`, or the failure classified by cause. */
type WideEventOutcome =
  | { readonly status: 'ok' }
  | ({ readonly status: 'error' } & WideEventFailure)
  | { readonly status: 'error'; readonly errorKind: 'http' }

function outcomeMetadata(
  exit: Exit.Exit<unknown, unknown>,
  annotations: Readonly<Record<string, unknown>>
): WideEventOutcome {
  if (Exit.isFailure(exit)) {
    return { status: 'error', ...failureFacts(exit.cause) }
  }
  // Protocols such as MCP encode a caught defect inside an HTTP 200 response.
  if (annotations['errorKind'] === 'defect') {
    return { status: 'error', errorKind: 'defect' }
  }
  const statusCode = annotations['statusCode']
  if (Predicate.isNumber(statusCode) && statusCode >= 500) {
    const errorKind = annotations['errorKind']
    if (errorKind === 'fail' || errorKind === 'defect' || errorKind === 'interrupt') {
      return { status: 'error', errorKind }
    }
    return { status: 'error', errorKind: 'http' }
  }
  return { status: 'ok' }
}

/**
 * RED metrics, derived from the same scope that emits the wide event so the
 * two can never disagree. Attributes stay deliberately low cardinality — the
 * high-cardinality dimensions (workspace, token, endpoint) belong on the wide
 * event and on span attributes, not on a metric series.
 */
const requestsTotal = Metric.counter('starter.requests', {
  description: 'Wide-event scopes completed, by service, event, and status.',
  incremental: true
})
const requestDuration = Metric.timer('starter.request.duration', {
  description: 'Wall-clock duration of each wide-event scope.'
})

function recordRedMetrics(
  attributes: Record<string, string>,
  elapsed: Duration.Duration
): Effect.Effect<void> {
  return Effect.andThen(
    Metric.update(Metric.withAttributes(requestsTotal, attributes), 1),
    Metric.update(Metric.withAttributes(requestDuration, attributes), elapsed)
  )
}

export function withRequestScope<A, E, R>(
  options: WideEventScopeOptions,
  body: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> {
  return Effect.useSpan(
    options.event,
    {
      parent: options.parent,
      kind: options.spanKind ?? 'internal',
      attributes: {
        'service.name': options.service,
        'event.name': options.event,
        ...options.environment,
        ...options.metadata
      }
    },
    (span) =>
      Effect.scoped(
        Effect.gen(function* () {
          // `x-trace-id` remains a backwards-compatible correlation key. It
          // defaults to the OTel trace id so one value identifies the request
          // in both the wide event stream and the trace backend.
          const traceId = options.traceId ?? span.traceId
          const startedAt = yield* Clock.currentTimeMillis
          yield* Effect.annotateLogsScoped({
            service: options.service,
            traceId,
            otelTraceId: span.traceId,
            otelSpanId: span.spanId,
            ...options.environment,
            ...options.metadata
          })
          // Emit the canonical wide event via onExit (not addFinalizer) so it runs
          // while the scope's annotations are still active — including those added
          // by handlers via annotateLogsScoped during `body`. A scope finalizer runs
          // only after annotateLogsScoped has restored the previous annotations
          // (finalizers are LIFO), which silently drops all handler-set context
          // from the event. onExit still fires on success, failure, and interrupt.
          // `withParentSpan` wraps the finalizer too, so the canonical line is
          // also recorded as an event on this span by `Logger.tracerLogger`.
          return yield* withWideEventFacts(body, (facts, exit) => {
            const event = emitWideEvent(options, span, startedAt, exit)
            if (Exit.isFailure(exit)) {
              // A later failure supersedes any cause translated inside the handler.
              return Effect.annotateLogs(
                event,
                Struct.omit(facts, [
                  'errorKind',
                  'errorTag',
                  'errorSummary',
                  'causeTag'
                ])
              )
            }
            return Effect.annotateLogs(event, facts)
          }).pipe(Effect.withParentSpan(span, { captureStackTrace: false }))
        })
      )
  )
}

/**
 * The one canonical line per scope: message is the event name, every field is
 * an annotation, and the level is `error` exactly when the scope failed — the
 * two-level rule from the wide-event playbook. The failure `Cause` reaches the
 * logger before sanitization; console and OTLP retain only approved failure
 * metadata. A returned HTTP 5xx also records an error without changing the response.
 */
function emitWideEvent(
  options: WideEventScopeOptions,
  span: Tracer.Span,
  startedAt: number,
  exit: Exit.Exit<unknown, unknown>
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const finishedAt = yield* Clock.currentTimeMillis
    const durationMs = finishedAt - startedAt
    const annotations = yield* References.CurrentLogAnnotations
    const outcome = outcomeMetadata(exit, annotations)
    span.attribute('outcome.status', outcome.status)
    span.attribute('duration.ms', durationMs)
    yield* recordRedMetrics(
      { service: options.service, event: options.event, status: outcome.status },
      Duration.millis(durationMs)
    )
    // Only the canonical emission marks a code-owned event label. Body logs do
    // not inherit it, so arbitrary message text cannot become a diagnostic label.
    const annotated = Effect.annotateLogs({
      event: options.event,
      durationMs,
      ...outcome
    })
    if (Exit.isFailure(exit)) {
      yield* Effect.logError(options.event, exit.cause).pipe(annotated)
    } else if (outcome.status === 'error') {
      yield* Effect.logError(options.event).pipe(annotated)
    } else {
      yield* Effect.log(options.event).pipe(annotated)
    }
  })
}

export type HttpRequestScopeOptions = {
  readonly service: string
  readonly event: string
  readonly request: Request
  /** Worker env (or `process.env`) — mined for commit/version/region fields. */
  readonly env?: object | undefined
  readonly metadata?: Record<string, unknown> | undefined
}

/**
 * Wide-event envelope for an HTTP-triggered handler. Owns the whole recipe —
 * trace continuation from `traceparent`/`b3`, the `x-trace-id` correlation key,
 * environment enrichment (env + cf colo), and `method` metadata — so
 * every worker emits the same envelope from one call instead of hand-assembling
 * `withRequestScope` options.
 */
export function withHttpRequestScope<A, E, R>(
  options: HttpRequestScopeOptions,
  body: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> {
  const colo = readCfColo(options.request)
  let coloHint: { readonly colo: string } | undefined
  if (colo !== undefined) {
    coloHint = { colo }
  }
  return withRequestScope(
    {
      service: options.service,
      event: options.event,
      traceId: readTraceHeader(options.request),
      parent: parentSpanFromHeaders(
        Object.fromEntries(options.request.headers.entries())
      ),
      spanKind: 'server',
      environment: readWideEventEnvironment(options.env, coloHint),
      metadata: {
        method: options.request.method,
        ...options.metadata
      }
    },
    body
  )
}

export type TriggerScopeOptions = TraceContinuation & {
  readonly service: string
  readonly event: string
  /** Worker env — mined for commit/version/region fields. */
  readonly env?: object | undefined
  /** Pass when the trace continues into outbound calls (e.g. webhook POSTs). */
  readonly traceId?: string | undefined
  readonly metadata?: Record<string, unknown> | undefined
}

/**
 * Wide-event envelope for non-HTTP triggers — cron schedules and queue
 * messages. Same contract as `withHttpRequestScope` minus the request-derived
 * fields.
 */
export function withTriggerScope<A, E, R>(
  options: TriggerScopeOptions,
  body: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, Scope.Scope>> {
  return withRequestScope(
    {
      service: options.service,
      event: options.event,
      traceId: options.traceId,
      parent: options.parent,
      spanKind: options.spanKind,
      environment: readWideEventEnvironment(options.env),
      metadata: options.metadata
    },
    body
  )
}

/**
 * The always-on logger set. `consoleJson` is what Cloudflare Workers Logs
 * ingests; `tracerLogger` copies each record onto the active span so a wide
 * event is visible from the trace even when no log backend is configured.
 */
const sanitizedLogger = Logger.map(Logger.formatStructured, (record) =>
  // oxlint-disable-next-line effect/noGlobals -- sanitized JSON is the platform log format
  JSON.stringify({
    level: record.level,
    timestamp: record.timestamp,
    fiberId: record.fiberId,
    message: diagnosticLabel(record.annotations['event']),
    annotations: diagnosticAnnotations(record.annotations),
    ...(record.cause !== undefined && { cause: '[omitted]' })
  })
)

export const WideEventLoggerLive: Layer.Layer<never> = Logger.layer([
  Logger.make((options) => {
    // Workers Issues recognizes console severity, not a JSON level field.
    if (
      (options.logLevel === 'Error' || options.logLevel === 'Fatal') &&
      !Cause.hasInterruptsOnly(options.cause)
    ) {
      Logger.withConsoleError(sanitizedLogger).log(options)
    } else {
      Logger.withConsoleLog(sanitizedLogger).log(options)
    }
  }),
  Logger.tracerLogger
])
