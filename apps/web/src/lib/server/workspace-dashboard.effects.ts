import { ApiTokenRegistry } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { WebhookEndpoints } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { WorkspaceInvitations } from '@b2b-saas-starter/capabilities/governance/workspace-invitations'
import {
  workspaceOverview,
  workspaceProgress
} from '@b2b-saas-starter/capabilities/workspace-projections'
import { Effect } from 'effect'

import { runWorkspaceCapabilities } from '../capabilities'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { requireRequestSession } from './auth'
import { permitted, whenPermitted } from './authorize'
import { workspacePage, type WorkspacePageFrame } from './page-frame'
import {
  type WorkspaceDashboardInput,
  type WorkspaceDashboardPayload
} from './workspace-dashboard'
import { presentNotifications } from './notification-presentation'

const dashboardPayload: WorkspacePageFrame<WorkspaceDashboardPayload> = workspacePage(
  { notification: ['read'] },
  () =>
    Effect.gen(function* () {
      const { core, developerPlatform, ...soft } = yield* Effect.all(
        {
          core: workspaceOverview,
          webhooks: whenPermitted(
            { webhook: ['list'] },
            Effect.flatMap(WebhookEndpoints, (webhooks) => webhooks.list)
          ),
          apiTokens: whenPermitted(
            { apiToken: ['list'] },
            Effect.flatMap(ApiTokenRegistry, (tokens) => tokens.list)
          ),
          invitations: whenPermitted(
            { invitation: ['create'] },
            Effect.flatMap(WorkspaceInvitations, (invites) => invites.list)
          ),
          auditEvents: whenPermitted(
            { auditLog: ['read'] },
            Effect.flatMap(AuditEventLog, (log) =>
              Effect.map(log.list({ limit: 5 }), (page) => page.items)
            )
          ),
          developerPlatform: permitted({ apiToken: ['list'], webhook: ['list'] })
        },
        { concurrency: 'unbounded' }
      )
      const progress = yield* workspaceProgress({
        developerPlatform:
          developerPlatform && soft.apiTokens !== null && soft.webhooks !== null
            ? { tokenCount: soft.apiTokens.length, webhookCount: soft.webhooks.length }
            : null
      })
      return {
        ...core,
        notifications: presentNotifications(core.notifications),
        ...soft,
        progress
      }
    })
)

export async function loadWorkspaceDashboardHandler(
  input: WorkspaceDashboardInput
): Promise<WorkspaceDashboardPayload> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    dashboardPayload,
    WorkspaceCaller.user(session.user.id)
  )
}
