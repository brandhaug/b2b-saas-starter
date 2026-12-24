import { expect, layer } from '@effect/vitest'
import { Effect } from 'effect'
import { AssistantDirectory } from '../assistant/directory.ts'
import { demoUserIdentity, seedWorkspaceRecord } from '../seed-identity.ts'
import { signInConversationOwner } from '../testing/conversation-fixture.ts'
import { LIVE_SUITE_TIMEOUT } from '../testing/live-harness.ts'
import { seedWorkspaceCapabilities } from '../testing/seed-workspace.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import { type AssistantConversationTransport } from './assistant-conversation-transport.ts'
import {
  AssistantConversations,
  AssistantConversationsLayer
} from './assistant-conversations.ts'

/**
 * The conversation capability in front of the host: directory rows, authority
 * and the refusals it owes a caller when the host is missing or misbehaves. The
 * host itself runs in `apps/web/src/lib/assistant/conversation-host.live.test.ts`.
 */

/** Answers `read` from the address alone, which is all a list needs. */
const summaries: AssistantConversationTransport = {
  request: ({ address }) =>
    Promise.resolve(
      Response.json({
        id: address.id,
        workspaceId: address.workspaceId,
        createdAt: '2026-09-15T12:00:00.000Z',
        title: null,
        activeAttempt: null,
        policyRevision: 0
      })
    )
}

const setup = Effect.fn('AssistantConversationsTest.setup')(function* () {
  const credential = yield* signInConversationOwner(seedWorkspaceRecord.id)
  const context = {
    workspace: seedWorkspaceRecord,
    actor: {
      userId: credential.userId,
      role: 'owner',
      systemRole: 'user',
      banned: false
    },
    actorType: 'user'
  } satisfies WorkspaceContext['Service']
  return { credential, context }
})

layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'assistant conversations over D1',
  (it) => {
    it.effect('pages a Member’s conversations and hides the ones they lost', () =>
      Effect.gen(function* () {
        const { credential, context } = yield* setup()
        yield* Effect.gen(function* () {
          const conversations = yield* AssistantConversations
          const directory = yield* AssistantDirectory
          const created = yield* Effect.forEach([1, 2, 3], () =>
            conversations.create({ credential })
          )
          const ids = created.map((conversation) => conversation.id)
          const listed: Array<string> = []
          let cursor: string | undefined
          do {
            const page = yield* conversations.list({ credential, limit: 1, cursor })
            expect(page.items).toHaveLength(1)
            listed.push(...page.items.map((item) => item.id))
            cursor = page.nextCursor ?? undefined
          } while (cursor !== undefined)
          expect(listed.toSorted()).toEqual(ids.toSorted())

          const [visible, hidden, removed] = ids
          if (visible === undefined || hidden === undefined || removed === undefined) {
            return yield* Effect.die('Created conversations are absent.')
          }
          yield* directory.raisePolicy(hidden, ['unknown:permission'])
          yield* conversations.remove({ credential, conversationId: removed })
          for (const conversationId of [hidden, removed]) {
            expect(
              (yield* conversations
                .history({ credential, conversationId })
                .pipe(Effect.flip))._tag
            ).toBe('ConversationNotFound')
          }
          expect(
            (yield* conversations.list({ credential })).items.map((item) => item.id)
          ).toEqual([visible])
        }).pipe(
          Effect.provideService(WorkspaceContext, context),
          Effect.provide(AssistantConversationsLayer(summaries))
        )
      })
    )

    it.effect('refuses another Member and an expired credential before the host', () =>
      Effect.gen(function* () {
        const { credential, context } = yield* setup()
        yield* Effect.gen(function* () {
          const conversations = yield* AssistantConversations
          const { id } = yield* conversations.create({ credential })
          expect(
            (yield* conversations
              .read({
                conversationId: id,
                credential: { ...credential, userId: demoUserIdentity.id }
              })
              .pipe(Effect.flip))._tag
          ).toBe('ConversationNotFound')
          expect(
            yield* conversations
              .read({ conversationId: id, credential: { ...credential, expiresAt: 0 } })
              .pipe(Effect.flip)
          ).toMatchObject({
            _tag: 'AssistantAuthorityDenied',
            reason: 'credential_expired'
          })
        }).pipe(
          Effect.provideService(WorkspaceContext, context),
          Effect.provide(
            AssistantConversationsLayer({
              request: () => Promise.reject(new Error('The host was reached.'))
            })
          )
        )
      })
    )

    it.effect(
      'fails closed without a host and redacts what a broken host returns',
      () =>
        Effect.gen(function* () {
          const { credential } = yield* setup()
          const directory = yield* AssistantDirectory
          const row = yield* directory.create({
            id: 'transport-failure',
            workspaceId: seedWorkspaceRecord.id,
            creatorUserId: credential.userId
          })
          function readOver(transport?: AssistantConversationTransport) {
            return Effect.gen(function* () {
              const conversations = yield* AssistantConversations
              return yield* conversations
                .read({ credential, conversationId: row.id })
                .pipe(Effect.flip)
            }).pipe(Effect.provide(AssistantConversationsLayer(transport)))
          }

          expect(yield* readOver()).toMatchObject({
            _tag: 'ConversationUnavailable',
            reason: 'configuration'
          })
          const broken = [
            () => Promise.reject(new Error('private storage detail')),
            () =>
              Promise.resolve(new Response('private storage detail', { status: 503 })),
            () =>
              Promise.resolve(
                Response.json({ secret: 'private storage detail' }, { status: 503 })
              ),
            () => Promise.resolve(new Response('private storage detail')),
            () => Promise.resolve(Response.json({ id: 'private storage detail' }))
          ]
          for (const request of broken) {
            const failure = yield* readOver({ request })
            expect(failure).toMatchObject({
              _tag: 'ConversationUnavailable',
              reason: 'storage'
            })
            expect(String(failure)).not.toContain('private storage detail')
          }
          expect(
            yield* readOver({
              request: () =>
                Promise.resolve(
                  Response.json(
                    {
                      _tag: 'ConversationInputRejected',
                      reason: 'current_context_budget'
                    },
                    { status: 400 }
                  )
                )
            })
          ).toMatchObject({
            _tag: 'ConversationInputRejected',
            reason: 'current_context_budget'
          })
        })
    )
  }
)
