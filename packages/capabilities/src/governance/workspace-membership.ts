import { type UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Context, type Effect, Schema } from 'effect'
import { type MembershipChangeRejected } from '../errors.ts'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type ListPageInput, type Page } from '../internal/keyset-cursor.ts'
import { type WorkspaceContext } from '../workspace-context.ts'
import { Member, Workspace, type WorkspaceRole } from './workspace-identity.ts'

export const WorkspaceWithMembership = Schema.Struct({
  workspace: Workspace,
  member: Member
})
export type WorkspaceWithMembership = typeof WorkspaceWithMembership.Type

type WorkspaceMembershipInterface = {
  readonly listMembers: Effect.Effect<
    ReadonlyArray<Member>,
    CapabilityUnavailable,
    WorkspaceContext
  >

  /**
   * The paged read the REST and MCP list surfaces serve (ADR 0057). The
   * member wire shape carries no timestamp, so pages run forward on
   * `id ASC` (user id) — the stable order a caller can resume. `listMembers`
   * stays for the app's whole-roster reads.
   */
  readonly listMembersPage: (
    input?: ListPageInput
  ) => Effect.Effect<Page<Member>, CapabilityUnavailable, WorkspaceContext>

  /**
   * Every workspace the user is a member of, with their membership row.
   * Cross-workspace read keyed by user id (no `WorkspaceContext`) — this is
   * the "my workspaces" model, resolved before any single workspace is
   * selected. Possibly empty; never discloses workspaces the user is not in.
   */
  readonly listWorkspacesForUser: (
    userId: UserId
  ) => Effect.Effect<ReadonlyArray<WorkspaceWithMembership>, CapabilityUnavailable>
  /**
   * Member count per workspace, an entry (possibly 0) for every requested id,
   * counted the way `listMembers` lists (members whose user exists). Keyed by
   * ids the caller already proved, like `listWorkspacesForUser`; it discloses
   * counts only. Live answers with one grouped query per 100 ids.
   */
  readonly countMembers: (
    workspaceIds: ReadonlyArray<WorkspaceId>
  ) => Effect.Effect<ReadonlyMap<string, number>, CapabilityUnavailable>
  readonly removeMember: (
    input: MemberRef
  ) => Effect.Effect<
    void,
    CapabilityUnavailable | MembershipChangeRejected,
    WorkspaceContext
  >

  /**
   * The actor's own membership, ended by their own hand. Any member may ask —
   * the `WorkspaceContext` already proved the membership, and the plugin's
   * leave endpoint demands no permission statement — with the one refusal
   * both the rule below and the plugin share: a sole owner transfers
   * ownership first. The inverse of `removeMember`, which is someone else's
   * decision about the actor's workspace.
   */
  readonly leave: Effect.Effect<
    void,
    CapabilityUnavailable | MembershipChangeRejected,
    WorkspaceContext
  >

  readonly changeRole: (
    input: MemberRoleInput
  ) => Effect.Effect<
    Member,
    CapabilityUnavailable | MembershipChangeRejected,
    WorkspaceContext
  >
}

export type MemberRef = {
  readonly userId: UserId
}

export type MemberRoleInput = MemberRef & {
  readonly role: WorkspaceRole
}

/**
 * The closed reason vocabulary for refusals made before the plugin is
 * asked. The plugin's own refusals are 4xx replies whose message text is all
 * a caller could match on — these machine reasons are what the boundary maps
 * copy from. Widen the record, never inline a string (the same rule
 * `AUTHORIZATION_DENIED_REASONS` follows in `authz`).
 */
export const MEMBERSHIP_REFUSAL_REASONS = {
  /** The acted-on user holds no membership in this workspace. */
  notAMember: 'not_a_member',
  /** Last-owner protection: removing, demoting, or leaving would strand the workspace without an owner. */
  soleOwner: 'sole_owner',
  /** Granting or changing an owner's role is reserved to owners — the plugin's `creatorRole` rule. */
  ownerRequiresOwner: 'owner_requires_owner'
} as const
type MembershipRefusalReason =
  (typeof MEMBERSHIP_REFUSAL_REASONS)[keyof typeof MEMBERSHIP_REFUSAL_REASONS]

type MembershipChangeIntent = 'remove' | 'change_role' | 'leave'

