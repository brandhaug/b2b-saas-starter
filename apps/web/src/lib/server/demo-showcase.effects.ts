import { AUDIT_EVENT_TYPES } from '@b2b-saas-starter/capabilities/governance/audit-event-taxonomy'
import { workspaceRoles } from '@b2b-saas-starter/db/enums'
import { WorkspaceMembership } from '@b2b-saas-starter/capabilities/governance/workspace-membership'
import { workspaceOverview } from '@b2b-saas-starter/capabilities/workspace-projections'
import { DEMO_WORKSPACE_SLUG } from '@/lib/demo-workspace'
import { Effect } from 'effect'

import { runWorkspaceCapabilities } from '../capabilities'
import {
  WorkspaceContext,
  WorkspaceCaller
} from '@b2b-saas-starter/capabilities/workspace-context'
import { type DemoShowcase } from './demo-showcase'

/**
 * Homepage summary pinned to the showcase workspace. This actorless read exposes
 * broadcast notifications and aggregate counts only. The /demo preview uses
 * separate static fixtures and never selects these runtime adapters.
 */
export function loadDemoShowcase(): Promise<DemoShowcase | null> {
  return runWorkspaceCapabilities(
    DEMO_WORKSPACE_SLUG,
    Effect.all(
      {
        overview: workspaceOverview,
        memberCount: Effect.gen(function* () {
          const { workspace } = yield* WorkspaceContext
          const membership = yield* WorkspaceMembership
          const counts = yield* membership.countMembers([workspace.id])
          return counts.get(workspace.id) ?? 0
        })
      },
      { concurrency: 'unbounded' }
    ),
    WorkspaceCaller.system
  )
    .then((raw) => ({
      overview: raw.overview,
      memberCount: raw.memberCount,
      notificationCount: raw.overview.notifications.length,
      roleCount: workspaceRoles.length,
      auditEventTypeCount: AUDIT_EVENT_TYPES.length
    }))
    .catch(() => null)
}
