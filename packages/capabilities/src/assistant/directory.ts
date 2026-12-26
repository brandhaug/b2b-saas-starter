import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Context, type Effect, Schema } from 'effect'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type ConversationUnavailable } from '../developer-platform/assistant-conversation.ts'
import { type ListPageInput, type Page } from '../internal/keyset-cursor.ts'

export const ConversationDirectoryEntry = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  creatorUserId: UserId,
  requiredPermissions: Schema.Array(Schema.String),
  policyRevision: Schema.Finite,
  runAccessRevision: Schema.Finite,
  createdAt: Schema.String,
  deletedAt: Schema.NullOr(Schema.String),
  cleanedAt: Schema.NullOr(Schema.String)
})
export type ConversationDirectoryEntry = typeof ConversationDirectoryEntry.Type
export type ConversationOwner = {
  readonly workspaceId: WorkspaceId
  readonly creatorUserId: UserId
}
export type ConversationDeletionScope =
  | { readonly conversationId: string }
  | { readonly workspaceId: WorkspaceId; readonly creatorUserId?: UserId }
  | { readonly creatorUserId: UserId }

export type AssistantDirectoryInterface = {
  readonly create: (
    input: ConversationOwner & { readonly id: string }
  ) => Effect.Effect<ConversationDirectoryEntry, CapabilityUnavailable>
  /** Internal metadata includes fences. Callers must refuse deleted rows before any object invocation. */
  readonly get: (
    id: string
  ) => Effect.Effect<ConversationDirectoryEntry | null, CapabilityUnavailable>
  readonly list: (
    input: ConversationOwner & ListPageInput
  ) => Effect.Effect<Page<ConversationDirectoryEntry>, CapabilityUnavailable>
  readonly listForCreator: (
    userId: UserId
  ) => Effect.Effect<ReadonlyArray<ConversationDirectoryEntry>, CapabilityUnavailable>
  readonly raisePolicy: (
    id: string,
    permissions: ReadonlyArray<string>
  ) => Effect.Effect<ConversationDirectoryEntry, CapabilityUnavailable>
  readonly policyMatches: (
    id: string,
    revision: number
  ) => Effect.Effect<boolean, CapabilityUnavailable>
  readonly invalidateAccess: (
    scope: ConversationDeletionScope,
    options?: { readonly interruptRuns?: boolean }
  ) => Effect.Effect<void, CapabilityUnavailable>
  readonly fence: (
    scope: ConversationDeletionScope
  ) => Effect.Effect<void, CapabilityUnavailable>
  /** Rotate a bounded batch to the back of the cleanup queue before calling its hosts. */
  readonly takePendingCleanup: (
    limit?: number
  ) => Effect.Effect<ReadonlyArray<ConversationDirectoryEntry>, CapabilityUnavailable>
  readonly completeCleanup: (id: string) => Effect.Effect<void, CapabilityUnavailable>
}
export class AssistantDirectory extends Context.Service<
  AssistantDirectory,
  AssistantDirectoryInterface
>()('@b2b-saas-starter/capabilities/AssistantDirectory') {}

/** Notifies each conversation host in the caller's fiber; hosts recheck authority themselves. */
export type ConversationInvalidationBinding = (
  addresses: ReadonlyArray<
    Pick<ConversationDirectoryEntry, 'id' | 'workspaceId' | 'creatorUserId'>
  >
) => Effect.Effect<void, ConversationUnavailable>

/**
 * The owner of the `assistant_conversations` tombstone machine (ADR 0077).
 * A conversation is live until the deletion fence writes `deletedAt`; object
 * cleanup then writes `cleanedAt`. Tombstones retain immutable addresses
 * forever — these rows are never cascaded and their IDs never reused — so
 * `cleanedAt` is terminal.
 *
 * Transition evidence is the audit trail: both writes are recorded as
 * `assistant_conversation.deleted`, cleanup with `action: 'storage_removed'`.
 *
 * SQL mirrors that must stay in step, named rather than edited:
 * - `assistant_conversations_cleanup_idx` on (`deleted_at`, `cleaned_at`)
 *   backs the `takePendingCleanup` deleted-not-yet-cleaned scan (migration
 *   `20260915114634_friendly_madame_hydra`).
 * - the directory writes in `directory.live.ts` guard the fence with
 *   `deleted_at is null` and cleanup with `deleted_at is not null and
 *   cleaned_at is null`; the admission reserve INSERT in `admission.live.ts`
 *   requires `deleted_at is null`.
 *
 * The row has no status column to declare transitions over, so those guards and
 * the two predicates below are the whole machine. `directory.contract.ts` lists
 * the behavior the D1 writes must satisfy.
 */

/** Whether the conversation is visible: no deletion fence has been written. */
export function isLiveConversation(
  entry: Pick<ConversationDirectoryEntry, 'deletedAt'>
): boolean {
  return entry.deletedAt === null
}

/** Whether the deletion fence has been written; cleaned tombstones stay deleted. */
export function isDeletedConversation(
  entry: Pick<ConversationDirectoryEntry, 'deletedAt'>
): boolean {
  return entry.deletedAt !== null
}
