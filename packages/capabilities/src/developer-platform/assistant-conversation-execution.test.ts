import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { expect, it, layer, vi } from '@effect/vitest'
import { Deferred, Effect, Fiber, Layer, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import {
  ConversationModel,
  ConversationModelFailure,
  type ConversationModelEvent
} from '@b2b-saas-starter/ai/conversation'
import { prepareConversationContext } from '@b2b-saas-starter/ai/conversation-context'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { AuditEventLog } from '../governance/audit-event-log.ts'
import { LIVE_SUITE_TIMEOUT } from '../testing/live-harness.ts'
import { seedWorkspaceCapabilities } from '../testing/seed-workspace.ts'
import {
  modelLimits,
  signInConversationOwner
} from '../testing/conversation-fixture.ts'
import { makeTestConversationLedger } from '../testing/conversation-ledger.ts'
import { seedWorkspaceRecord } from '../seed-identity.ts'
import { AssistantAdmission } from '../assistant/admission.ts'
import { AssistantDirectory } from '../assistant/directory.ts'
import { acceptConversationAnswer } from './assistant-conversation-admission.ts'
import {
  executeConversationAnswer,
  finishConversationAttempt
} from './assistant-conversation-execution.ts'
import {
  ConversationUnavailable,
  type ConversationAttempt
} from './assistant-conversation.ts'

/**
 * How the finished-attempt audit can go missing silently:
 * - the audit insert fails after the terminal write committed and the failure
 *   is swallowed, so operators get no `audit_write_gap` to reconcile usage;
 * - the audit failure turns the committed terminal attempt into an error.
 */

const running: ConversationAttempt = {
  id: 'attempt-audit-gap',
  questionId: 'question',
  createdAt: '2026-09-15T12:00:00.000Z',
  deadline: 600_000,
  status: 'Running',
  reason: null,
  completedAt: null,
  provider: 'mock',
  modelId: 'model',
  providerRequestId: 'request',
  finishReason: 'stop',
  inputTokens: 3,
  outputTokens: 5,
  omittedExchanges: 0,
  evidence: null
}

const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
const decodeLine = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))

const services = Layer.mergeAll(
  Layer.mock(AssistantAdmission, { release: () => Effect.void }),
  Layer.mock(AssistantDirectory, {
    get: (id) =>
      Effect.succeed({
        id,
        workspaceId: WorkspaceId.make('workspace'),
        creatorUserId: UserId.make('owner'),
        requiredPermissions: [],
        policyRevision: 0,
        runAccessRevision: 0,
        createdAt: '2026-09-15T11:00:00.000Z',
        deletedAt: null,
        cleanedAt: null
      })
  }),
  Layer.mock(AuditEventLog, {
    record: () =>
      Effect.fail(
        new CapabilityUnavailable({
          capability: 'audit-log',
          reason: 'persistence_sql'
        })
      )
  })
)

it.effect(
  'keeps a committed terminal attempt and reports the lost finished-attempt audit as a gap',
  () =>
    Effect.gen(function* () {
      const terminal = yield* finishConversationAttempt(
        { update: () => Effect.succeed(true) },
        'conversation',
        running,
        'Completed',
        null
      )

      expect(terminal).toMatchObject({ id: running.id, status: 'Completed' })
      const signals = errors.mock.calls.map(([line]) => decodeLine(String(line)))
      expect(signals).toEqual([
        expect.objectContaining({
          event: 'operations.failure',
          signal: 'audit_write_gap',
          evidence: expect.objectContaining({
            operation: 'AssistantConversation.recordOutcome',
            capability: 'audit-log',
            reason: 'persistence_sql',
            eventType: 'assistant_attempt.finished',
            targetId: running.id
          })
        })
      ])
    }).pipe(Effect.provide(services))
)

const partialAnswer: ReadonlyArray<ConversationModelEvent> = [
  {
    type: 'metadata',
    provider: 'mock',
    modelId: 'deadline-model',
    providerRequestId: 'deadline-request'
  },
  { type: 'text-delta', text: 'Saved prefix' }
]

/**
 * Accepts one question against D1 and starts its answer. `streaming` resolves
 * once the partial answer was emitted, so a case can move the clock knowing the
 * provider is the only thing still running.
 */
