import { expect, it } from '@effect/vitest'
import { TestClock } from 'effect/testing'
import { Deferred, Effect, Fiber, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import {
  observeConversationAttempt,
  type AttemptSnapshot
} from './assistant-conversation-events.ts'

const snapshot: AttemptSnapshot = {
  question: {
    id: 'question',
    text: 'Explain',
    taskId: null,
    createdAt: '2026-09-15T00:00:00.000Z'
  },
  attempt: {
    id: 'attempt',
    questionId: 'question',
    text: 'Saved answer',
    status: 'Completed',
    reason: null,
    createdAt: '2026-09-15T00:00:00.000Z',
    completedAt: '2026-09-15T00:00:01.000Z',
    deadline: 600_000,
    provider: null,
    modelId: null,
    providerRequestId: null,
    finishReason: 'stop',
    inputTokens: null,
    outputTokens: null,
    omittedExchanges: 0,
    evidence: null
  },
  policyRevision: 2
}

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Json))

function replayCursor(position: ReadonlyArray<string | number>): string {
  return Base64.encode(encodeJson(position))
}

it.effect(
  'replays only the suffix after a valid cursor and includes the terminal state',
  () =>
    Effect.gen(function* () {
      const id = replayCursor(['conversation', 'attempt', 2, 6, 'Running'])
      const response = yield* observeConversationAttempt(
        'conversation',
        Effect.succeed(snapshot),
        id
      )
      const body = yield* Effect.promise(() => response.text())
      expect(body).toContain('event: text')
      expect(body).toContain('"delta":"answer"')
      expect(body).toContain('event: state')
      expect(body).toContain('event: terminal')
      expect(body).not.toContain('event: snapshot')
    })
)

for (const [name, cursor] of [
  ['missing', null],
  ['malformed base64', '!'],
  ['malformed JSON', Base64.encode('invalid')],
  ['foreign conversation', replayCursor(['other', 'attempt', 2, 6, 'Running'])],
  ['foreign attempt', replayCursor(['conversation', 'other', 2, 6, 'Running'])],
  [
    'obsolete permission revision',
    replayCursor(['conversation', 'attempt', 1, 6, 'Running'])
  ],
  ['lost unsaved tail', replayCursor(['conversation', 'attempt', 2, 99, 'Running'])]
] satisfies ReadonlyArray<readonly [string, string | null]>) {
  it.effect(`falls back to saved authoritative history for a ${name} cursor`, () =>
    Effect.gen(function* () {
      const response = yield* observeConversationAttempt(
        'conversation',
        Effect.succeed(snapshot),
        cursor
      )
      const body = yield* Effect.promise(() => response.text())
      expect(body).toContain('event: snapshot')
      expect(body).toContain('Saved answer')
    })
  )
}

it.effect('checks current access before disclosing replay content', () =>
  Effect.gen(function* () {
    const id = replayCursor(['conversation', 'attempt', 2, 6, 'Running'])
    const response = yield* observeConversationAttempt(
      'conversation',
      Effect.fail('revoked'),
      id
    )
    const body = yield* Effect.promise(() => response.text())
    expect(body).toContain('access_unavailable')
    expect(body).not.toContain('Saved answer')
  })
)

it.effect(
  'emits a single state when a policy revision and status change together',
  () =>
    Effect.gen(function* () {
      const first = yield* Deferred.make<undefined>()
      let reads = 0
      const response = yield* observeConversationAttempt(
        'conversation',
        Effect.gen(function* (): Effect.fn.Return<AttemptSnapshot> {
          if (reads++ > 0) {
            return snapshot
          }
          yield* Deferred.succeed(first, undefined)
          return {
            ...snapshot,
            policyRevision: 1,
            attempt: {
              ...snapshot.attempt,
              status: 'Running',
              completedAt: null,
              reason: null
            }
          }
        })
      )
      const body = yield* Effect.promise(() => response.text()).pipe(Effect.forkScoped)
      yield* Deferred.await(first)
      yield* TestClock.adjust('250 millis')
      expect((yield* Fiber.join(body)).match(/event: state/g)).toHaveLength(2)
    })
)