/**
 * The ownership rules required by workspace membership, refused with a machine
 * reason. D1 triggers enforce the last-owner rule during plugin writes; plugin
 * preflight reads alone are not atomic. The rule is what the store enforces,
 * stated in the capability (the same shape as `planAccountDeletion`) so callers
 * never match on message text. It is not authorization: who may ask at all is
 * `requirePermission` at the route boundary; this is the workspace's own
 * invariant about who its owners may be.
 *
 * `null` means the change may proceed to the binding.
 */
export function refuseMembershipChange(
  intent: MembershipChangeIntent,
  input: {
    /** The acting member's role; `null` when the context carries no actor. */
    readonly actorRole: WorkspaceRole | null
    /** The acted-on member's role; `null` names a non-member. For a leave this is the actor's own. */
    readonly targetRole: WorkspaceRole | null
    /** How many owners the roster holds, target included. */
    readonly ownerCount: number
    /** The role a `change_role` would set; ignored by the other intents. */
    readonly nextRole?: WorkspaceRole
  }
): MembershipRefusalReason | null {
  const { actorRole, targetRole, ownerCount } = input
  if (intent === 'leave') {
    // The leave is the actor's own verb: no actor is no membership to leave,
    // and a sole owner transfers ownership first.
    if (actorRole === null) {
      return MEMBERSHIP_REFUSAL_REASONS.notAMember
    }
    if (actorRole === 'owner' && ownerCount <= 1) {
      return MEMBERSHIP_REFUSAL_REASONS.soleOwner
    }
    return null
  }
  if (targetRole === null) {
    return MEMBERSHIP_REFUSAL_REASONS.notAMember
  }
  if (intent === 'remove') {
    if (targetRole === 'owner' && ownerCount <= 1) {
      return MEMBERSHIP_REFUSAL_REASONS.soleOwner
    }
    if (targetRole === 'owner' && actorRole !== 'owner') {
      return MEMBERSHIP_REFUSAL_REASONS.ownerRequiresOwner
    }
    return null
  }
  // `change_role`: any change that touches the owner role — granting it, or
  // rewriting someone who holds it — is reserved to owners, and the last
  // owner cannot be demoted out from under the workspace.
  const touchesOwnerRole = targetRole === 'owner' || input.nextRole === 'owner'
  if (touchesOwnerRole && actorRole !== 'owner') {
    return MEMBERSHIP_REFUSAL_REASONS.ownerRequiresOwner
  }
  if (targetRole === 'owner' && ownerCount <= 1 && input.nextRole !== 'owner') {
    return MEMBERSHIP_REFUSAL_REASONS.soleOwner
  }
  return null
}

export class WorkspaceMembership extends Context.Service<
  WorkspaceMembership,
  WorkspaceMembershipInterface
>()('@b2b-saas-starter/capabilities/WorkspaceMembership') {}

/** Owners on a roster — the count the ownership rule reads. */

/**
 * The write half of membership, as this package needs it — a structural port,
 * not the plugin's wire shape. Better Auth's `organization` plugin sits behind
 * it, but `capabilities` never names the plugin: the same reason
 * `WebhookQueueBinding` describes a queue instead of importing
 * `@cloudflare/workers-types`, and the reason `auth` and `capabilities` stay
 * siblings (see `../../authz/AGENTS.md`).
 *
 * The app supplies the adapter, because every plugin endpoint behind it is
 * `requireHeaders: true` and only the app holds the request's session headers.
 *
 * There is no add-member port: joining a workspace goes through an invitation
 * the invitee accepts (`WorkspaceInvitations`), never a direct grant. A
 * headerless add would also sidestep the `ownerRequiresOwner` rule the other
 * three intents are checked against.
 *
 * Promise-returning on purpose: an Effect-shaped port would have to name the
 * plugin's error type, which is exactly the leak this avoids. Rejections are
 * classified by `makeBindingCaller`'s `callBinding`.
 *
 * Resolving to `void`, not to the plugin's response: the capability re-reads the
 * member from D1 after every call, because the plugin's own response shape is
 * not this package's contract. Handing the raw response back would leak it.
 */
export type WorkspaceMemberBinding = {
  readonly removeMember: (input: {
    readonly workspaceId: WorkspaceId
    readonly memberId: string
  }) => Promise<void>
  /** The plugin's leave endpoint: no member row id — it resolves the actor from the session. */
  readonly leave: (input: { readonly workspaceId: WorkspaceId }) => Promise<void>
  readonly changeRole: (input: {
    readonly workspaceId: WorkspaceId
    readonly memberId: string
    readonly role: WorkspaceRole
  }) => Promise<void>
}