const startAnswer = Effect.fn('ConversationExecutionTest.startAnswer')(function* (
  ending: Stream.Stream<ConversationModelEvent, ConversationModelFailure>,
  failRead = false
) {
  const directory = yield* AssistantDirectory
  const credential = yield* signInConversationOwner(seedWorkspaceRecord.id)
  const row = yield* directory.create({
    id: `execution-${credential.userId}`,
    workspaceId: seedWorkspaceRecord.id,
    creatorUserId: credential.userId
  })
  const { execution, ledger } = makeTestConversationLedger()
  const streaming = yield* Deferred.make<undefined>()
  const emitted: Array<string> = []
  const model = ConversationModel.of({
    prepare: (input) => prepareConversationContext(input, modelLimits),
    stream: () =>
      Stream.fromIterable(partialAnswer).pipe(
        Stream.concat(
          Stream.fromEffect(Deferred.succeed(streaming, undefined)).pipe(Stream.drain)
        ),
        Stream.concat(ending)
      )
  })
  const answer = yield* Effect.gen(function* () {
    const { attempt } = yield* acceptConversationAnswer({
      credential,
      row,
      operation: { question: 'Hello', idempotencyKey: 'first' },
      ledger,
      executionBusy: false,
      savedText: () => Effect.succeed(''),
      limits: { deadlineMs: 300_000, activeLimit: 3, rateLimit: 20 }
    })
    return yield* executeConversationAnswer({
      conversationId: row.id,
      attempt,
      execution: yield* execution(attempt.id),
      ledger: {
        ...ledger,
        attempt: (id) => {
          if (failRead) {
            return Effect.fail(new ConversationUnavailable({ reason: 'storage' }))
          }
          return ledger.attempt(id)
        }
      },
      emit: (event) => {
        if (event.type === 'text-delta') {
          emitted.push(event.text)
        }
      },
      persistOutput: Effect.void,
      finish: (current, status, reason) =>
        finishConversationAttempt(ledger, row.id, current, status, reason)
    }).pipe(Effect.exit, Effect.forkChild)
  }).pipe(Effect.provideService(ConversationModel, model))
  return { answer, directory, emitted, ledger, row, streaming }
})

layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'conversation execution over D1',
  // oxlint-disable-next-line no-shadow -- the Effect layer supplies its own fixture-bound test API
  (it) => {
    it.effect('records a failed ledger read as a storage interruption', () =>
      Effect.gen(function* () {
        const run = yield* startAnswer(Stream.empty, true)
        yield* Fiber.join(run.answer)
        expect(yield* run.ledger.latestAttempt()).toMatchObject({
          status: 'Interrupted',
          reason: 'storage'
        })
        expect(run.emitted).toEqual([])
      })
    )
    it.effect('ends at the deadline and keeps the provider metadata', () =>
      Effect.gen(function* () {
        const run = yield* startAnswer(Stream.never)
        yield* Deferred.await(run.streaming)
        yield* TestClock.adjust('5 minutes')
        yield* Fiber.join(run.answer)
        expect(run.emitted).toEqual(['Saved prefix'])
        expect(yield* run.ledger.latestAttempt()).toMatchObject({
          status: 'Interrupted',
          reason: 'deadline_or_stop',
          provider: 'mock',
          modelId: 'deadline-model',
          providerRequestId: 'deadline-request'
        })
      })
    )

    it.effect('stops a silent provider within fifteen seconds of a revocation', () =>
      Effect.gen(function* () {
        const run = yield* startAnswer(Stream.never)
        yield* Deferred.await(run.streaming)
        yield* run.directory.invalidateAccess(
          { conversationId: run.row.id },
          { interruptRuns: true }
        )
        yield* TestClock.adjust('15 seconds')
        yield* Fiber.join(run.answer)
        expect(yield* run.ledger.latestAttempt()).toMatchObject({
          status: 'Interrupted',
          reason: 'authority'
        })
      })
    )

    it.effect('keeps running when an access change does not interrupt runs', () =>
      Effect.gen(function* () {
        const release = yield* Deferred.make<undefined>()
        const run = yield* startAnswer(
          Stream.fromEffect(Deferred.await(release)).pipe(
            Stream.map(
              () =>
                ({ type: 'text-delta', text: ' tail' }) satisfies ConversationModelEvent
            )
          )
        )
        yield* Deferred.await(run.streaming)
        yield* run.directory.invalidateAccess({ conversationId: run.row.id })
        // The next event runs the same authority check the timer does.
        yield* Deferred.succeed(release, undefined)
        yield* Fiber.join(run.answer)
        expect(run.emitted).toEqual(['Saved prefix', ' tail'])
        expect(yield* run.ledger.latestAttempt()).toMatchObject({ status: 'Completed' })
      })
    )

    for (const [failure, reason] of [
      ['provider', 'provider'],
      ['output-limit', 'output_limit']
    ] as const) {
      it.effect(`records a ${failure} failure after partial output`, () =>
        Effect.gen(function* () {
          const run = yield* startAnswer(
            Stream.fail(
              new ConversationModelFailure({
                reason: failure,
                message: 'Synthetic provider failure'
              })
            )
          )
          yield* Fiber.join(run.answer)
          expect(run.emitted).toEqual(['Saved prefix'])
          expect(yield* run.ledger.latestAttempt()).toMatchObject({
            status: 'Interrupted',
            reason
          })
        })
      )
    }
  }
)
