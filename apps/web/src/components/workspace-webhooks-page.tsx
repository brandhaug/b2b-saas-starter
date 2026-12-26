import { WebhookSuccessChart } from '@/components/charts/webhook-success-chart'
import { SectionTabs } from '@/components/page/section-tabs'
import { Panel } from '@/components/page/panel'
import { PageHeader } from '@/components/page/page-header'
import { WorkspaceCrumb } from '@/components/page/workspace-crumb'
import { WebhooksPanel } from '@/components/webhooks-panel'
import { WorkspaceShell } from '@/components/workspace-shell'
import { type WorkspaceWebhooksPayload } from '@/lib/server/webhooks'
import { type ListDeliveryAttempts } from '@/components/webhook-delivery-timeline'
import { m } from '@b2b-saas-starter/i18n/messages'

export function WorkspaceWebhooksPage({
  workspaceSlug,
  data,
  systemRole,
  ports
}: {
  readonly workspaceSlug: string
  readonly data: WorkspaceWebhooksPayload
  readonly systemRole?: string | null
  readonly ports?: { readonly listDeliveryAttempts?: ListDeliveryAttempts }
}) {
  const { viewer, endpoints } = data

  return (
    <WorkspaceShell
      layout="wide"
      workspaceSlug={workspaceSlug}
      systemRole={systemRole}
      frame={data}
    >
      <PageHeader
        breadcrumb={<WorkspaceCrumb workspaceSlug={workspaceSlug} />}
        title={m.nav_webhook_endpoints()}
        description={m.webhooks_description()}
      />
      <SectionTabs
        defaultValue="endpoints"
        sections={[
          {
            value: 'endpoints',
            label: m.endpoints_title(),
            content: (
              <WebhooksPanel
                key={workspaceSlug}
                workspaceSlug={workspaceSlug}
                endpoints={endpoints}
                viewer={viewer}
                {...(ports?.listDeliveryAttempts === undefined
                  ? {}
                  : { listDeliveryAttempts: ports.listDeliveryAttempts })}
              />
            )
          },
          {
            value: 'delivery',
            keepMounted: false,
            label: m.webhook_delivery(),
            content: (
              <Panel title={m.webhook_delivery()}>
                <WebhookSuccessChart webhooks={endpoints} />
              </Panel>
            )
          }
        ]}
      />
    </WorkspaceShell>
  )
}
