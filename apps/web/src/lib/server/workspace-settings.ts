import { type SsoConnection } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'
import { createServerFn } from '@tanstack/react-start'
import { Schema } from 'effect'

// #region feature:workspace-exports
import { type WorkspaceExportsSegment } from './workspace-exports'
// #endregion feature:workspace-exports
import { type WorkspacePagePayload } from '@/lib/workspace-frame'

/**
 * The workspace settings payload, assembled per actor.
 *
 * Settings is the workspace's own identity surface: rename and delete. The
 * membership surface (roster, invitations) lives on the members page and the
 * developer surfaces (tokens, webhooks) own their pages — this payload once
 * carried pointer segments for all of them, which duplicated every other
 * page's data on a page that renders none of it.
 *
 * The exception is Single sign-on (ADR 0069): the connection list is security
 * posture (`sso:list`, withheld from members), and the settings page hosts the
 * management surface — so its segment rides here, soft-gated like every
 * second-permission segment. The DTO the capability returns is secret-free.
 *
 * The frame's `viewer` carries the actor's workspace role to the client, where the same
 * pure `authorize()` decides whether a control renders. The server enforcing
 * the mutation permissions is the boundary; the client check is what stops a
 * member being shown a form that would only fail on submit.
 */
export type WorkspaceSettingsPayload = WorkspacePagePayload<{
  /** The workspace itself; every member may read its own name. */
  readonly workspaceName: string
  /** `null` for an actor without `sso:list`: the read never ran. */
  readonly ssoConnections: ReadonlyArray<SsoConnection> | null
  // #region feature:workspace-exports
  /**
   * Workspace data export (ADR 0055): owner-only, so `null` for every other
   * role — the card is absent, not disabled. Present, it carries whether this
   * deployment can produce exports at all, so the page explains an
   * unconfigured bucket instead of offering a button that fails.
   */
  readonly exports: WorkspaceExportsSegment | null
  // #endregion feature:workspace-exports
}>

const WorkspaceSettingsInput = Schema.Struct({
  workspaceSlug: Schema.NonEmptyString
})

export type WorkspaceSettingsInput = typeof WorkspaceSettingsInput.Type

/**
 * The settings route's loader. `notification:read` is the page's own read
 * permission and a hard gate: an actor who cannot read notifications has no
 * settings page to render, so that is a 403 rather than an empty shell.
 */
export const loadWorkspaceSettingsServerFn = createServerFn({ method: 'GET' })
  .validator(Schema.decodeUnknownSync(WorkspaceSettingsInput))
  .handler(async ({ data }): Promise<WorkspaceSettingsPayload> => {
    const { loadWorkspaceSettingsHandler } =
      await import('./workspace-settings.effects')
    return loadWorkspaceSettingsHandler(data)
  })
