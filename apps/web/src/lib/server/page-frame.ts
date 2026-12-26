import { type PermissionRequest } from '@b2b-saas-starter/authz/client'
import { type AuthorizationDenied } from '@b2b-saas-starter/authz/errors'
import { type WorkspaceSuspended } from '@b2b-saas-starter/capabilities/errors'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import { type CapabilityServices } from '@b2b-saas-starter/capabilities/layers'
import { NotificationFeed } from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import {
  WorkspaceContext,
  type WorkspaceContextInterface
} from '@b2b-saas-starter/capabilities/workspace-context'
import { Effect, type Scope } from 'effect'

import { type UnauthorizedError } from './auth'
import { requireWorkspacePermission } from './authorize'
import { type WorkspacePagePayload } from '@/lib/workspace-frame'
import {
  type StrongAuthentication,
  type StrongAuthenticationRequired
} from '@b2b-saas-starter/capabilities/governance/strong-authentication'

/** Shared loader contract for the payload and gates of a workspace page. */
export type WorkspacePageFrame<Payload> = Effect.Effect<
  Payload,
  | AuthorizationDenied
  | CapabilityUnavailable
  | WorkspaceSuspended
  | StrongAuthenticationRequired
  // The permission gate reads the session, and an expired one is a typed
  // failure rather than a defect (`server/auth.ts`).
  | UnauthorizedError,
  CapabilityServices | WorkspaceContext | WorkspaceSuspensionService | Scope.Scope
>

/** The unread-notification count the workspace shell badges. */
const unreadCount: Effect.Effect<
  number,
  CapabilityUnavailable,
  NotificationFeed | WorkspaceContext
> = Effect.flatMap(NotificationFeed, (feed) => feed.unreadCount)

/**
 * The opening and closing every workspace page shares, in one place.
 *
 * `gate` is the page's **own** read permission and a hard gate: an actor
 * without it has no page to render, so that is a 403 rather than an empty
 * shell. Segments below it that carry a second permission stay soft — wrap
 * those in `whenPermitted` (`./authorize.ts`), which yields `null` so the
 * read never runs and the number never reaches the SSR payload.
 *
 * The frame closes by attaching the `WorkspaceFrame` (`../workspace-frame.ts`):
 * `viewer` — the actor's workspace role, the value `viewerCan` re-decides on
 * the client — and `unreadCount`, the shell's notification badge, read
 * concurrently with the segment. The frame owns both so no page can forget
 * them: a page that omitted the count once lost its badge silently. `viewer`
 * is declared here rather than in `@b2b-saas-starter/capabilities` because
 * which segments exist is an authorization decision, and a capability does
 * not make those (see that package's intent node).
 *
 * `segment` receives the resolved context, so a page that renders the
 * workspace's own name (settings, billing) can read it without a second
 * `yield* WorkspaceContext`.
 */
export function workspacePage<Segment, E, R>(
  gate: PermissionRequest,
  segment: (ctx: WorkspaceContextInterface) => Effect.Effect<Segment, E, R>
): Effect.Effect<
  WorkspacePagePayload<Segment>,
  | E
  | AuthorizationDenied
  | CapabilityUnavailable
  | WorkspaceSuspended
  | StrongAuthenticationRequired
  | UnauthorizedError,
  | R
  | NotificationFeed
  | WorkspaceContext
  | WorkspaceSuspensionService
  | StrongAuthentication
  | Scope.Scope
> {
  return Effect.gen(function* () {
    yield* requireWorkspacePermission(gate)
    const ctx = yield* WorkspaceContext
    const [assembled, unread] = yield* Effect.all([segment(ctx), unreadCount], {
      concurrency: 'unbounded'
    })
    return {
      ...assembled,
      viewer: ctx.actor ? { role: ctx.actor.role } : null,
      unreadCount: unread
    }
  })
}
