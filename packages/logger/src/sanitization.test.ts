// Exercise serialized vendor outputs with real SDKs; fetch/transport are the capture boundaries.
// Effect runtime bridges the promise-native telemetry HTTP transports under test.
// oxlint-disable effect/noAsyncFunction, effect/noGlobals, starter/no-run-promise-in-tests
import { Effect, Metric, Predicate, Schema } from 'effect'
import { HttpClient, FetchHttpClient } from 'effect/http'
import { describe, expect, it, vi } from 'vite-plus/test'
import { withHttpInvocation } from './invocation.ts'
import { makeOtlpLayer } from './otlp.ts'
import {
  WideEventLoggerLive,
  annotateWideEvent,
  annotateWideEventCause,
  withRequestScope
} from './wide-event.ts'
import { diagnosticErrorSummary, diagnosticFields } from './sanitization.ts'
import { orUnavailable } from '@b2b-saas-starter/failure/capability'

import { requestBody } from './otlp-test-support.ts'

const decodePayload = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))
const secret = 'SENSITIVE_SENTINEL_9'
const traceId = '0af7651916cd43dd8448eb211c80319c'
const sensitive = {
  constructor: secret,
  toString: secret,
  authorization: `Bearer ${secret}`,
  cookie: `session=${secret}`,
  password: secret,
  providerSecret: secret,
  accessToken: secret,
  signedUrl: `https://example.com/file?signature=${secret}`,
  email: `${secret}@example.com`,
  customerContent: secret
}

function nestedFailure() {
  return new Error(`provider rejected ${secret}`, {
    cause: new Error(JSON.stringify(sensitive), { cause: sensitive })
  })
}

