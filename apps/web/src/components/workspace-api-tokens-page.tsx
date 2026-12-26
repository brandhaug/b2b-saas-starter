import { ApiTokensPanel } from '@/components/api-tokens-panel'
import { PageHeader } from '@/components/page/page-header'
import { WorkspaceCrumb } from '@/components/page/workspace-crumb'
import { WorkspaceShell } from '@/components/workspace-shell'
import { type WorkspaceApiTokensPayload } from '@/lib/server/api-tokens'
import { m } from '@b2b-saas-starter/i18n/messages'

export function WorkspaceApiTokensPage({
  workspaceSlug,
  data,
  systemRole
}: {
  readonly workspaceSlug: string
  readonly data: WorkspaceApiTokensPayload
  readonly systemRole?: string | null
}) {
  const { viewer, tokens } = data

  return (
    <WorkspaceShell
      layout="wide"
      workspaceSlug={workspaceSlug}
      systemRole={systemRole}
      frame={data}
    >
      <PageHeader
        breadcrumb={<WorkspaceCrumb workspaceSlug={workspaceSlug} />}
        title={m.page_api_tokens()}
        description={m.page_api_tokens_description()}
      />
      <ApiTokensPanel
        key={workspaceSlug}
        workspaceSlug={workspaceSlug}
        tokens={tokens}
        viewer={viewer}
      />
    </WorkspaceShell>
  )
}
