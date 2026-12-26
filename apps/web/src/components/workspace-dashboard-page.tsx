import { type UserId } from '@b2b-saas-starter/db/ids'
import { type ReactNode } from 'react'
import { AttentionFeed } from '@/components/attention-feed'
import {
  LiveNotifications,
  type ListNotifications,
  type MarkNotificationsRead
} from '@/components/live-notifications'
import {
  OnboardingChecklist,
  type DismissOnboardingChecklist
} from '@/components/onboarding-checklist'
import { attentionItems } from '@/lib/attention'
import { PageHeader } from '@/components/page/page-header'
import { WorkspaceShell } from '@/components/workspace-shell'
import { type WorkspaceDashboardPayload } from '@/lib/server/workspace-dashboard'
import { m } from '@b2b-saas-starter/i18n/messages'

export function WorkspaceDashboardPage({
  actorUserId,
  data,
  systemRole,
  ports,
  dismissalHint
}: {
  readonly actorUserId: UserId
  readonly data: WorkspaceDashboardPayload
  readonly systemRole?: string | null
  /**
   * Null on the read-only demo, where no dismiss control exists for the
   * checklist's member note to point at.
   */
  readonly dismissalHint?: ReactNode
  /** The server calls this page's children make, forwarded for tests. */
  readonly ports?: {
    readonly listNotifications?: ListNotifications
    readonly markNotificationsRead?: MarkNotificationsRead
    readonly dismissOnboardingChecklist?: DismissOnboardingChecklist
  }
}) {
  const { workspace, notifications, webhooks, viewer, progress } = data

  return (
    <WorkspaceShell workspaceSlug={workspace.slug} systemRole={systemRole} frame={data}>
      <PageHeader
        title={workspace.name}
        description={m.dashboard_attention_description()}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(18rem,0.8fr)] lg:items-start">
        <div className="grid min-w-0 gap-6 lg:col-start-1 lg:row-start-1">
          <AttentionFeed
            workspaceSlug={workspace.slug}
            items={attentionItems({
              invitations: data.invitations,
              apiTokens: data.apiTokens,
              webhooks,
              auditEvents: null
            })}
          />
        </div>
        {/* Derived from live state on every load; renders nothing once an
            owner or admin dismissed it for the workspace. */}
        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <OnboardingChecklist
            key={workspace.slug}
            workspaceSlug={workspace.slug}
            progress={progress}
            viewer={viewer}
            dismissalHint={dismissalHint}
            {...(ports?.dismissOnboardingChecklist === undefined
              ? {}
              : { dismiss: ports.dismissOnboardingChecklist })}
          />
        </div>
        <div className="min-w-0 lg:col-start-1 lg:row-start-2">
          <LiveNotifications
            actorUserId={actorUserId}
            workspaceSlug={workspace.slug}
            fallback={notifications}
            {...(ports?.listNotifications === undefined
              ? {}
              : { listNotifications: ports.listNotifications })}
            {...(ports?.markNotificationsRead === undefined
              ? {}
              : { markRead: ports.markNotificationsRead })}
          />
        </div>
      </div>
    </WorkspaceShell>
  )
}
