import { type SsoConnection } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'
import { createServerFn } from '@tanstack/react-start'
import { Schema } from 'effect'

import { type WorkspaceExportsSegment } from './workspace-exports'
import { type WorkspacePagePayload } from '@/lib/workspace-frame'

/** The actor’s permissions determine which SSO and export data the page can receive. */
export type WorkspaceSettingsPayload = WorkspacePagePayload<{
  /** The workspace itself; every member may read its own name. */
  readonly workspaceName: string
  /** `null` for an actor without `sso:list`: the read never ran. */
  readonly ssoConnections: ReadonlyArray<SsoConnection> | null
  /**
   * Workspace data export (ADR 0055): owner-only, so `null` for every other
   * role — the card is absent, not disabled. Present, it carries whether this
   * deployment can produce exports at all, so the page explains an
   * unconfigured bucket instead of offering a button that fails.
   */
  readonly exports: WorkspaceExportsSegment | null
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
