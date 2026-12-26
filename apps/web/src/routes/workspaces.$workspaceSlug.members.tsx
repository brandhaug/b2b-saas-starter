import { createFileRoute } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { pageQueryOptions } from '@/lib/page-query'
import { pageTitle } from '@/components/page/page-title'
import { WorkspaceMembersPage } from '@/components/workspace-members-page'
import { loadWorkspaceMembersServerFn } from '@/lib/server/workspace-members'
import { m } from '@b2b-saas-starter/i18n/messages'

function membersQuery(actorId: string, workspaceSlug: string) {
  return pageQueryOptions(['workspace-members', actorId, workspaceSlug], () =>
    loadWorkspaceMembersServerFn({ data: { workspaceSlug } })
  )
}

export const Route = createFileRoute('/workspaces/$workspaceSlug/members')({
  loader: ({ params, context }) =>
    context.queryClient.query({
      ...membersQuery(context.session.user.id, params.workspaceSlug),
      staleTime: 0
    }),
  component: WorkspaceMembersRoute,
  head: ({ params }) => ({
    meta: [{ title: pageTitle(m.public_meta_members(), params.workspaceSlug) }]
  })
})

function WorkspaceMembersRoute() {
  const { workspaceSlug } = Route.useParams()
  const session = Route.useRouteContext().session
  const { data } = useSuspenseQuery(membersQuery(session.user.id, workspaceSlug))
  return (
    <WorkspaceMembersPage
      workspaceSlug={workspaceSlug}
      data={data}
      systemRole={session.user.role}
      actorUserId={session.user.id}
    />
  )
}
