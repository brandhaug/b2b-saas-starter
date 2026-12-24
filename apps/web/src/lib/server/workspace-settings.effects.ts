import { SsoConnections } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'
import { Effect } from 'effect'

import { runWorkspaceCapabilities } from '../capabilities'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { whenPermitted } from './authorize'
import { requireRequestSession } from './auth'
import { workspacePage, type WorkspacePageFrame } from './page-frame'
import {
  type WorkspaceSettingsInput,
  type WorkspaceSettingsPayload
} from './workspace-settings'
// #region feature:workspace-exports
import { workspaceExportsSegment } from './workspace-exports.effects'
// #endregion feature:workspace-exports

const settingsPayload: WorkspacePageFrame<WorkspaceSettingsPayload> = workspacePage(
  { notification: ['read'] },
  (ctx) =>
    Effect.map(
      Effect.all(
        {
          ssoConnections: whenPermitted(
            { sso: ['list'] },
            Effect.flatMap(SsoConnections, (sso) => sso.list)
          ),
          // #region feature:workspace-exports
          exports: whenPermitted(
            { workspaceExport: ['request'] },
            workspaceExportsSegment
          )
          // #endregion feature:workspace-exports
        },
        { concurrency: 'unbounded' }
      ),
      (segments) => ({ workspaceName: ctx.workspace.name, ...segments })
    )
)

export async function loadWorkspaceSettingsHandler(
  input: WorkspaceSettingsInput
): Promise<WorkspaceSettingsPayload> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    settingsPayload,
    WorkspaceCaller.user(session.user.id)
  )
}
