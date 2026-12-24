import { type AssistantCredentialReference } from '@b2b-saas-starter/authz/assistant-access-token'
import { UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { assistantSessionAuthority } from '@b2b-saas-starter/db/schema/assistant'
import { session, twoFactor, user } from '@b2b-saas-starter/db/schema/auth'
import { workspaceMembers } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { DateTime, Effect } from 'effect'

export const modelLimits = {
  maxInputTokens: 64_000,
  maxOutputTokens: 16_000,
  providerContextTokens: 128_000,
  providerOutputTokens: 16_000
}

let owners = 0

/**
 * Adds an Owner of `workspaceId` who is signed in with a current second factor,
 * and returns their session credential. Assistant quota is shared per Member,
 * so a case that sends questions asks for an Owner of its own.
 */
export const signInConversationOwner = Effect.fn('test.signInConversationOwner')(
  function* (workspaceId: WorkspaceId) {
    const db = yield* Database
    const now = DateTime.toDate(yield* DateTime.now)
    owners += 1
    const userId = UserId.make(`usr_conversation_${owners}`)
    const sessionId = `ses_conversation_${owners}`
    const factorId = `totp_conversation_${owners}`
    const proof = {
      userId,
      expiresAt: DateTime.toDate(DateTime.makeUnsafe('2100-01-01T00:00:00.000Z')),
      strongAuthAt: now,
      strongAuthMethod: 'totp',
      strongAuthCredentialId: factorId
    }
    yield* db
      .insert(user)
      .values({ id: userId, name: userId, email: `${userId}@conversation.test` })
    yield* db
      .insert(workspaceMembers)
      .values({ id: `mem_${userId}`, workspaceId, userId, role: 'owner' })
    yield* db.insert(twoFactor).values({
      id: factorId,
      userId,
      secret: 'fixture-factor',
      backupCodes: '[]',
      verified: true
    })
    yield* db
      .insert(session)
      .values({ ...proof, id: sessionId, token: `token_${sessionId}` })
    yield* db
      .insert(assistantSessionAuthority)
      .values({ ...proof, sessionId })
      .onConflictDoNothing()
    return {
      kind: 'session',
      userId,
      sessionId,
      expiresAt: Number.MAX_SAFE_INTEGER
    } satisfies AssistantCredentialReference
  }
)
