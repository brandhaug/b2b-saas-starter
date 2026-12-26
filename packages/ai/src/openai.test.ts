/// <reference types="node" />

import { narrowedCauseTag } from '@b2b-saas-starter/failure/narrowing'
import { failureMessage } from '@b2b-saas-starter/failure'
// oxlint-disable-next-line effect/noNodeBuiltinImport -- loopback server verifies native fetch redirect behavior
import { createServer } from 'node:http'
import { describe, expect, it, vi } from '@effect/vitest'
import { Effect, Layer, Redacted, Schema, Stream } from 'effect'
import { LanguageModel, Prompt } from 'effect/ai'
import {
  PlatformHttpClientLive,
  wireHttpClient,
  type WireRequest
} from '@b2b-saas-starter/failure/http-client'
import { type OpenAIConfig, makeOpenAIModel } from './openai.ts'
import { selectProvider } from './provider-selection.ts'
import { ask, askFails, assistantOn } from './test-ask.ts'

/** The wire body the adapter reads; one place for the platform's Response. */
function jsonResponse(body: unknown, status = 200) {
  // oxlint-disable-next-line effect/noGlobals -- hand-serialized fixture JSON is the point of a wire-body double
  return new Response(JSON.stringify(body), { status })
}

/** Captures what the adapter posted, so assertions read the real call. */
function stubWire(respond: () => Response) {
  const posted: Array<{
    url: string
    headers: Readonly<Record<string, string>>
    body: string
  }> = []
  const wire = vi.fn((url: string, request: WireRequest) => {
    posted.push({ url, headers: request.headers, body: request.body })
    return respond()
  })
  return { posted, wire }
}

/** The adapter over a fixture transport: the wire never leaves the test. */
function modelOn(
  respond: Parameters<typeof wireHttpClient>[0],
  config: OpenAIConfig = TEST_CONFIG
) {
  return makeOpenAIModel(config).pipe(Layer.provide(wireHttpClient(respond)))
}

const TEST_CONFIG: OpenAIConfig = { apiKey: Redacted.make('test-key') }

