import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { TestClock } from 'effect/testing'
import { Clock, Effect, Result } from 'effect'
import { expect } from '@effect/vitest'
import { AssistantDirectory } from './directory.ts'
import { AssistantAdmission } from './admission.ts'

export function assistantDirectoryContractCases() {
  return [
    {
      name: 'retains run revocation across restoration without affecting other memberships or credentials',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        for (const identity of [
          {
            id: 'run-target',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('owner')
          },
          {
            id: 'run-other-workspace',
            workspaceId: WorkspaceId.make('concurrent'),
            creatorUserId: UserId.make('owner')
          },
          {
            id: 'run-other-member',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('other')
          }
        ]) {
          yield* directory.create(identity)
        }
        yield* directory.raisePolicy('run-target', ['webhook:list'])
        yield* directory.invalidateAccess({ conversationId: 'run-target' })
        expect((yield* directory.get('run-target'))?.runAccessRevision).toBe(0)
        for (const expectedRevision of [1, 2]) {
          yield* directory.invalidateAccess(
            {
              workspaceId: WorkspaceId.make('workspace'),
              creatorUserId: UserId.make('owner')
            },
            { interruptRuns: true }
          )
          expect((yield* directory.get('run-target'))?.runAccessRevision).toBe(
            expectedRevision
          )
        }
        expect((yield* directory.get('run-other-workspace'))?.runAccessRevision).toBe(0)
        expect((yield* directory.get('run-other-member'))?.runAccessRevision).toBe(0)
        yield* directory.invalidateAccess(
          { workspaceId: WorkspaceId.make('workspace') },
          { interruptRuns: true }
        )
        expect((yield* directory.get('run-other-member'))?.runAccessRevision).toBe(1)
        expect((yield* directory.get('run-other-workspace'))?.runAccessRevision).toBe(0)
        // Leave later shared cases with their original live roster of conversations.
        for (const id of ['run-target', 'run-other-workspace', 'run-other-member']) {
          yield* directory.fence({ conversationId: id })
          yield* directory.completeCleanup(id)
        }
      })
    },
    {
      name: 'pages creator-owned metadata and keeps deletion fences after cleanup',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        for (const id of ['directory-a', 'directory-b', 'directory-c']) {
          yield* directory.create({
            id,
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('owner')
          })
        }
        yield* directory.create({
          id: 'directory-other',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const page = yield* directory.list({
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('owner'),
          limit: 2
        })
        expect(page.items.map((row) => row.id)).toEqual(['directory-c', 'directory-b'])
        const next = yield* directory.list({
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('owner'),
          limit: 2,
          cursor: page.nextCursor ?? undefined
        })
        expect(next.items.map((row) => row.id)).toEqual(['directory-a'])
        expect(next.nextCursor).toBeNull()
        yield* directory.fence({ creatorUserId: UserId.make('owner') })
        expect(
          (yield* directory.list({
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('owner')
          })).items
        ).toHaveLength(0)
        expect(yield* directory.takePendingCleanup()).toHaveLength(3)
        yield* directory.completeCleanup('directory-a')
        expect((yield* directory.get('directory-a'))?.deletedAt).toEqual(
          expect.any(String)
        )
        expect(
          (yield* directory
            .create({
              id: 'directory-a',
              workspaceId: WorkspaceId.make('workspace'),
              creatorUserId: UserId.make('owner')
            })
            .pipe(Effect.result))._tag
        ).toBe('Failure')
        expect(
          (yield* directory.list({
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('other')
          })).items
        ).toHaveLength(1)
      })
    },
    {
      name: 'never rewrites a tombstone timestamp: fencing and cleanup apply once',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'tombstone-once',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        yield* directory.fence({ conversationId: 'tombstone-once' })
        const fenced = yield* directory.get('tombstone-once')
        yield* TestClock.adjust('1 minute')
        yield* directory.fence({ conversationId: 'tombstone-once' })
        expect(yield* directory.get('tombstone-once')).toEqual(fenced)
        yield* directory.completeCleanup('tombstone-once')
        const cleaned = yield* directory.get('tombstone-once')
        expect(cleaned).toMatchObject({ id: 'tombstone-once' })
        expect(cleaned?.cleanedAt).toEqual(expect.any(String))
        yield* TestClock.adjust('1 minute')
        yield* directory.completeCleanup('tombstone-once')
        expect(yield* directory.get('tombstone-once')).toEqual(cleaned)
        expect(
          (yield* directory.takePendingCleanup()).some(
            (row) => row.id === 'tombstone-once'
          )
        ).toBe(false)
      })
    },
    {
      name: 'unions concurrent evidence policies and refuses stale snapshot revisions',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'policy',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('owner')
        })
        yield* Effect.all(
          [
            directory.raisePolicy('policy', ['webhook:list']),
            directory.raisePolicy('policy', ['auditLog:read'])
          ],
          { concurrency: 'unbounded' }
        )
        const row = yield* directory.get('policy')
        expect(row?.requiredPermissions).toEqual(['auditLog:read', 'webhook:list'])
        expect(yield* directory.policyMatches('policy', 0)).toBe(false)
        const again = yield* directory.raisePolicy('policy', ['webhook:list'])
        expect(again.policyRevision).toBe(row?.policyRevision)
        yield* directory.fence({ conversationId: 'policy' })
        expect(yield* directory.policyMatches('policy', again.policyRevision)).toBe(
          false
        )
      })
    },
    {
      name: 'admits only three simultaneous Member answers and duplicates consume no slot',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        const now = yield* Clock.currentTimeMillis
        for (const id of ['quota-a', 'quota-b', 'quota-c', 'quota-d']) {
          yield* directory.create({
            id,
            workspaceId: WorkspaceId.make('concurrent'),
            creatorUserId: UserId.make('owner')
          })
        }
        const inputs = ['quota-a', 'quota-b', 'quota-c', 'quota-d'].map((id) => ({
          id: `reservation-${id}`,
          conversationId: id,
          workspaceId: WorkspaceId.make('concurrent'),
          userId: UserId.make('owner'),
          deadline: now + 600_000,
          activeLimit: 3,
          rateLimit: 20
        }))
        const outcomes = yield* Effect.forEach(
          inputs,
          (input) => admission.reserve(input).pipe(Effect.result),
          { concurrency: 'unbounded' }
        )
        expect(outcomes.filter(Result.isSuccess)).toHaveLength(3)
        expect(outcomes.filter(Result.isFailure)).toMatchObject([
          {
            failure: {
              _tag: 'AssistantAdmissionRefused',
              reason: 'concurrency_limit',
              retryAfterSeconds: 630
            }
          }
        ])
        const accepted = outcomes.find(Result.isSuccess)
        if (!accepted || !Result.isSuccess(accepted)) {
          expect.fail('No accepted reservation')
        }
        const input = inputs.find((candidate) => candidate.id === accepted.success.id)
        if (!input) {
          expect.fail('Missing fixture input')
        }
        expect((yield* admission.reserve(input)).id).toBe(accepted.success.id)
        yield* admission.commit(input.id)
        yield* admission.release(input.id)
        yield* admission.release(input.id)
        const refused = inputs.find((_, index) => {
          const outcome = outcomes[index]
          return outcome !== undefined && Result.isFailure(outcome)
        })
        if (!refused) {
          expect.fail('No refused reservation')
        }
        expect((yield* admission.reserve(refused)).id).toBe(refused.id)
        yield* directory.fence({ conversationId: refused.conversationId })
        expect((yield* admission.commit(refused.id).pipe(Effect.result))._tag).toBe(
          'Failure'
        )
      })
    },
    {
      name: 'expires ambiguous reservations without a browser returning',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        yield* directory.create({
          id: 'expiry',
          workspaceId: WorkspaceId.make('expiry'),
          creatorUserId: UserId.make('owner')
        })
        const now = yield* Clock.currentTimeMillis
        const input = {
          id: 'expiry-first',
          conversationId: 'expiry',
          workspaceId: WorkspaceId.make('expiry'),
          userId: UserId.make('owner'),
          deadline: now + 1000,
          activeLimit: 1,
          rateLimit: 20
        }
        yield* admission.reserve(input)
        yield* TestClock.adjust('2 seconds')
        expect(
          yield* admission
            .reserve({ ...input, id: 'expiry-next', deadline: now + 60_000 })
            .pipe(Effect.result)
        ).toMatchObject({
          _tag: 'Failure',
          failure: {
            _tag: 'AssistantAdmissionRefused',
            reason: 'concurrency_limit',
            retryAfterSeconds: 29
          }
        })
        yield* TestClock.adjust('30 seconds')
        expect(yield* admission.reconcileExpired()).toBe(1)
        expect(yield* admission.reconcileExpired()).toBe(0)
        expect((yield* admission.commit(input.id).pipe(Effect.result))._tag).toBe(
          'Failure'
        )
        expect(
          (yield* admission.reserve({
            ...input,
            id: 'expiry-next',
            deadline: now + 60_000
          })).id
        ).toBe('expiry-next')
      })
    },
    {
      name: 'counts twenty accepted generations after release and restores the rolling allowance',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        yield* directory.create({
          id: 'rate',
          workspaceId: WorkspaceId.make('rate'),
          creatorUserId: UserId.make('owner')
        })
        const now = yield* Clock.currentTimeMillis
        const input = {
          conversationId: 'rate',
          workspaceId: WorkspaceId.make('rate'),
          userId: UserId.make('owner'),
          deadline: now + 600_000,
          activeLimit: 3,
          rateLimit: 20
        }
        yield* Effect.forEach(
          Array.from({ length: input.rateLimit }, (_, index) => `rate-${index}`),
          (id) =>
            Effect.gen(function* () {
              yield* admission.reserve({ ...input, id })
              yield* admission.commit(id)
              yield* admission.release(id)
            }),
          { concurrency: input.activeLimit, discard: true }
        )
        const refusal = yield* admission
          .reserve({ ...input, id: 'rate-last' })
          .pipe(Effect.result)
        expect(refusal).toMatchObject({
          _tag: 'Failure',
          failure: {
            _tag: 'AssistantAdmissionRefused',
            reason: 'generation_rate_limit'
          }
        })
        yield* TestClock.adjust('61 seconds')
        expect((yield* admission.reserve({ ...input, id: 'rate-last' })).id).toBe(
          'rate-last'
        )
      })
    },
    {
      name: 'refuses invalid reservation budgets before consuming the Member allowance',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        const now = yield* Clock.currentTimeMillis
        yield* directory.create({
          id: 'invalid-budgets',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const input = {
          id: 'validated-budget',
          conversationId: 'invalid-budgets',
          workspaceId: WorkspaceId.make('workspace'),
          userId: UserId.make('other'),
          deadline: now + 600_000,
          activeLimit: 1,
          rateLimit: 1
        }
        for (const invalid of [
          { deadline: now },
          { deadline: now - 1 },
          { activeLimit: 0 },
          { rateLimit: 0 }
        ]) {
          expect(
            yield* admission.reserve({ ...input, ...invalid }).pipe(Effect.result)
          ).toMatchObject({
            _tag: 'Failure',
            failure: { _tag: 'CapabilityUnavailable', reason: 'invalid_reservation' }
          })
        }
        expect((yield* admission.reserve(input)).id).toBe(input.id)
        yield* admission.release(input.id)
      })
    },
    {
      name: 'keeps reservation identity immutable and refuses missing, foreign, or deleted conversations',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        const now = yield* Clock.currentTimeMillis
        for (const identity of [
          {
            id: 'identity-original',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('owner')
          },
          {
            id: 'identity-other',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('other')
          },
          {
            id: 'identity-workspace',
            workspaceId: WorkspaceId.make('concurrent'),
            creatorUserId: UserId.make('owner')
          }
        ]) {
          yield* directory.create(identity)
        }
        const input = {
          id: 'immutable-reservation',
          conversationId: 'identity-original',
          workspaceId: WorkspaceId.make('workspace'),
          userId: UserId.make('owner'),
          deadline: now + 600_000,
          activeLimit: 10,
          rateLimit: 100
        }
        const original = yield* admission.reserve(input)
        for (const changed of [
          { conversationId: 'identity-other', userId: UserId.make('other') },
          {
            conversationId: 'identity-workspace',
            workspaceId: WorkspaceId.make('concurrent')
          }
        ]) {
          expect(
            yield* admission.reserve({ ...input, ...changed }).pipe(Effect.result)
          ).toMatchObject({
            _tag: 'Failure',
            failure: {
              _tag: 'CapabilityUnavailable',
              reason: 'reservation_identity_conflict'
            }
          })
        }
        expect(yield* admission.reserve(input)).toEqual(original)
        for (const foreign of [
          { conversationId: 'missing-conversation' },
          { userId: UserId.make('other') },
          { workspaceId: WorkspaceId.make('concurrent') }
        ]) {
          expect(
            yield* admission
              .reserve({ ...input, ...foreign, id: 'foreign-reservation' })
              .pipe(Effect.result)
          ).toMatchObject({
            _tag: 'Failure',
            failure: { _tag: 'CapabilityUnavailable', reason: 'conversation_not_found' }
          })
        }
        yield* directory.fence({ conversationId: input.conversationId })
        expect(
          yield* admission
            .reserve({ ...input, id: 'after-deletion' })
            .pipe(Effect.result)
        ).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'CapabilityUnavailable', reason: 'conversation_not_found' }
        })
        expect((yield* admission.commit(input.id).pipe(Effect.result))._tag).toBe(
          'Failure'
        )
      })
    },
    {
      name: 'refuses missing, released, and expired commits without reviving their reservation',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        const now = yield* Clock.currentTimeMillis
        yield* directory.create({
          id: 'commit-lifecycle',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const input = {
          conversationId: 'commit-lifecycle',
          workspaceId: WorkspaceId.make('workspace'),
          userId: UserId.make('other'),
          deadline: now + 1000,
          activeLimit: 10,
          rateLimit: 100
        }
        expect(
          yield* admission.commit('never-reserved').pipe(Effect.result)
        ).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'CapabilityUnavailable', reason: 'reservation_expired' }
        })
        yield* admission.release('never-reserved')
        yield* admission.reserve({ ...input, id: 'released-before-commit' })
        yield* admission.release('released-before-commit')
        expect(
          yield* admission.commit('released-before-commit').pipe(Effect.result)
        ).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'CapabilityUnavailable', reason: 'reservation_expired' }
        })
        yield* admission.reserve({ ...input, id: 'deadline-before-commit' })
        yield* TestClock.adjust('1 second')
        expect(
          yield* admission.commit('deadline-before-commit').pipe(Effect.result)
        ).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'CapabilityUnavailable', reason: 'reservation_expired' }
        })
        yield* admission.release('deadline-before-commit')
        expect(
          (yield* admission.reserve({
            ...input,
            id: 'replacement-after-refusal',
            deadline: now + 60_000
          })).committedAt
        ).toBe(null)
        yield* admission.commit('replacement-after-refusal')
        yield* admission.commit('replacement-after-refusal')
        yield* admission.release('replacement-after-refusal')
      })
    },
    {
      name: 'bounds expiry reconciliation and retains unexpired reservations across batches',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const admission = yield* AssistantAdmission
        // The cases share one D1, so earlier rows remain; drain their expired work first.
        yield* admission
          .reconcileExpired()
          .pipe(Effect.repeat({ while: (count) => count > 0 }))
        const now = yield* Clock.currentTimeMillis
        yield* directory.create({
          id: 'bounded-expiry',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const input = {
          conversationId: 'bounded-expiry',
          workspaceId: WorkspaceId.make('workspace'),
          userId: UserId.make('other'),
          deadline: now + 1000,
          activeLimit: 10,
          rateLimit: 100
        }
        for (const id of ['bounded-first', 'bounded-second', 'bounded-third']) {
          yield* admission.reserve({ ...input, id })
        }
        yield* admission.reserve({
          ...input,
          id: 'bounded-retained',
          deadline: now + 600_000
        })
        expect(yield* admission.reconcileExpired(2)).toBe(0)
        yield* TestClock.adjust('32 seconds')
        expect(yield* admission.reconcileExpired(2)).toBe(2)
        expect(yield* admission.reconcileExpired(2)).toBe(1)
        expect(yield* admission.reconcileExpired(2)).toBe(0)
        for (const id of ['bounded-first', 'bounded-second', 'bounded-third']) {
          expect((yield* admission.commit(id).pipe(Effect.result))._tag).toBe('Failure')
        }
        yield* admission.commit('bounded-retained')
        yield* admission.release('bounded-retained')
      })
    },
    {
      name: 'refuses stale policy targets and invalid cursors without mutating active conversations',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        expect(yield* directory.get('absent-policy-target')).toBe(null)
        expect(
          (yield* directory
            .raisePolicy('absent-policy-target', ['webhook:list'])
            .pipe(Effect.result))._tag
        ).toBe('Failure')
        const row = yield* directory.create({
          id: 'policy-cleanup-guard',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        expect(
          yield* directory.list({
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('other'),
            cursor: 'invalid-cursor'
          })
        ).toEqual({ items: [], nextCursor: null })
        yield* directory.completeCleanup(row.id)
        yield* directory.completeCleanup('absent-policy-target')
        expect(yield* directory.get(row.id)).toEqual(row)
        yield* directory.fence({ conversationId: 'absent-policy-target' })
        yield* directory.fence({ conversationId: row.id })
        expect(
          (yield* directory.raisePolicy(row.id, ['webhook:list']).pipe(Effect.result))
            ._tag
        ).toBe('Failure')
        expect((yield* directory.get(row.id))?.requiredPermissions).toEqual([])
      })
    },
    {
      name: 'invalidates only active conversations in the selected workspace',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        const target = yield* directory.create({
          id: 'scope-target',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const foreign = yield* directory.create({
          id: 'scope-foreign',
          workspaceId: WorkspaceId.make('concurrent'),
          creatorUserId: UserId.make('other')
        })
        yield* directory.create({
          id: 'scope-deleted',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        yield* directory.fence({ conversationId: 'scope-deleted' })
        const deleted = yield* directory.get('scope-deleted')
        yield* directory.invalidateAccess({
          workspaceId: WorkspaceId.make('workspace')
        })
        expect(yield* directory.policyMatches(target.id, target.policyRevision)).toBe(
          false
        )
        expect(yield* directory.get(foreign.id)).toEqual(foreign)
        expect(yield* directory.get('scope-deleted')).toEqual(deleted)
        yield* directory.fence({ workspaceId: WorkspaceId.make('workspace') })
        expect((yield* directory.get(target.id))?.deletedAt).toEqual(expect.any(String))
        expect(yield* directory.get(foreign.id)).toEqual(foreign)
      })
    }
  ]
}