describe('telemetry output policy', () => {
  it('preserves approved business facts in console and OTLP while classifying returned HTTP failures', async () => {
    const lines: Array<string> = []
    const payloads: Array<string> = []
    const output = vi
      .spyOn(console, 'log')
      .mockImplementation((line: string) => lines.push(line))
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation((line: string) => lines.push(line))
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      payloads.push(await requestBody(init))
      return new Response('{}')
    })
    const facts = {
      actorUserId: 'usr_1',
      workspaceId: 'ws_1',
      tokenId: 'tok_1',
      plan: 'pro',
      stripeEventId: 'evt_1',
      billingOutcome: 'delayed',
      billingFailureReason: 'provider_unavailable',
      billingUnresolvedMs: 900_001,
      billingTerminalFailure: true,
      billingDriftCount: 2,
      billingConflictCount: 1,
      billingDelayedCount: 3,
      candidates: 4,
      digests: 3,
      sent: 2,
      failed: 1,
      notificationId: 'ntf_1',
      recipientUserId: 'usr_2',
      operation: 'billing.reconcile',
      apiTokenLastUsed: 'failed',
      notificationEmailEnqueueReason: 'recipients_unavailable',
      turnstileUnavailable: 'status_5xx',
      rateLimitCapacityRefused: true
    }
    try {
      const response = new Response('unchanged', { status: 503 })
      const actual = await Effect.runPromise(
        withHttpInvocation(
          {
            service: 'api',
            event: 'api.request',
            request: new Request('https://app.example/private'),
            env: {
              OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example',
              GIT_COMMIT_SHA: 'abc123'
            }
          },
          annotateWideEvent({ ...facts, ...sensitive }).pipe(Effect.as(response))
        ).pipe(
          Effect.provide(WideEventLoggerLive),
          Effect.provideService(FetchHttpClient.Fetch, fetch)
        )
      )
      expect(actual).toBe(response)
      expect(lines).toHaveLength(1)
      expect(errors).toHaveBeenCalledTimes(1)
      expect(JSON.parse(lines[0] ?? '')).toMatchObject({
        level: 'ERROR',
        annotations: {
          ...facts,
          status: 'error',
          statusCode: 503,
          errorKind: 'http',
          commitHash: 'abc123'
        }
      })
      const emitted = payloads.join(',')
      const attributes = expect.arrayContaining(
        Object.entries(facts).map(([key, value]) => {
          if (Predicate.isNumber(value)) {
            return { key, value: { intValue: value } }
          }
          if (Predicate.isBoolean(value)) {
            return { key, value: { boolValue: value } }
          }
          return { key, value: { stringValue: value } }
        })
      )
      expect(payloads.map((body) => decodePayload(body))).toContainEqual(
        expect.objectContaining({
          resourceLogs: [
            expect.objectContaining({
              scopeLogs: [
                expect.objectContaining({
                  logRecords: [expect.objectContaining({ attributes })]
                })
              ]
            })
          ]
        })
      )
      expect(lines.join(',') + emitted).not.toContain(secret)
      expect(emitted).toContain('starter.requests')
    } finally {
      output.mockRestore()
      errors.mockRestore()
    }
  })

  it.each([200, 404])(
    'keeps returned HTTP %s responses at info severity',
    async (status) => {
      const lines: Array<string> = []
      const output = vi
        .spyOn(console, 'log')
        .mockImplementation((line: string) => lines.push(line))
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await Effect.runPromise(
          withHttpInvocation(
            {
              service: 'api',
              event: 'api.request',
              request: new Request('https://app.example'),
              env: {}
            },
            Effect.succeed(new Response(null, { status }))
          ).pipe(Effect.provide(WideEventLoggerLive))
        )
        expect(lines).toHaveLength(1)
        expect(JSON.parse(lines[0] ?? '')).toMatchObject({
          level: 'INFO',
          annotations: { status: 'ok', statusCode: status }
        })
        expect(errors).not.toHaveBeenCalled()
      } finally {
        output.mockRestore()
        errors.mockRestore()
      }
    }
  )

  it('retains only known configuration keys and audit reasons', () => {
    expect(
      diagnosticFields({
        'config.BETTER_AUTH_SECRET': 'placeholder',
        'config.BETTER_AUTH_URL': 'insecure',
        'config.BETTER_AUTH_TRUSTED_ORIGINS': 'malformed',
        'config.UNKNOWN': 'missing'
      })
    ).toEqual({
      'config.BETTER_AUTH_SECRET': 'placeholder',
      'config.BETTER_AUTH_URL': 'insecure',
      'config.BETTER_AUTH_TRUSTED_ORIGINS': 'malformed'
    })
    expect(
      diagnosticFields({
        'config.BETTER_AUTH_SECRET': secret,
        'config.BETTER_AUTH_URL': true,
        'config.BETTER_AUTH_TRUSTED_ORIGINS': 42
      })
    ).toEqual({})
  })

  it('retains the auth audit body failure tag without body diagnostics', () => {
    expect(
      diagnosticFields({
        authAuditBodyErrorTag: 'AuthAuditBodyUnreadable',
        authAuditBodyError: secret
      })
    ).toEqual({ authAuditBodyErrorTag: 'AuthAuditBodyUnreadable' })
    expect(diagnosticFields({ authAuditBodyErrorTag: secret })).toEqual({})
  })

  it('exports publication outcomes and counts without provider diagnostics', () => {
    expect(
      diagnosticFields({
        webhookPublish: 'failed',
        webhookDeadLetterNotification: 'failed',
        seatSyncPublish: 'failed',
        notificationEmailEnqueue: 'failed',
        notificationEmailRecipients: 3,
        notificationEmailEnqueued: 2,
        webhookPublishReason: 'private-diagnostic',
        seatSyncPublishReason: 'private-diagnostic'
      })
    ).toEqual({
      webhookPublish: 'failed',
      webhookDeadLetterNotification: 'failed',
      seatSyncPublish: 'failed',
      notificationEmailEnqueue: 'failed',
      notificationEmailRecipients: 3,
      notificationEmailEnqueued: 2
    })
    expect(
      diagnosticFields({
        webhookPublish: 'private-diagnostic',
        seatSyncPublish: 'private-diagnostic',
        notificationEmailEnqueue: 'private-diagnostic',
        webhookDeadLetterNotification: 'private-diagnostic',
        notificationEmailRecipients: 'private-diagnostic',
        notificationEmailEnqueued: Number.NaN
      })
    ).toEqual({})
  })

  it('keeps degraded-provider reasons only from their code-owned sets', () => {
    expect(
      diagnosticFields({
        notificationEmailEnqueueReason: 'preferences_unavailable',
        turnstileUnavailable: 'no_response',
        rateLimitCapacityRefused: true
      })
    ).toEqual({
      notificationEmailEnqueueReason: 'preferences_unavailable',
      turnstileUnavailable: 'no_response',
      rateLimitCapacityRefused: true
    })
    for (const reason of ['timeout', 'status_4xx', 'unparseable_body', 'no_verdict']) {
      expect(diagnosticFields({ turnstileUnavailable: reason })).toEqual({
        turnstileUnavailable: reason
      })
    }
    expect(
      diagnosticFields({
        notificationEmailEnqueueReason: 'private-diagnostic',
        turnstileUnavailable: 'siteverify_responded_503',
        rateLimitCapacityRefused: 'private-diagnostic'
      })
    ).toEqual({})
  })

  it('keeps safe audit-gap references in monitoring diagnostics', () => {
    expect(
      diagnosticFields({
        signal: 'audit_write_gap',
        operation: 'workspace_lifecycle.create',
        capability: 'audit-event-log',
        reason: 'database_unavailable',
        subjectId: 'usr_test',
        targetId: 'wrk_test',
        eventType: 'workspace.created',
        workspaceId: 'wrk_test',
        secret: 'omit-me'
      })
    ).toEqual({
      signal: 'audit_write_gap',
      operation: 'workspace_lifecycle.create',
      capability: 'audit-event-log',
      reason: 'database_unavailable',
      subjectId: 'usr_test',
      targetId: 'wrk_test',
      eventType: 'workspace.created',
      workspaceId: 'wrk_test'
    })
  })

  it('keeps a defect findable by name and frame without exporting its message', () => {
    const error = new TypeError(`cannot read ${secret} of undefined`)
    error.stack = [
      error.toString(),
      '    at buildExport (/worker/src/queue-consumer.ts:118:9)',
      '    at async run (/worker/src/index.ts:12:3)'
    ].join('\n')
    const summary = diagnosticErrorSummary(error)
    expect(summary).toBe('TypeError-queue-consumer.ts-118-9')
    // The summary is scalar-allowlist shaped, so it survives console and OTLP serialization
    // instead of being dropped alongside the message it deliberately omits.
    expect(diagnosticFields({ errorSummary: summary })).toEqual({
      errorSummary: 'TypeError-queue-consumer.ts-118-9'
    })
  })

  it('omits a defect summary it cannot build from a name or a source frame', () => {
    expect(
      diagnosticErrorSummary(`provider rejected ${secret}\n    at ${secret}`)
    ).toBeUndefined()
    // A frame whose file is a data URL carries a payload, not a location.
    expect(
      diagnosticErrorSummary(
        Object.assign(new Error('boom'), {
          stack: `Error: boom\n    at run (data:text/javascript,${secret}:1:1)`
        })
      )
    ).toBe('Error')
  })

  it('does not mistake message text for a source location', async () => {
    const error = new Error(`rejected\n    at route (/foo/${secret}.ts:12:34)`)
    const output = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await Effect.runPromise(
        Effect.exit(
          withRequestScope({ service: 'api', event: 'api.request' }, Effect.die(error))
        ).pipe(Effect.provide(WideEventLoggerLive))
      )
      expect(output).toHaveBeenCalledOnce()
      expect(output.mock.calls[0]?.[0]).toContain('errorSummary')
      expect(output.mock.calls[0]?.[0]).not.toContain(secret)
    } finally {
      output.mockRestore()
    }
  })

  it('removes nested exceptions and annotation content from console and all OTLP signals', async () => {
    const consoleLines: Array<string> = []
    const payloads: Array<{ url: string; body: string }> = []
    const output = vi
      .spyOn(console, 'log')
      .mockImplementation((line: string) => consoleLines.push(line))
    const errorOutput = vi
      .spyOn(console, 'error')
      .mockImplementation((line: string) => consoleLines.push(line))
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      let url: string
      if (input instanceof Request) {
        url = input.url
      } else {
        url = input.toString()
      }
      if (url.startsWith('https://provider.example')) {
        throw nestedFailure()
      }
      payloads.push({ url, body: await requestBody(init) })
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetch)
    try {
      await Effect.runPromise(
        Effect.exit(
          withHttpInvocation(
            {
              service: 'api',
              event: 'request.export',
              request: new Request(
                `https://app.example/export/${secret}?token=${secret}`,
                {
                  headers: {
                    authorization: sensitive.authorization,
                    cookie: sensitive.cookie,
                    traceparent: `00-${traceId}-b7ad6b7169203331-01`
                  }
                }
              ),
              env: {
                OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example',
                OTEL_EXPORTER_OTLP_HEADERS: `authorization=Bearer collector-credential`
              },
              metadata: sensitive
            },
            Effect.gen(function* () {
              yield* Effect.annotateLogsScoped({
                workspaceId: 'ws_1',
                ...sensitive,
                nested: [
                  {
                    event: 'capability.export',
                    status: 'error',
                    cause: sensitive,
                    ...sensitive
                  }
                ]
              })
              yield* Metric.update(
                Metric.withAttributes(Metric.counter('provider.failures'), sensitive),
                1
              )
              yield* HttpClient.get(
                `https://provider.example/path?token=${secret}`
              ).pipe(
                Effect.provide(FetchHttpClient.layer),
                Effect.withSpan('capability.export')
              )
              return new Response(null)
            })
          )
        ).pipe(
          Effect.provide(WideEventLoggerLive),
          Effect.provideService(FetchHttpClient.Fetch, fetch)
        )
      )
      expect(consoleLines).toHaveLength(1)
      expect(errorOutput).toHaveBeenCalledTimes(1)
      expect(consoleLines.join(',')).not.toContain(secret)
      expect(consoleLines.join(',')).toContain('ws_1')
      expect(consoleLines.join(',')).toContain('capability.export')
      expect(consoleLines.join(',')).toContain('request.export')
      expect(consoleLines.join(',')).toContain(traceId)
      expect(
        payloads.map((payload) => new URL(payload.url).pathname).toSorted()
      ).toEqual(['/v1/logs', '/v1/metrics', '/v1/traces'])
      const emitted = payloads.map((payload) => payload.body).join(',')
      expect(emitted).not.toContain(secret)
      expect(emitted).not.toContain('collector-credential')
      expect(emitted).toContain(traceId)
      expect(emitted).toContain('HttpClientError')
      expect(emitted).toContain('capability.export')
      expect(emitted).toContain('duration.ms')
      expect(emitted).toContain('request.export')
    } finally {
      errorOutput.mockRestore()
      output.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('omits token-shaped standalone and traced messages without losing canonical operation labels', async () => {
    // oxlint-disable-next-line react-doctor/no-secrets-in-client-code -- synthetic credential-shaped canary for the output policy, never a real key
    const standaloneSecret = 'sk_live_SENTINEL_SINGLE_TOKEN'
    const tracedSecret = 'PRIVATE_CUSTOMER_NOTE'
    const consoleLines: Array<string> = []
    const payloads: Array<{ url: string; body: string }> = []
    const output = vi
      .spyOn(console, 'log')
      .mockImplementation((line: string) => consoleLines.push(line))
    const errorOutput = vi
      .spyOn(console, 'error')
      .mockImplementation((line: string) => consoleLines.push(line))
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      let url: string
      if (input instanceof Request) {
        url = input.url
      } else {
        url = input.toString()
      }
      payloads.push({ url, body: await requestBody(init) })
      return new Response('{}', { status: 200 })
    })
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          yield* Effect.log(standaloneSecret)
          yield* withRequestScope(
            { service: 'api', event: 'request.canonical' },
            Effect.logError(tracedSecret)
          )
        }).pipe(
          Effect.provide(
            makeOtlpLayer('api', {
              OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example'
            }),
            { local: true }
          ),
          Effect.provide(WideEventLoggerLive),
          Effect.provideService(FetchHttpClient.Fetch, fetch)
        )
      )
      expect(consoleLines).toHaveLength(3)
      const emitted =
        consoleLines.join(',') + payloads.map((payload) => payload.body).join(',')
      expect(emitted).not.toContain(standaloneSecret)
      expect(emitted).not.toContain(tracedSecret)
      expect(consoleLines.join(',')).toContain('request.canonical')
      for (const signal of ['logs', 'traces']) {
        const payload = payloads.find((entry) => entry.url.endsWith(`/v1/${signal}`))
        expect(payload?.body).toContain('request.canonical')
      }
    } finally {
      errorOutput.mockRestore()
      output.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('keeps `=` inside OTLP header values, including base64 padding', async () => {
    const sent: Array<Headers> = []
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      if (input instanceof Request) {
        sent.push(input.headers)
      } else {
        sent.push(new Headers(init?.headers))
      }
      return new Response('{}', { status: 200 })
    })
    try {
      await Effect.runPromise(
        withRequestScope(
          { service: 'api', event: 'request.canonical' },
          Effect.void
        ).pipe(
          Effect.provide(
            makeOtlpLayer('api', {
              OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example',
              OTEL_EXPORTER_OTLP_HEADERS:
                'authorization=Basic dXNlcjpwYXNz==, x-scope=team=platform, malformed, empty='
            }),
            { local: true }
          ),
          Effect.provide(WideEventLoggerLive),
          Effect.provideService(FetchHttpClient.Fetch, fetch)
        )
      )
      expect(sent.length).toBeGreaterThan(0)
      for (const headers of sent) {
        expect(headers.get('authorization')).toBe('Basic dXNlcjpwYXNz==')
        expect(headers.get('x-scope')).toBe('team=platform')
        expect(headers.get('empty')).toBeNull()
      }
    } finally {
      output.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

it('keeps assistant cleanup counts and code-owned notification outcomes while dropping content', () => {
  expect(
    diagnosticFields({
      failedConversations: 2,
      cleanedConversations: 3,
      expiredReservations: 1,
      assistantAffectedConversations: 4,
      assistantAuthorityNotification: 'host_unavailable',
      question: secret
    })
  ).toEqual({
    failedConversations: 2,
    cleanedConversations: 3,
    expiredReservations: 1,
    assistantAffectedConversations: 4,
    assistantAuthorityNotification: 'host_unavailable'
  })
  expect(
    diagnosticFields({
      failedConversations: secret,
      assistantAuthorityNotification: secret
    })
  ).toEqual({})
})

describe('narrowed failure identity', () => {
  it('exports the replaced failure tag behind a 503 in console and OTLP without its message', async () => {
    const lines: Array<string> = []
    const payloads: Array<string> = []
    const output = vi
      .spyOn(console, 'log')
      .mockImplementation((line: string) => lines.push(line))
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation((line: string) => lines.push(line))
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      payloads.push(await requestBody(init))
      return new Response('{}')
    })
    try {
      const response = await Effect.runPromise(
        withHttpInvocation(
          {
            service: 'api',
            event: 'api.request',
            request: new Request('https://app.example/private'),
            env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.example' }
          },
          Effect.fail({
            _tag: 'SqlError',
            message: `select * from api_tokens where secret = '${secret}'`
          }).pipe(
            orUnavailable('api-tokens'),
            Effect.tapCause(annotateWideEventCause),
            Effect.catchTag('CapabilityUnavailable', () =>
              Effect.succeed(new Response(null, { status: 503 }))
            )
          )
        ).pipe(
          Effect.provide(WideEventLoggerLive),
          Effect.provideService(FetchHttpClient.Fetch, fetch)
        )
      )
      expect(response.status).toBe(503)
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0] ?? '')).toMatchObject({
        level: 'ERROR',
        annotations: { statusCode: 503, causeTag: 'SqlError' }
      })
      const emitted = payloads.join(',')
      expect(emitted).toContain('"key":"causeTag"')
      expect(emitted).toContain('SqlError')
      expect(lines.join(',') + emitted).not.toContain(secret)
    } finally {
      output.mockRestore()
      errors.mockRestore()
    }
  })

  it('keeps only the code-owned security evidence outcomes', () => {
    for (const securityEvidence of ['gap', 'gap_alert_failed']) {
      expect(diagnosticFields({ securityEvidence })).toEqual({ securityEvidence })
    }
    for (const securityEvidence of ['recorded', secret, 42]) {
      expect(diagnosticFields({ securityEvidence })).toEqual({})
    }
  })

  it('keeps only a code-owned tag shape as a cause tag', () => {
    for (const causeTag of [
      'SqlError',
      'SchemaError',
      'EffectDrizzleQueryError',
      'untagged'
    ]) {
      expect(diagnosticFields({ causeTag })).toEqual({ causeTag })
    }
    for (const causeTag of [
      secret,
      'select * from api_tokens',
      'Error: no such table',
      'sqlError',
      'SQLITE_ERROR',
      'Sql.Error',
      'S'.repeat(65),
      'user@example.com',
      42,
      true
    ]) {
      expect(diagnosticFields({ causeTag })).toEqual({})
    }
  })
})