describe('openai-compatible model', () => {
  it('posts the normalized prompt and answers with the first choice', () => {
    const { posted, wire } = stubWire(() =>
      jsonResponse({
        choices: [
          {
            message: {
              role: 'assistant',
              content: 'The onboarding checklist.',
              refusal: null,
              annotations: []
            },
            finish_reason: 'stop'
          }
        ]
      })
    )
    return ask(assistantOn(modelOn(wire)), (reply) => {
      expect(reply.answer).toBe('The onboarding checklist.')
      expect(reply.provider).toBe('openai-compatible')
      expect(reply.modelId).toBe('gpt-4o-mini')
      expect(reply.usedTools).toEqual([])

      expect(posted).toHaveLength(1)
      expect(posted[0]?.url).toBe('https://api.openai.com/v1/chat/completions')
      expect(posted[0]?.headers).toMatchObject({
        authorization: 'Bearer test-key',
        'content-type': 'application/json'
      })
      // oxlint-disable-next-line effect/noGlobals -- the assertion reads the raw wire body the adapter posted
      const body = JSON.parse(posted[0]?.body ?? '{}')
      expect(body.model).toBe('gpt-4o-mini')
      expect(body.max_tokens).toBe(4096)
      expect(body.messages).toEqual([
        {
          role: 'system',
          content: expect.stringContaining('Do not claim to execute actions')
        },
        { role: 'user', content: 'What changed?' }
      ])
    })
  })

  it('keeps the env API key redacted in the selected config until the header', () => {
    const plaintext = 'sk-openai-must-not-leak'
    const choice = selectProvider({ OPENAI_API_KEY: plaintext })
    if (choice.provider !== 'openai-compatible') {
      return expect.fail('a set OPENAI_API_KEY must select the OpenAI adapter')
    }
    // The selection reaches layer construction, spans and logs serialized.
    // oxlint-disable-next-line effect/noGlobals -- the assertion is what JSON serialization (logs, spans, causes) exposes
    expect(JSON.stringify(choice)).not.toContain(plaintext)
    const { posted, wire } = stubWire(() =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] })
    )
    return ask(assistantOn(modelOn(wire, choice.config)), () => {
      expect(posted[0]?.headers.authorization).toBe(`Bearer ${plaintext}`)
    })
  })

  it('honors baseUrl and modelId overrides', () => {
    const { posted, wire } = stubWire(() =>
      jsonResponse({ choices: [{ message: { content: 'x' } }] })
    )
    return ask(
      assistantOn(
        modelOn(wire, {
          apiKey: Redacted.make('test-key'),
          baseUrl: 'https://proxy.example.com/v1',
          modelId: 'other-model'
        })
      ),
      (reply) => {
        expect(posted[0]?.url).toBe('https://proxy.example.com/v1/chat/completions')
        expect(reply.modelId).toBe('other-model')
      }
    )
  })

  it.effect('refuses a prompt carrying a part it cannot send as plain chat', () => {
    const { posted, wire } = stubWire(() =>
      jsonResponse({ choices: [{ message: { content: 'never read' } }] })
    )
    return Effect.gen(function* () {
      const model = yield* LanguageModel.LanguageModel
      const error = yield* Effect.flip(
        model.generateText({
          prompt: Prompt.make([
            {
              role: 'user',
              content: [
                { type: 'text', text: 'summarize this' },
                { type: 'file', mediaType: 'text/plain', data: 'notes.txt' }
              ]
            }
          ])
        })
      )
      expect(error._tag).toBe('AiError')
      expect(error.reason._tag).toBe('InvalidUserInputError')
      expect(posted).toHaveLength(0)
    }).pipe(Effect.provide(modelOn(wire)))
  })

  it.effect('refuses structured-output requests before any request is sent', () => {
    const { posted, wire } = stubWire(() =>
      jsonResponse({ choices: [{ message: { content: 'never read' } }] })
    )
    return Effect.gen(function* () {
      const model = yield* LanguageModel.LanguageModel
      const error = yield* Effect.flip(
        model.generateObject({
          prompt: 'Answer with a reply object.',
          schema: Schema.Struct({ answer: Schema.String }),
          objectName: 'reply'
        })
      )
      expect(failureMessage(error)).toContain('structured output')
      expect(posted).toHaveLength(0)
    }).pipe(Effect.provide(modelOn(wire)))
  })

  it('maps a rate-limited provider onto AssistantUnavailable', () => {
    const { wire } = stubWire(() => jsonResponse({ error: 'slow down' }, 429))
    return askFails(assistantOn(modelOn(wire)), (error) => {
      expect(error._tag).toBe('AssistantUnavailable')
      expect(error.reason).toBe('Assistant provider request failed.')
      expect(narrowedCauseTag(error)).toBe('RateLimitError')
    })
  })

  it('does not retry or expose transport diagnostics', () => {
    const wire = vi.fn(() =>
      Promise.reject(new Error('Bearer test-key private payload'))
    )
    return askFails(assistantOn(modelOn(wire)), (error) => {
      expect(wire).toHaveBeenCalledTimes(1)
      expect(error._tag).toBe('AssistantUnavailable')
      expect(error.reason).toBe('Assistant provider request failed.')
      expect(error.reason).not.toContain('test-key')
      expect(error.reason).not.toContain('private payload')
    })
  })

  it('refuses prose accompanied by non-text message parts without a finish reason', () => {
    return Promise.all(
      [
        { tool_calls: [{}] },
        { function_call: {} },
        { refusal: 'refused' },
        { audio: {} }
      ].map((part) => {
        const { wire } = stubWire(() =>
          jsonResponse({ choices: [{ message: { content: 'prefix', ...part } }] })
        )
        return askFails(assistantOn(modelOn(wire)), (error) => {
          expect(error._tag).toBe('AssistantUnavailable')
        })
      })
    )
  })

  it('fails unavailable when the response body has no usable choice', () => {
    const { wire } = stubWire(() => jsonResponse({ choices: [] }))
    return askFails(assistantOn(modelOn(wire)), (error) => {
      expect(error._tag).toBe('AssistantUnavailable')
      expect(error.reason).toBe('Assistant provider request failed.')
    })
  })

  it.effect('does not follow a redirect to another endpoint', () =>
    Effect.gen(function* () {
      let targetReceivedRequest = 0
      const server = createServer((request, response) => {
        if (request.url === '/v1/chat/completions') {
          response.writeHead(307, { location: '/redirect-target' }).end()
          return
        }
        if (request.url === '/redirect-target') {
          targetReceivedRequest += 1
          response.writeHead(200, { 'content-type': 'application/json' }).end(
            // oxlint-disable-next-line effect/noGlobals -- wire fixture body
            JSON.stringify({ choices: [{ message: { content: 'leaked' } }] })
          )
        }
      })
      const listeningServer = yield* Effect.acquireRelease(
        Effect.promise(
          () =>
            new Promise<typeof server>((resolve, reject) => {
              server.once('error', reject)
              server.listen(0, '127.0.0.1', () => resolve(server))
            })
        ),
        (activeServer) =>
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                activeServer.close(() => resolve())
              })
          )
      )
      const address = listeningServer.address()
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Node's address API returns a string for named pipes
      if (address === null || typeof address === 'string') {
        return yield* Effect.die('test server did not expose a port')
      }
      yield* Effect.promise(() =>
        askFails(
          assistantOn(
            makeOpenAIModel({
              apiKey: Redacted.make('test-key'),
              baseUrl: `http://127.0.0.1:${address.port}/v1`
            }).pipe(Layer.provide(PlatformHttpClientLive))
          ),
          (error) => expect(error._tag).toBe('AssistantUnavailable')
        )
      )
      expect(targetReceivedRequest).toBe(0)
    })
  )
})

it.effect(
  'streams assistant history and records actual model, finish reason and usage',
  () => {
    const { posted, wire } = stubWire(
      () =>
        new Response(
          [
            'data: {"id":"response-1","model":"actual-model","choices":[{"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":7}}\n\n',
            'data: [DONE]\n\n'
          ].join(''),
          { headers: { 'content-type': 'text/event-stream' } }
        )
    )
    return Effect.gen(function* () {
      const model = yield* LanguageModel.LanguageModel
      const events = yield* model
        .streamText({
          prompt: Prompt.make([
            { role: 'user', content: 'Earlier question' },
            { role: 'assistant', content: [{ type: 'text', text: 'Earlier answer' }] },
            { role: 'user', content: 'Continue' }
          ]),
          toolChoice: 'none'
        })
        .pipe(Stream.runCollect)
      expect(events.find((event) => event.type === 'text-delta')).toMatchObject({
        delta: 'Hello'
      })
      expect(
        events.find(
          (event) =>
            event.type === 'response-metadata' && event.modelId === 'actual-model'
        )
      ).toMatchObject({
        modelId: 'actual-model',
        id: 'response-1'
      })
      expect(events.find((event) => event.type === 'finish')).toMatchObject({
        reason: 'stop',
        usage: { inputTokens: { total: 42 }, outputTokens: { total: 7 } }
      })
      expect(posted[0]?.body).toContain('Earlier answer')
      expect(posted[0]?.body).toContain('"stream":true')
    }).pipe(Effect.provide(modelOn(wire)))
  }
)
