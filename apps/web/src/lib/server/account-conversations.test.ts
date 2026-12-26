import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { executeSql, insertUser } from '@/test/seeded-worker-env'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { Effect } from 'effect'
import { AssistantDirectory } from '@b2b-saas-starter/capabilities/assistant/directory'
import { runCapabilities } from '../capabilities'
import { fixtureAuthModule } from '@/test/fixture-session'
import {
  loadOwnedConversationsHandler,
  deleteOwnedConversationHandler
} from './account-conversations.effects'
import type * as AuthModule from './auth'
const actor = vi.hoisted(() => ({ userId: 'usr_departed' }))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', async (importOriginal) =>
  fixtureAuthModule(await importOriginal<typeof AuthModule>(), actor)
)

// A conversation can only be created while its workspace and creator exist.
// Neither account is a member of this workspace.
beforeAll(async () => {
  await executeSql(
    "INSERT INTO workspaces (id, slug, name) VALUES ('former-workspace', 'former-lab', 'Former Lab')"
  )
  await insertUser('usr_departed')
  await insertUser('usr_other')
})
beforeEach(() => {
  actor.userId = 'usr_departed'
})
describe('identity-owned retained conversation deletion', () => {
  it('lists only safe metadata and deletes without current workspace membership', async () => {
    await runCapabilities(
      Effect.flatMap(AssistantDirectory, (directory) =>
        directory.create({
          id: 'account-retained',
          workspaceId: WorkspaceId.make('former-workspace'),
          creatorUserId: UserId.make(actor.userId)
        })
      )
    )
    const result = await loadOwnedConversationsHandler()
    expect(result.ok).toBe(true)
    if (!result.ok) {
      return
    }
    const row = result.value.find((entry) => entry.id === 'account-retained')
    expect(row).toEqual({ id: 'account-retained', createdAt: expect.any(String) })
    expect(
      await deleteOwnedConversationHandler({ conversationId: 'account-retained' })
    ).toEqual({ ok: true, value: undefined })
    const stored = await runCapabilities(
      Effect.flatMap(AssistantDirectory, (directory) =>
        directory.get('account-retained')
      )
    )
    expect(stored?.deletedAt).toEqual(expect.any(String))
  })

  it('another account cannot enumerate or delete the retained conversation', async () => {
    await runCapabilities(
      Effect.flatMap(AssistantDirectory, (directory) =>
        directory.create({
          id: 'account-private',
          workspaceId: WorkspaceId.make('former-workspace'),
          creatorUserId: UserId.make('usr_other')
        })
      )
    )
    const result = await loadOwnedConversationsHandler()
    expect(result).toMatchObject({
      ok: true,
      value: expect.not.arrayContaining([
        expect.objectContaining({ id: 'account-private' })
      ])
    })
    expect(
      await deleteOwnedConversationHandler({ conversationId: 'account-private' })
    ).toEqual({ ok: true, value: undefined })
    const stored = await runCapabilities(
      Effect.flatMap(AssistantDirectory, (directory) =>
        directory.get('account-private')
      )
    )
    expect(stored?.deletedAt).toBeNull()
  })
})
