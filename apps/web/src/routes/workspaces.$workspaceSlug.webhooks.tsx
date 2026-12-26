import { createFileRoute } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { pageQueryOptions } from '@/lib/page-query'
import { pageTitle } from '@/components/page/page-title'
import { workspaceRouteError } from '@/components/workspace-route-error'
import { WorkspaceWebhooksPage } from '@/components/workspace-webhooks-page'
import { loadWorkspaceWebhooksServerFn } from '@/lib/server/webhooks'
import { m } from '@b2b-saas-starter/i18n/messages'

/**
 * A member without the page's read permission meets an intended page, not a
 * crash screen: the denial renders inside the workspace shell.
 */
const WebhooksRouteError = workspaceRouteError({
  deniedTitle: m.webhooks_access_denied,
  deniedDescription: m.webhooks_forbidden_description,
  failedTitle: m.webhooks_unavailable,
  failedDescription: m.webhooks_load_failed
})

// (`webhook:list`) is a hard gate inside the loader.
function webhooksQuery(actorId: string, workspaceSlug: string) {
  return pageQueryOptions(['workspace-webhooks', actorId, workspaceSlug], () =>
    loadWorkspaceWebhooksServerFn({ data: { workspaceSlug } })
  )
}

export const Route = createFileRoute('/workspaces/$workspaceSlug/webhooks')({
  loader: ({ params, context }) =>
    context.queryClient.query({
      ...webhooksQuery(context.session.user.id, params.workspaceSlug),
      staleTime: 0
    }),
  errorComponent: WebhooksRouteError,
  component: WorkspaceWebhooksRoute,
  head: ({ params }) => ({
    meta: [{ title: pageTitle(m.public_meta_webhooks(), params.workspaceSlug) }]
  })
})

function WorkspaceWebhooksRoute() {
  const { workspaceSlug } = Route.useParams()
  const { data } = useSuspenseQuery(
    webhooksQuery(Route.useRouteContext().session.user.id, workspaceSlug)
  )
  const systemRole = Route.useRouteContext().session.user.role
  return (
    <WorkspaceWebhooksPage
      workspaceSlug={workspaceSlug}
      data={data}
      systemRole={systemRole}
    />
  )
}
