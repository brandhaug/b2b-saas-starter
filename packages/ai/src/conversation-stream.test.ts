// oxlint-disable-next-line effect/noNodeBuiltinImport -- reads a captured SSE test fixture; never enters a Worker bundle
import { readFile } from 'node:fs/promises'
import { failureMessage } from '@b2b-saas-starter/failure'
import { describe, expect, it, vi } from '@effect/vitest'
import { Deferred, Effect, Fiber, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import {
  ConversationModel,
  selectConversationModelLayer,
  type ConversationModelEvent
} from './conversation.ts'

function streamResponse(events: ReadonlyArray<string>) {
  return new Response(events.map((event) => `data: ${event}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' }
  })
}

function respondWith(events: ReadonlyArray<string>) {
  return vi.fn((_url: string | URL | Request, _init?: RequestInit) =>
    Promise.resolve(streamResponse(events))
  )
}

/**
 * The provider fixture for one run. The request's own context overrides the
 * platform fetch the selected layer carries, so no global is patched.
 */
function withFetch(fetch: typeof globalThis.fetch) {
  return Effect.provideService(FetchHttpClient.Fetch, fetch)
}

const layer = selectConversationModelLayer(
  { OPENAI_API_KEY: 'test-key' },
  { maxOutputTokens: 100 }
)

const prepare = Effect.fn('prepare')(function* (question: string) {
  const model = yield* ConversationModel
  const prompt = yield* model.prepare({
    workspaceSlug: 'starter-lab',
    question,
    history: []
  })
  return { model, prompt }
})

describe('conversation model streaming', () => {
  // SDK replacement failure modes: silently discard data after DONE, accept
  // refusal/unknown deltas, or buffer an unbounded SSE event before validation.
  it.effect(
    'rejects trailing data, refusal and unknown parts, and oversized answers',
    () =>
      Effect.gen(function* () {
        for (const [events, reason] of [
          [
            [
              '{"choices":[{"delta":{"content":"answer"},"finish_reason":"stop"}]}',
              '[DONE]',
              '{"choices":[{"delta":{"content":"late"}}]}'
            ],
            'provider'
          ],
          [['{"choices":[{"delta":{"refusal":"refused"}}]}', '[DONE]'], 'provider'],
          [['{"choices":[{"delta":{"future_part":"unknown"}}]}', '[DONE]'], 'provider'],
          [
            [`{"choices":[{"delta":{"content":"${'x'.repeat(25_601)}"}}]}`, '[DONE]'],
            'unsupported'
          ]
        ] as const) {
          const fetch = respondWith(events)
          const { model, prompt } = yield* prepare('Explain')
          const error = yield* model
            .stream(prompt)
            .pipe(Stream.runCollect, withFetch(fetch), Effect.flip)
          expect(error).toMatchObject({ _tag: 'ConversationModelFailure', reason })
          expect(fetch).toHaveBeenCalledTimes(1)
        }
      }).pipe(Effect.provide(layer))
  )
  it.effect(
    'rejects oversized complete events independently of the output byte limit',
    () =>
      Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        const failure = yield* model.stream(prompt).pipe(Stream.runCollect, Effect.flip)
        expect(failure.reason).toBe('provider')
      }).pipe(
        Effect.provide(
          selectConversationModelLayer({
            WORKERS_AI_ENABLED: 'true',
            AI: {
              run: () =>
                Promise.resolve(
                  streamResponse([`{"response":"${'x'.repeat(131_073)}"}`, '[DONE]'])
                    .body
                )
            }
          })
        )
      )
  )

  it.effect(
    'rejects empty and ambiguous answers before emitting text but preserves terminal failures',
    () =>
      Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        for (const [frames, reason] of [
          [[], 'provider'],
          [['{"response":""}'], 'provider'],
          [['{"choices":[{"delta":{},"finish_reason":"stop"}]}'], 'provider'],
          [['{"response":"x","choices":[{"delta":{"content":"x"}}]}'], 'provider'],
          [['{"choices":[{"delta":{},"finish_reason":"length"}]}'], 'output-limit'],
          [
            ['{"choices":[{"delta":{},"finish_reason":"content_filter"}]}'],
            'incomplete'
          ]
        ] as const) {
          const events: Array<ConversationModelEvent> = []
          const failure = yield* model.stream(prompt).pipe(
            Stream.runForEach((event) => Effect.sync(() => events.push(event))),
            withFetch(respondWith([...frames, '[DONE]'])),
            Effect.flip
          )
          expect(failure.reason).toBe(reason)
          expect(events.filter((event) => event.type === 'text-delta')).toEqual([])
        }
      }).pipe(Effect.provide(layer))
  )

  it.effect('retains request id and model across partial metadata updates', () =>
    Effect.gen(function* () {
      const { model, prompt } = yield* prepare('Explain')
      const events = yield* model.stream(prompt).pipe(Stream.runCollect)
      expect(
        events.filter((event) => event.type === 'metadata').slice(1)
      ).toMatchObject([
        { modelId: 'actual' },
        { modelId: 'actual', providerRequestId: 'first' },
        { modelId: 'updated', providerRequestId: 'first' }
      ])
    }).pipe(
      Effect.provide(layer),
      withFetch(
        respondWith([
          '{"model":"actual"}',
          '{"id":"first"}',
          '{"model":"updated","response":"answer"}',
          '[DONE]'
        ])
      )
    )
  )

  it.effect(
    'preserves partial output and token usage when the provider reaches its output limit',
    () => {
      const fetch = respondWith([
        '{"id":"response-1","model":"gpt-4o-mini-snapshot","choices":[{"delta":{"content":"Saved partial answer"},"finish_reason":null}]}',
        '{"choices":[{"delta":{},"finish_reason":"length"}]}',
        '{"choices":[],"usage":{"prompt_tokens":40,"completion_tokens":100}}',
        '[DONE]'
      ])
      return Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        const events: Array<ConversationModelEvent> = []
        const error = yield* Effect.flip(
          model
            .stream(prompt)
            .pipe(Stream.runForEach((event) => Effect.sync(() => events.push(event))))
        )
        expect(events).toContainEqual({
          type: 'text-delta',
          text: 'Saved partial answer'
        })
        expect(
          events.find(
            (event) =>
              event.type === 'metadata' && event.providerRequestId !== undefined
          )
        ).toMatchObject({
          modelId: 'gpt-4o-mini-snapshot',
          providerRequestId: 'response-1'
        })
        expect(events.at(-1)).toMatchObject({
          type: 'finish',
          reason: 'length',
          inputTokens: 40,
          outputTokens: 100
        })
        expect(error.reason).toBe('output-limit')
      }).pipe(Effect.provide(layer), withFetch(fetch))
    }
  )

  it.effect('does not confuse output bytes with tokens', () => {
    const answer =
      'This answer has more than one hundred bytes of ordinary text, but the provider reports only twenty four tokens in the completed response.'
    const fetch = respondWith([
      // oxlint-disable-next-line effect/noGlobals -- serialized provider fixture
      JSON.stringify({
        choices: [{ delta: { content: answer }, finish_reason: 'stop' }],
        usage: { completion_tokens: 24 }
      }),
      '[DONE]'
    ])
    return Effect.gen(function* () {
      const { model, prompt } = yield* prepare('Explain')
      const events = yield* model.stream(prompt).pipe(Stream.runCollect)
      expect(events).toContainEqual({ type: 'text-delta', text: answer })
      expect(events.at(-1)).toMatchObject({ type: 'finish', outputTokens: 24 })
    }).pipe(Effect.provide(layer), withFetch(fetch))
  })

  it.effect(
    'fails explicitly on non-text provider content and never retries inference',
    () => {
      const fetch = respondWith([
        '{"choices":[{"delta":{"content":"prefix","tool_calls":[{"name":"replay"}]},"finish_reason":null}]}',
        '[DONE]'
      ])
      return Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        const error = yield* Effect.flip(model.stream(prompt).pipe(Stream.runCollect))
        expect(error._tag).toBe('ConversationModelFailure')
        expect(fetch).toHaveBeenCalledTimes(1)
      }).pipe(Effect.provide(layer), withFetch(fetch))
    }
  )

  it.effect('does not treat a severed stream as a completed answer', () => {
    const fetch = respondWith([
      '{"choices":[{"delta":{"content":"Partial answer"},"finish_reason":null}]}'
    ])
    return Effect.gen(function* () {
      const { model, prompt } = yield* prepare('Explain')
      const error = yield* Effect.flip(model.stream(prompt).pipe(Stream.runCollect))
      expect(error.reason).toBe('provider')
      expect(failureMessage(error)).not.toContain('test-key')
    }).pipe(Effect.provide(layer), withFetch(fetch))
  })

  it.effect('interrupts the request and cancels the response reader when stopped', () =>
    Effect.gen(function* () {
      const firstText = yield* Deferred.make<undefined>()
      let cancelled = false
      let requestSignal: AbortSignal | null | undefined
      const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
        requestSignal = init?.signal
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    'data: {"choices":[{"delta":{"content":"Partial answer"},"finish_reason":null}]}\n\n'
                  )
                )
              },
              cancel() {
                cancelled = true
              }
            }),
            { headers: { 'content-type': 'text/event-stream' } }
          )
        )
      })
      const { model, prompt } = yield* prepare('Explain')
      const fiber = yield* model.stream(prompt).pipe(
        Stream.runForEach((event) => {
          if (event.type === 'text-delta') {
            return Deferred.succeed(firstText, undefined)
          }
          return Effect.void
        }),
        withFetch(fetch),
        Effect.forkChild
      )
      yield* Deferred.await(firstText)
      yield* Fiber.interrupt(fiber)
      expect(requestSignal?.aborted).toBe(true)
      expect(cancelled).toBe(true)
    }).pipe(Effect.provide(layer))
  )
})

it.effect(
  'accepts the captured Workers AI compatible terminal usage frame without counting tokens twice',
  () =>
    Effect.gen(function* () {
      const captured = yield* Effect.promise(() =>
        readFile(
          new URL('./fixtures/workers-ai-compatible.sse', import.meta.url),
          'utf8'
        )
      )
      const fetch = vi.fn(() =>
        Promise.resolve(
          new Response(captured, { headers: { 'content-type': 'text/event-stream' } })
        )
      )
      const { model, prompt } = yield* prepare('Streaming test')
      const events = yield* model
        .stream(prompt)
        .pipe(Stream.runCollect, withFetch(fetch))
      expect(
        events
          .filter((event) => event.type === 'text-delta')
          .map((event) => event.text)
          .join('')
      ).toBe('Streaming test passed.')
      expect(events.filter((event) => event.type === 'metadata')).toHaveLength(2)
      expect(events.filter((event) => event.type === 'finish')).toEqual([
        { type: 'finish', reason: 'stop', inputTokens: 21, outputTokens: 5 }
      ])
    }).pipe(Effect.provide(layer))
)

it.effect(
  'rejects conflicting terminal reasons, repeated terminals without usage, and text after completion',
  () =>
    Effect.gen(function* () {
      const invalidTerminals = [
        '{"choices":[{"delta":{},"finish_reason":"length"}],"usage":{"completion_tokens":5}}',
        '{"choices":[{"delta":{},"finish_reason":"stop"}]}',
        '{"choices":[{"delta":{"content":"late text"},"finish_reason":"stop"}],"usage":{"completion_tokens":5}}'
      ]
      for (const terminal of invalidTerminals) {
        const fetch = respondWith([
          '{"choices":[{"delta":{"content":"prefix"},"finish_reason":"stop"}]}',
          terminal,
          '[DONE]'
        ])
        const { model, prompt } = yield* prepare('Streaming test')
        const error = yield* model
          .stream(prompt)
          .pipe(Stream.runCollect, withFetch(fetch), Effect.flip)
        expect(error).toMatchObject({
          _tag: 'ConversationModelFailure',
          reason: 'provider'
        })
      }
    }).pipe(Effect.provide(layer))
)

it.effect(
  'treats reaching the token ceiling as interrupted regardless of the provider finish reason',
  () =>
    Effect.gen(function* () {
      const native = selectConversationModelLayer(
        {
          WORKERS_AI_ENABLED: 'true',
          AI: {
            run: () =>
              Promise.resolve(
                streamResponse([
                  '{"response":"Partial native answer","usage":{"completion_tokens":100}}',
                  '{"usage":{"prompt_tokens":21}}',
                  '[DONE]'
                ]).body
              )
          }
        },
        { maxOutputTokens: 100 }
      )
      yield* Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        const events: Array<ConversationModelEvent> = []
        const error = yield* model.stream(prompt).pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          Effect.flip
        )
        expect(events).toContainEqual({
          type: 'text-delta',
          text: 'Partial native answer'
        })
        expect(events.at(-1)).toEqual({
          type: 'finish',
          reason: 'unknown',
          inputTokens: 21,
          outputTokens: 100
        })
        expect(error.reason).toBe('output-limit')
      }).pipe(Effect.provide(native))
      const fetch = respondWith([
        '{"choices":[{"delta":{"content":"Complete answer"},"finish_reason":"stop"}],"usage":{"completion_tokens":100}}',
        '[DONE]'
      ])
      yield* Effect.gen(function* () {
        const { model, prompt } = yield* prepare('Explain')
        const events: Array<ConversationModelEvent> = []
        const error = yield* model.stream(prompt).pipe(
          Stream.runForEach((event) => Effect.sync(() => events.push(event))),
          withFetch(fetch),
          Effect.flip
        )
        expect(error.reason).toBe('output-limit')
        expect(events.at(-1)).toMatchObject({
          type: 'finish',
          reason: 'stop',
          outputTokens: 100
        })
      }).pipe(Effect.provide(layer))
    })
)
