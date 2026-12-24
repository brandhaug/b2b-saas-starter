import {
  type ApiTokenScopeValue,
  type SystemRoleValue,
  type workspaceRoles,
  adminSystemRole,
  systemRoles
} from '@b2b-saas-starter/db/enums'
import { type Role, type Statements } from 'better-auth/plugins/access'
import { adminAc, memberAc, ownerAc } from 'better-auth/plugins/organization/access'
import {
  accessControl,
  starterResources,
  type StarterStatements
} from './statements.ts'

/**
 * The static roles of the starter, plus the synthetic roles that API token
 * scopes map onto. Sessions and bearer tokens therefore reach the same
 * `authorize()` implementation — there is no second permission path.
 *
 * Role and scope names come from `@b2b-saas-starter/db`'s enum module, so a
 * change to either stored enum turns into a type error here instead of a
 * silent gap.
 */

export type WorkspaceRole = (typeof workspaceRoles)[number]
/**
 * The stored system axis, from the same enum module as the workspace roles.
 * Named here because `needsStrongAuthentication` is the one place in this
 * package that reads a role NAME rather than a permission — see the exception
 * note in `packages/authz/AGENTS.md`.
 */
export type SystemRole = SystemRoleValue
export type ApiTokenScope = ApiTokenScopeValue

/**
 * The stored system role a plugin-supplied string names, or `undefined` for
 * anything else. Better Auth exposes `user.role` as a bare string at every
 * server boundary; this is where that boundary value becomes the union
 * `needsStrongAuthentication` takes, instead of each caller widening the
 * predicate.
 */
export function toSystemRole(value: string | null | undefined): SystemRole | undefined {
  return systemRoles.find((role) => role === value)
}

/** Privileged human actions require current session-bound strong authentication. */
export function needsStrongAuthentication(input: {
  readonly systemRole?: SystemRole | null | undefined
  readonly workspaceRole?: WorkspaceRole | null | undefined
}): boolean {
  return (
    input.systemRole === adminSystemRole ||
    input.workspaceRole === 'owner' ||
    input.workspaceRole === 'admin'
  )
}

/**
 * Every role authorizes against the same statement set, whatever subset of it
 * the role itself grants. Pinning the second type parameter is what lets the
 * roles share one `Record` and one request type.
 */
export type StarterRole = Role<Statements, StarterStatements>

/** Full control, including `organization:delete`. */
export const ownerRole = accessControl.newRole({
  ...ownerAc.statements,
  ...starterResources
})

/**
 * Everything the owner has except deleting the workspace — `adminAc` already
 * omits it.
 */
export const adminRole = accessControl.newRole({
  ...adminAc.statements,
  ...starterResources,
  // #region feature:workspace-exports
  // Owner-only: the archive carries every member's email and the complete audit
  // trail, the same material `organization:delete` guards.
  workspaceExport: []
  // #endregion feature:workspace-exports
})

/**
 * Read access to the workspace's own content only. The empty lists are
 * deliberate and load-bearing: a member cannot read the audit log or list API
 * tokens, because both leak the workspace's security posture.
 */
export const memberRole = accessControl.newRole({
  ...memberAc.statements,
  apiToken: [],
  webhook: [],
  auditLog: [],
  notification: ['read'],
  assistant: ['read'],
  mcp: ['read'],
  // Members see the onboarding checklist read-only; dismissing it is a
  // workspace-level decision for owners and admins.
  onboarding: [],
  // #region feature:workspace-exports
  // A full export carries every member's email and the audit trail —
  // owner-only by policy.
  workspaceExport: [],
  // #endregion feature:workspace-exports
  // SSO connections decide how every human in the workspace authenticates —
  // the same security-posture class as the audit log and the token list.
  sso: []
})

export const workspaceRoleAccess = {
  owner: ownerRole,
  admin: adminRole,
  member: memberRole
} satisfies Record<WorkspaceRole, StarterRole>

/**
 * Every `list` and `read` action. Wider than the `member` role — an API token
 * is minted by an owner or admin, so it may read the audit log the member who
 * holds a session cannot.
 */
const readScopeStatements = {
  ac: ['read'],
  apiToken: ['list'],
  webhook: ['list'],
  auditLog: ['read'],
  notification: ['read'],
  assistant: ['read'],
  mcp: ['read'],
  // The sanitized connection list only (the capability strips secrets) — the
  // mutations stay out of every scope below `admin`: a machine credential
  // changing how humans authenticate is an escalation, like
  // `apiToken:create`. `admin` scope is the owner role itself (see
  // `apiTokenScopeAccess`), so it reaches them, deliberately.
  sso: ['list']
} as const

export const readScopeRole = accessControl.newRole(readScopeStatements)

/**
 * The read set plus the mutations a machine client is trusted with: the whole
 * webhook operator surface (create, update, delete, rotate secret, replay,
 * test send) rides with `create` — none of it can escalate the token's own
 * authority, unlike `apiToken:create`, which stays owner-only. Disabling is
 * `webhook:update { enabled: false }`, so there is no separate `disable`
 * permission to keep in step.
 *
 * `apiToken: ['create']` is deliberately absent. Minting is the one mutation
 * that would let a token escalate itself — a `write` token allowed to create
 * tokens could issue an `admin` one — so it stays with the owner set, where
 * `admin` scope already reaches it.
 */
export const writeScopeRole = accessControl.newRole({
  ...readScopeStatements,
  invitation: ['create'],
  // Extends the read set — restating it would silently drop any read action
  // later added to the `webhook` statements.
  webhook: [
    ...readScopeStatements.webhook,
    'create',
    'update',
    'delete',
    'rotateSecret',
    'replay',
    'test'
  ]
})

export const apiTokenScopeAccess = {
  read: readScopeRole,
  write: writeScopeRole,
  // The owner set itself, shared by reference rather than restated: a token
  // scoped `admin` can do anything a workspace owner can.
  admin: ownerRole
} satisfies Record<ApiTokenScope, StarterRole>
