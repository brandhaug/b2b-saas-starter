import { describe, expect, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import {
  admitConversationOperation,
  conversationHistoryPage,
  canonicalConversationOperation,
  ConversationAttempt,
  type ConversationAcceptance
} from './assistant-conversation.ts'

const attempt: ConversationAttempt = {
  id: 'answer',
  questionId: 'question',
  createdAt: '2026-09-15T12:00:00.000Z',
  deadline: 600_000,
  status: 'Interrupted',
  reason: 'provider',
  completedAt: '2026-09-15T12:01:00.000Z',
  provider: null,
  modelId: null,
  providerRequestId: null,
  finishReason: null,
  inputTokens: null,
  outputTokens: null,
  omittedExchanges: 0,
  evidence: null
}
const acceptance: ConversationAcceptance = {
  question: {
    id: 'question',
    text: 'Explain this workspace',
    createdAt: attempt.createdAt,
    taskId: null
  },
  attempt,
  joined: false
}

describe('conversation admission', () => {
  it.effect(
    'joins a terminal delivery before considering a different active answer',
    () =>
      Effect.gen(function* () {
        const result = yield* admitConversationOperation({
          payloadHash: 'same',
          previous: { payloadHash: 'same', acceptance },
          active: {
            ...attempt,
            id: 'another',
            status: 'Running',
            reason: null,
            completedAt: null
          }
        })
        expect(result?.attempt.id).toBe('answer')
        expect(result?.joined).toBe(true)
      })
  )
  it.effect('refuses different input under an accepted key', () =>
    Effect.gen(function* () {
      const result = yield* admitConversationOperation({
        payloadHash: 'changed',
        previous: { payloadHash: 'same', acceptance },
        active: null
      }).pipe(Effect.flip)
      expect(result.reason).toBe('idempotency_key_reused')
    })
  )
  it.effect('refuses a distinct send while running', () =>
    Effect.gen(function* () {
      const result = yield* admitConversationOperation({
        payloadHash: 'new',
        previous: null,
        active: { ...attempt, status: 'Running', reason: null, completedAt: null }
      }).pipe(Effect.flip)
      expect(result.reason).toBe('busy')
    })
  )
  it.effect('refuses retry after a newer attempt completed the same question', () =>
    Effect.gen(function* () {
      const result = yield* admitConversationOperation({
        payloadHash: 'new',
        previous: null,
        active: null,
        retry: {
          attemptId: attempt.id,
          latest: {
            ...attempt,
            id: 'completed-answer',
            status: 'Completed',
            reason: null,
            completedAt: attempt.completedAt
          }
        }
      }).pipe(Effect.flip)
      expect(result.reason).toBe('stale_retry')
    })
  )

  it('canonicalizes absent task references and preserves question content', () => {
    expect(
      canonicalConversationOperation({ idempotencyKey: 'a', question: 'Hello' })
    ).toBe('["send","Hello",null]')
    expect(
      canonicalConversationOperation({ idempotencyKey: 'b', question: 'Hello ' })
    ).not.toBe('["send","Hello",null]')
  })
})

describe('conversation history pages', () => {
  const attempts: ReadonlyArray<ConversationAttempt> = [
    {
      ...attempt,
      id: 'stopped',
      questionId: 'question-30',
      status: 'Stopped' satisfies ConversationAttempt['status']
    },
    {
      ...attempt,
      id: 'completed',
      questionId: 'question-30',
      status: 'Completed' satisfies ConversationAttempt['status'],
      reason: null
    }
  ]

  it('groups every attempt with its question in chronological order', () => {
    const page = conversationHistoryPage({
      questions: [{ ...acceptance.question, id: 'question-30' }],
      attempts,
      text: (id) => `${id} text`,
      nextCursor: 'question-30',
      policyRevision: 4
    })
    expect(
      page.items[0]?.attempts.map((answer) => [answer.status, answer.text])
    ).toEqual([
      ['Stopped', 'stopped text'],
      ['Completed', 'completed text']
    ])
    expect(page.nextCursor).toBe('question-30')
  })
})

describe('persisted attempt phases', () => {
  const decode = Schema.decodeUnknownSync(ConversationAttempt)

  it.each([
    { status: 'Running', reason: null, completedAt: null, createdAt: 'yesterday' },
    { status: 'Accepted', reason: 'provider', completedAt: null },
    { status: 'Running', reason: null, completedAt: '2026-09-15T12:01:00.000Z' },
    { status: 'Completed', reason: null, completedAt: null },
    { status: 'Completed', reason: null, completedAt: 'yesterday' },
    {
      status: 'Completed',
      reason: 'provider',
      completedAt: '2026-09-15T12:01:00.000Z'
    },
    { status: 'Interrupted', reason: 'provider', completedAt: null },
    { status: 'Stopped', reason: null, completedAt: '2026-09-15T12:01:00.000Z' }
  ])('refuses malformed $status records', (phase) => {
    expect(() => decode({ ...attempt, ...phase })).toThrow(/Expected/)
  })

  it.each([
    { status: 'Accepted', reason: null, completedAt: null },
    { status: 'Running', reason: null, completedAt: null },
    { status: 'Completed', reason: null, completedAt: '2026-09-15T12:01:00.000Z' },
    {
      status: 'Interrupted',
      reason: 'provider',
      completedAt: '2026-09-15T12:01:00.000Z'
    },
    { status: 'Stopped', reason: 'user', completedAt: '2026-09-15T12:01:00.000Z' }
  ])('restores valid $status records without changing saved evidence', (phase) => {
    const saved = { ...attempt, ...phase }
    expect(decode(saved)).toEqual(saved)
  })
})
