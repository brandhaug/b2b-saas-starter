import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { ConversationUnavailable } from '../developer-platform/assistant-conversation.ts'
import { TestClock } from 'effect/testing'
import { Effect } from 'effect'
import { expect } from '@effect/vitest'
import { AssistantDirectory } from './directory.ts'
import {
  AssistantConversationLifecycle,
  AssistantConversationLifecycleLayer,
  type AssistantLifecycleBinding
} from './lifecycle.ts'

export function assistantLifecycleContractCases() {
  return [
    {
      name: 'refuses private export when conversation storage is unconfigured',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'unconfigured-export',
          workspaceId: WorkspaceId.make('concurrent'),
          creatorUserId: UserId.make('other')
        })
        yield* Effect.gen(function* () {
          const lifecycle = yield* AssistantConversationLifecycle
          expect(
            yield* lifecycle
              .collectForExport(UserId.make('other'), 'session')
              .pipe(Effect.result)
          ).toMatchObject({
            _tag: 'Failure',
            failure: {
              _tag: 'CapabilityUnavailable',
              reason: 'conversation_host_unconfigured'
            }
          })
        }).pipe(Effect.provide(AssistantConversationLifecycleLayer()))
      })
    },
    {
      name: 'exports saved attempts only for the creator and refuses cached history after a policy change',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'export-visible',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('export-owner')
        })
        yield* directory.create({
          id: 'export-other',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('other')
        })
        const host: AssistantLifecycleBinding = {
          exportConversation: (authority) => {
            expect(authority).toMatchObject({
              userId: 'export-owner',
              creatorUserId: 'export-owner',
              conversationId: 'export-visible',
              workspaceId: 'workspace'
            })
            return Effect.succeed({
              json: '{"questions":[{"id":"question","attempts":[{"id":"interrupted","status":"Interrupted","text":"partial"},{"id":"completed","status":"Completed","text":"answer"}],"taskId":"task-reference"}]}'
            })
          },
          revalidateConversation: () => Effect.succeed(true),
          destroyConversation: () => Effect.void
        }
        yield* Effect.gen(function* () {
          const lifecycle = yield* AssistantConversationLifecycle
          const result = yield* lifecycle.collectForExport(
            UserId.make('export-owner'),
            'session'
          )
          expect(result.conversations.map((row) => row.id)).toEqual(['export-visible'])
          expect(result.conversations[0]?.history).toEqual({
            questions: [
              {
                id: 'question',
                attempts: [
                  { id: 'interrupted', status: 'Interrupted', text: 'partial' },
                  { id: 'completed', status: 'Completed', text: 'answer' }
                ],
                taskId: 'task-reference'
              }
            ]
          })
          yield* directory.raisePolicy('export-visible', ['webhook:list'])
          expect(
            yield* lifecycle
              .validateExport(UserId.make('export-owner'), 'session', result.manifest)
              .pipe(Effect.result)
          ).toMatchObject({
            _tag: 'Failure',
            failure: {
              _tag: 'CapabilityUnavailable',
              reason: 'conversation_manifest_stale'
            }
          })
        }).pipe(Effect.provide(AssistantConversationLifecycleLayer(host)))
      })
    },
    {
      name: 'revalidates every cached archive and keeps it stale after access restoration',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'export-restoration',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('restore-owner')
        })
        let authorized = true
        const host: AssistantLifecycleBinding = {
          exportConversation: () => Effect.succeed({ json: '[]' }),
          revalidateConversation: () => Effect.sync(() => authorized),
          destroyConversation: () => Effect.void
        }
        yield* Effect.gen(function* () {
          const lifecycle = yield* AssistantConversationLifecycle
          const result = yield* lifecycle.collectForExport(
            UserId.make('restore-owner'),
            'session'
          )
          authorized = false
          expect(
            (yield* lifecycle
              .validateExport(UserId.make('restore-owner'), 'session', result.manifest)
              .pipe(Effect.result))._tag
          ).toBe('Failure')
          yield* directory.invalidateAccess({
            creatorUserId: UserId.make('restore-owner')
          })
          authorized = true
          expect(
            (yield* lifecycle
              .validateExport(UserId.make('restore-owner'), 'session', result.manifest)
              .pipe(Effect.result))._tag
          ).toBe('Failure')
          const fresh = yield* lifecycle.collectForExport(
            UserId.make('restore-owner'),
            'session'
          )
          yield* lifecycle.validateExport(
            UserId.make('restore-owner'),
            'session',
            fresh.manifest
          )
        }).pipe(Effect.provide(AssistantConversationLifecycleLayer(host)))
      })
    },
    {
      name: 'fences identity-owned deletion after membership loss and retries failed object cleanup',
      assert: Effect.gen(function* () {
        const directory = yield* AssistantDirectory
        yield* directory.create({
          id: 'cleanup',
          workspaceId: WorkspaceId.make('workspace'),
          creatorUserId: UserId.make('cleanup-owner')
        })
        let shouldFail = true
        const deleted: Array<string> = []
        const host: AssistantLifecycleBinding = {
          exportConversation: () => Effect.succeed({ json: '[]' }),
          revalidateConversation: () => Effect.succeed(false),
          destroyConversation: ({ conversationId }) => {
            if (shouldFail && conversationId === 'cleanup') {
              return Effect.fail(new ConversationUnavailable({ reason: 'storage' }))
            }
            return Effect.sync(() => {
              deleted.push(conversationId)
            })
          }
        }
        yield* Effect.gen(function* () {
          const lifecycle = yield* AssistantConversationLifecycle
          yield* lifecycle.cleanup()
          yield* lifecycle.deleteOwned(UserId.make('other'), 'cleanup')
          expect((yield* directory.get('cleanup'))?.deletedAt).toBe(null)
          yield* lifecycle.deleteOwned(UserId.make('cleanup-owner'), 'cleanup')
          expect((yield* directory.get('cleanup'))?.deletedAt).toEqual(
            expect.any(String)
          )
          yield* TestClock.adjust('1 second')
          // A whole failed page must leave room for the next tombstone on a later pass.
          yield* directory.create({
            id: 'cleanup-later',
            workspaceId: WorkspaceId.make('workspace'),
            creatorUserId: UserId.make('cleanup-owner')
          })
          yield* lifecycle.deleteOwned(UserId.make('cleanup-owner'), 'cleanup-later')
          yield* TestClock.adjust('1 second')
          expect(yield* lifecycle.cleanup(1).pipe(Effect.result)).toMatchObject({
            _tag: 'Failure',
            failure: {
              _tag: 'CapabilityUnavailable',
              reason: 'conversation_cleanup_incomplete'
            }
          })
          expect((yield* directory.get('cleanup'))?.cleanedAt).toBeNull()
          expect(yield* lifecycle.cleanup(1)).toBe(1)
          expect(deleted).toContain('cleanup-later')
          expect((yield* directory.get('cleanup'))?.cleanedAt).toBeNull()
          shouldFail = false
          yield* lifecycle.cleanup()
          yield* lifecycle.cleanup()
          expect(deleted.filter((id) => id === 'cleanup')).toHaveLength(1)
          expect((yield* directory.get('cleanup'))?.cleanedAt).toEqual(
            expect.any(String)
          )
        }).pipe(Effect.provide(AssistantConversationLifecycleLayer(host)))
      })
    }
  ]
}
