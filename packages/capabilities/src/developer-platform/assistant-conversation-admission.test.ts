import { WebhookDeliveryId } from '@b2b-saas-starter/db/ids'
import { expect, layer } from '@effect/vitest'
import { DateTime, Effect, Stream } from 'effect'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  ConversationModel,
  ConversationModelUnavailable
} from '@b2b-saas-starter/ai/conversation'
import {
  prepareConversationContext,
  type ConversationPrompt
} from '@b2b-saas-starter/ai/conversation-context'
import { WorkspaceContext } from '../workspace-context.ts'
import { WebhookInvestigationTasks } from './webhook-investigation-tasks.ts'
import { AssistantDirectory } from '../assistant/directory.ts'
import { AssistantAdmission } from '../assistant/admission.ts'
import { demoUserIdentity, seedWorkspaceRecord } from '../seed-identity.ts'
import { signInConversationOwner } from '../testing/conversation-fixture.ts'
import { makeTestConversationLedger } from '../testing/conversation-ledger.ts'
import { LIVE_SUITE_TIMEOUT } from '../testing/live-harness.ts'
import { seedWorkspaceCapabilities } from '../testing/seed-workspace.ts'
import {
  acceptConversationAnswer,
  type ConversationAdmissionLedger
} from './assistant-conversation-admission.ts'
import {
  ConversationUnavailable,
  type ConversationSend,
  type ConversationRetry
} from './assistant-conversation.ts'

const limits = {
  maxInputTokens: 64_000,
  maxOutputTokens: 16_000,
  providerContextTokens: 128_000,
  providerOutputTokens: 16_000
}
const setup = Effect.fn('ConversationAdmissionTest.setup')(function* (
  options: {
    failCommit?: boolean
    unavailableModel?: boolean
    maxInputTokens?: number
    activeLimit?: number
    rateLimit?: number
  } = {}
) {
  const directory = yield* AssistantDirectory
  const admission = yield* AssistantAdmission
  const credential = yield* signInConversationOwner(seedWorkspaceRecord.id)
  const row = yield* directory.create({
    id: `admission-${credential.userId}`,
    workspaceId: seedWorkspaceRecord.id,
    creatorUserId: credential.userId
  })
  const store = makeTestConversationLedger()
  const calls: Array<string> = []
  const prompts: Array<ConversationPrompt> = []
  const model = ConversationModel.of({
    prepare: Effect.fn('AdmissionTest.prepare')(function* (input) {
      prompts.push(input)
      if (options.unavailableModel) {
        return yield* new ConversationModelUnavailable({
          reason: 'unconfigured',
          message: 'No provider configured.'
        })
      }
      return yield* prepareConversationContext(input, {
        ...limits,
        maxInputTokens: options.maxInputTokens ?? limits.maxInputTokens
      })
    }),
    stream: () => Stream.empty
  })
  const counted = AssistantAdmission.of({
    ...admission,
    reserve: Effect.fn('AdmissionTest.reserve')((input) => {
      calls.push('reserve')
      return admission.reserve(input)
    }),
    commit: Effect.fn('AdmissionTest.commit')(function* (id) {
      calls.push('commit')
      if (options.failCommit) {
        return yield* new CapabilityUnavailable({
          capability: 'assistant-admission',
          reason: 'unavailable'
        })
      }
      yield* admission.commit(id)
    }),
    release: Effect.fn('AdmissionTest.release')((id) => {
      calls.push('release')
      return admission.release(id)
    })
  })
  const accept = Effect.fn('AdmissionTest.accept')(
    (
      operation: ConversationSend | ConversationRetry,
      ledger: ConversationAdmissionLedger = store.ledger,
      executionBusy = false
    ) =>
      acceptConversationAnswer({
        credential,
        row,
        operation,
        ledger,
        executionBusy,
        savedText: (id) => Effect.sync(() => store.texts.get(id) ?? ''),
        limits: {
          deadlineMs: 300_000,
          activeLimit: options.activeLimit ?? 3,
          rateLimit: options.rateLimit ?? 20
        }
      }).pipe(
        Effect.provideService(ConversationModel, model),
        Effect.provideService(AssistantAdmission, counted)
      )
  )
  return { store, accept, calls, prompts, admission, row }
})

layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'conversation admission',
  (it) => {
    it.effect(
      'refuses an unconfigured model and oversized current context before quota or ledger writes',
      () =>
        Effect.gen(function* () {
          const unavailable = yield* setup({ unavailableModel: true })
          expect(
            (yield* unavailable
              .accept({ question: 'Hello', idempotencyKey: 'no-model' })
              .pipe(Effect.flip))._tag
          ).toBe('ConversationModelUnavailable')
          expect(unavailable.calls).toEqual([])
          expect(yield* unavailable.store.ledger.questions()).toEqual([])
          const small = yield* setup({ maxInputTokens: 100 })
          expect(
            (yield* small
              .accept({ question: 'Hello', idempotencyKey: 'too-large' })
              .pipe(Effect.flip))._tag
          ).toBe('ConversationInputRejected')
          expect(small.calls).toEqual([])
        })
    )

    it.effect(
      'joins canonical duplicates before a full quota and an execution drain, while rejecting distinct input',
      () =>
        Effect.gen(function* () {
          const host = yield* setup({ activeLimit: 1, rateLimit: 1 })
          const operation = { question: 'Hello', idempotencyKey: 'first' }
          const first = yield* host.accept(operation)
          expect(
            (yield* host.accept(operation, host.store.ledger, true)).attempt.id
          ).toBe(first.attempt.id)
          expect(
            yield* host
              .accept({ ...operation, question: 'Changed' }, host.store.ledger, true)
              .pipe(Effect.flip)
          ).toMatchObject({
            _tag: 'ConversationConflict',
            reason: 'idempotency_key_reused'
          })
          expect(
            yield* host
              .accept(
                { ...operation, idempotencyKey: 'different' },
                host.store.ledger,
                true
              )
              .pipe(Effect.flip)
          ).toMatchObject({ _tag: 'ConversationConflict', reason: 'busy' })
          expect(host.calls).toEqual(['reserve', 'commit'])
          expect(host.prompts).toHaveLength(1)
        })
    )

    it.effect(
      'keeps one question across Retry and includes only successful historical answers',
      () =>
        Effect.gen(function* () {
          const host = yield* setup()
          const failed = yield* host.accept({
            question: 'First question',
            idempotencyKey: 'first'
          })
          yield* host.store.ledger.update({
            ...failed.attempt,
            status: 'Interrupted',
            completedAt: DateTime.formatIso(yield* DateTime.now),
            reason: 'provider'
          })
          host.store.texts.set(failed.attempt.id, 'Partial failed answer')
          yield* host.admission.release(failed.attempt.id)
          const retry = yield* host.accept({
            attemptId: failed.attempt.id,
            idempotencyKey: 'retry'
          })
          expect(retry.question.id).toBe(failed.question.id)
          expect(host.prompts[1]?.history).toEqual([])
          expect(host.prompts[1]?.failureObservations).toEqual([
            {
              questionId: failed.question.id,
              attemptId: failed.attempt.id,
              reason: 'provider'
            }
          ])
          yield* host.store.ledger.update({
            ...retry.attempt,
            status: 'Completed',
            reason: null,
            completedAt: DateTime.formatIso(yield* DateTime.now)
          })
          host.store.texts.set(retry.attempt.id, 'Successful answer')
          yield* host.admission.release(retry.attempt.id)
          yield* host.accept({ question: 'Follow up', idempotencyKey: 'follow-up' })
          expect(host.prompts[2]?.history).toEqual([
            {
              questionId: failed.question.id,
              question: 'First question',
              answer: 'Successful answer'
            }
          ])
          expect(yield* host.store.ledger.questions()).toHaveLength(2)
          expect(yield* host.store.ledger.attempts()).toHaveLength(3)
        })
    )

    it.effect(
      'bounds failure observations and excludes diagnostics, partial answers and task evidence',
      () =>
        Effect.gen(function* () {
          const host = yield* setup()
          const reasons = ['output_limit', 'provider', 'stopped', 'private diagnostic']
          for (const [index, reason] of reasons.entries()) {
            const accepted = yield* host.accept({
              question: `Question ${index}`,
              idempotencyKey: `failure-${index}`
            })
            let status: 'Stopped' | 'Interrupted' = 'Interrupted'
            if (reason === 'stopped') {
              status = 'Stopped'
            }
            yield* host.store.ledger.update({
              ...accepted.attempt,
              status,
              completedAt: DateTime.formatIso(yield* DateTime.now),
              reason,
              evidence: {
                taskId: 'private-task',
                sourceId: 'private-source',
                observedAt: '2026-09-18T00:00:00Z',
                text: 'private evidence'
              }
            })
            host.store.texts.set(accepted.attempt.id, 'private partial answer')
            yield* host.admission.release(accepted.attempt.id)
          }
          const accepted = yield* host.accept({
            question: 'Why did that stop?',
            idempotencyKey: 'next'
          })
          const execution = yield* host.store.execution(accepted.attempt.id)
          expect(host.prompts.at(-1)?.history).toEqual([])
          expect(
            host.prompts.at(-1)?.failureObservations?.map((failure) => failure.reason)
          ).toEqual(['provider', 'stopped', 'interrupted'])
          expect(
            execution.prompt.messages.map((message) => message.content).join('\n')
          ).not.toContain('private')
        })
    )

    it.effect(
      'retries with a safe failure observation when the referenced task is unavailable',
      () =>
        Effect.gen(function* () {
          const host = yield* setup()
          const first = yield* host.accept({
            question: 'Explain the task',
            taskId: 'unavailable-task',
            idempotencyKey: 'unavailable-task-question'
          })
          yield* host.store.ledger.update({
            ...first.attempt,
            status: 'Interrupted',
            completedAt: DateTime.formatIso(yield* DateTime.now),
            reason: 'output_limit'
          })
          yield* host.admission.release(first.attempt.id)
          const retry = yield* host.accept({
            attemptId: first.attempt.id,
            idempotencyKey: 'unavailable-task-retry'
          })
          expect(retry.attempt.evidence).toBeNull()
          expect(host.prompts.at(-1)?.evidence).toBeUndefined()
          expect(host.prompts.at(-1)?.failureObservations).toEqual([
            {
              questionId: first.question.id,
              attemptId: first.attempt.id,
              reason: 'output_limit'
            }
          ])
        })
    )

    it.effect(
      'releases a reservation if atomic ledger acceptance fails without charging a second attempt',
      () =>
        Effect.gen(function* () {
          const host = yield* setup({ activeLimit: 1 })
          const broken: ConversationAdmissionLedger = {
            ...host.store.ledger,
            accept: () =>
              Effect.fail(new ConversationUnavailable({ reason: 'storage' }))
          }
          expect(
            (yield* host
              .accept({ question: 'Hello', idempotencyKey: 'failed' }, broken)
              .pipe(Effect.flip))._tag
          ).toBe('ConversationUnavailable')
          expect(host.calls).toEqual(['reserve', 'release'])
          expect(yield* host.store.ledger.attempts()).toEqual([])
          yield* host.accept({ question: 'Hello', idempotencyKey: 'retry-delivery' })
          expect(host.calls).toEqual(['reserve', 'release', 'reserve', 'commit'])
        })
    )

    it.effect(
      'marks a saved attempt Interrupted and releases its slot if reservation commit fails',
      () =>
        Effect.gen(function* () {
          const host = yield* setup({ failCommit: true, activeLimit: 1 })
          const operation = { question: 'Hello', idempotencyKey: 'commit-failed' }
          expect((yield* host.accept(operation).pipe(Effect.flip))._tag).toBe(
            'CapabilityUnavailable'
          )
          expect(host.calls).toEqual(['reserve', 'commit', 'release'])
          const saved = (yield* host.store.ledger.attempts())[0]
          expect(saved).toMatchObject({ status: 'Interrupted', reason: 'storage' })
          const joined = yield* host.accept(operation)
          expect(joined.attempt.id).toBe(saved?.id)
          expect(joined.joined).toBe(true)
          expect(host.calls).toEqual(['reserve', 'commit', 'release'])
        })
    )

    it.effect(
      'captures current task evidence, raises the content policy, and carries its historical source forward',
      () =>
        Effect.gen(function* () {
          const host = yield* setup()
          const tasks = yield* WebhookInvestigationTasks
          const task = yield* tasks.create({
            deliveryId: WebhookDeliveryId.make('whd_seed_dead_lettered'),
            question: 'Explain failure'
          })
          const accepted = yield* host.accept({
            question: 'Explain this task',
            taskId: task.id,
            idempotencyKey: 'task'
          })
          expect(accepted.attempt.evidence).toMatchObject({
            taskId: task.id,
            sourceId: WebhookDeliveryId.make('whd_seed_dead_lettered')
          })
          const directory = yield* AssistantDirectory
          const policy = yield* directory.get(host.row.id)
          expect(policy?.requiredPermissions).toContain('webhook:list')
          expect(policy?.policyRevision).toBeGreaterThan(0)
          yield* host.store.ledger.update({
            ...accepted.attempt,
            status: 'Completed',
            reason: null,
            completedAt: DateTime.formatIso(yield* DateTime.now)
          })
          host.store.texts.set(accepted.attempt.id, 'Task explanation')
          yield* host.admission.release(accepted.attempt.id)
          yield* host.accept({ question: 'What changed?', idempotencyKey: 'follow-up' })
          expect(host.prompts[1]?.history[0]?.evidence).toEqual(
            accepted.attempt.evidence
          )
          expect(host.prompts[1]?.evidence).toBeUndefined()
        }).pipe(
          Effect.provideService(WorkspaceContext, {
            workspace: seedWorkspaceRecord,
            actor: {
              userId: demoUserIdentity.id,
              role: 'owner',
              systemRole: 'user',
              banned: false
            },
            actorType: 'user'
          })
        )
    )

    it.effect(
      'charges new attempts against the shared rolling limit after completed answers release slots',
      () =>
        Effect.gen(function* () {
          const host = yield* setup({ rateLimit: 1 })
          const first = yield* host.accept({
            question: 'Hello',
            idempotencyKey: 'first'
          })
          yield* host.store.ledger.update({
            ...first.attempt,
            status: 'Completed',
            reason: null,
            completedAt: DateTime.formatIso(yield* DateTime.now)
          })
          yield* host.admission.release(first.attempt.id)
          expect(
            yield* host
              .accept({ question: 'Next', idempotencyKey: 'next' })
              .pipe(Effect.flip)
          ).toMatchObject({
            _tag: 'AssistantAdmissionRefused',
            reason: 'generation_rate_limit'
          })
          expect(yield* host.store.ledger.questions()).toHaveLength(1)
        })
    )

    it.effect(
      'treats an empty ledger as absent and rejects duplicate atomic acceptance without rewriting terminal state',
      () =>
        Effect.gen(function* () {
          const host = yield* setup()
          expect(yield* host.store.ledger.latestAttempt()).toBeNull()
          expect(yield* host.store.ledger.active()).toBeNull()
          expect(yield* host.store.ledger.question('absent')).toBeNull()
          expect(yield* host.store.ledger.attempt('absent')).toBeNull()
          expect((yield* host.store.execution('absent').pipe(Effect.flip))._tag).toBe(
            'ConversationUnavailable'
          )
          const accepted = yield* host.accept({
            question: 'Hello',
            idempotencyKey: 'first'
          })
          const execution = yield* host.store.execution(accepted.attempt.id)
          const replay = yield* host.store.ledger.previous('first')
          if (replay === null) {
            return yield* Effect.die('Accepted key is absent.')
          }
          expect(
            (yield* host.store.ledger
              .accept({
                key: 'first',
                hash: replay.payloadHash,
                acceptance: accepted,
                execution
              })
              .pipe(Effect.flip))._tag
          ).toBe('ConversationUnavailable')
          expect(yield* host.store.ledger.questions()).toHaveLength(1)
          yield* host.store.ledger.update({
            ...accepted.attempt,
            status: 'Stopped',
            reason: 'stopped',
            completedAt: DateTime.formatIso(yield* DateTime.now)
          })
          expect(
            yield* host.store.ledger.update({
              ...accepted.attempt,
              status: 'Completed',
              reason: null,
              completedAt: DateTime.formatIso(yield* DateTime.now)
            })
          ).toBe(false)
          expect(
            yield* host.store.ledger.update({ ...accepted.attempt, id: 'absent' })
          ).toBe(false)
          expect((yield* host.store.ledger.attempt(accepted.attempt.id))?.status).toBe(
            'Stopped'
          )
        })
    )

    it.effect(
      'refuses Retry when its saved target or question is absent without reserving another slot',
      () =>
        Effect.gen(function* () {
          const fixture = yield* setup()
          expect(
            (yield* fixture
              .accept({ attemptId: 'absent', idempotencyKey: 'missing' })
              .pipe(Effect.flip))._tag
          ).toBe('ConversationConflict')
          expect(fixture.calls).toEqual([])
          const accepted = yield* fixture.accept({
            question: 'Saved question',
            idempotencyKey: 'original'
          })
          yield* fixture.store.ledger.update({
            ...accepted.attempt,
            status: 'Interrupted',
            reason: 'provider',
            completedAt: DateTime.formatIso(yield* DateTime.now)
          })
          yield* fixture.admission.release(accepted.attempt.id)
          const before = fixture.calls.length
          const missingQuestion = {
            ...fixture.store.ledger,
            question: () => Effect.succeed(null)
          } satisfies ConversationAdmissionLedger
          expect(
            (yield* fixture
              .accept(
                { attemptId: accepted.attempt.id, idempotencyKey: 'orphan' },
                missingQuestion
              )
              .pipe(Effect.flip))._tag
          ).toBe('ConversationNotFound')
          expect(fixture.calls).toHaveLength(before)
        })
    )
  }
)
