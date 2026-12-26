# Workspace invitations

Invite an address, cancel a pending invitation, accept one. Accepting creates the membership; [`workspace-membership`](workspace-membership.AGENTS.md) owns every other membership change. Writes go through the `WorkspaceInvitationBinding` port, reads through Drizzle.

- `workspace-invitations.ts` is the transition owner module (ADR 0077): it declares the status a new invitation is born with and `isPendingInvitation`, the check before every decision. Better Auth writes the status, so there is no transition map; its doc comment names the `workspace_invitation_terminal_*` triggers and the `workspace_invitations_retention_idx` CASE that mirror the sets in SQL.

## Contracts

- `accept` and `find` are keyed by invitation id, with no `WorkspaceContext`: the accepter is not a member yet, so `liveWorkspaceContext` would refuse them. The invitation is the authorization, so a `requirePermission` gate there makes accepting unreachable; the adapter rejects a mismatched address.
- `find` discloses the invited address to any id holder; the accept page's policy is `apps/web/src/lib/server/invitations.effects.ts`. `list` includes settled invitations, or the cancel button looks inert, and orders them newest first on `(createdAt, id)`.

## Pitfalls

- `requirePending` / `requireRecipient` / `requireUnexpired` run before the binding call, so refusals never depend on the wired binding. Recipient comparison lower-cases both sides, as the plugin does.
- `create` reads the new row back by `(workspaceId, email, status: 'pending')` instead of trusting the binding's return shape; the partial unique index on workspace and normalized email keeps it unambiguous, including expired pending invitations. A failed binding call checks for a concurrent winner. The adapter refuses the duplicate itself with `already_invited` rather than leaving it to the plugin's message text.
- Every write and every lookup passes the address through `normalizeInvitationEmail`, and the lookup compares `lower(trim(email))`. D1's default TEXT collation is BINARY, so a bare `eq` would let `Ada@x.test` and `ada@x.test` both hold a pending invitation while `requireRecipient` treats them as one recipient.
- `CONTRACT_EXPIRED_AT` is 1969-12-31 because `it.effect`'s `TestClock` starts at epoch 0, putting realistic past dates in its future. That fixture needs its own address: one address cannot hold two pending invitations.

## Boundaries

- No direct writes to `workspaceInvitations`, no `@b2b-saas-starter/auth` import to reach the plugin.
- The invitation id is a lookup key, not a bearer token; the address check protects the workspace.
