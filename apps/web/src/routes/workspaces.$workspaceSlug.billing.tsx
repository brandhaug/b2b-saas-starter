import { purchaseIntent, PurchaseIntent } from '@/lib/purchase-intent'
import { createFileRoute } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { pageQueryOptions } from '@/lib/page-query'
import { pageTitle } from '@/components/page/page-title'
import { WorkspaceBillingPage } from '@/components/workspace-billing-page'
import { loadWorkspaceBillingServerFn } from '@/lib/server/billing'
import { m } from '@b2b-saas-starter/i18n/messages'
import { Schema, Option } from 'effect'

const BillingSearch = Schema.Struct({
  checkout: Schema.optional(Schema.String),
  purchase: Schema.optional(Schema.String),
  interval: Schema.optional(PurchaseIntent.fields.interval)
})
const decodeSearch = Schema.decodeUnknownOption(BillingSearch)

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- the router search object requires validation.
function decodeBillingSearch(search: unknown): typeof BillingSearch.Type {
  const picked = Option.getOrUndefined(decodeSearch(search))
  return {
    checkout: picked?.checkout === 'success' ? 'success' : undefined,
    purchase: picked?.purchase,
    interval: picked?.interval
  }
}

function billingQuery(actorId: string, workspaceSlug: string) {
  return pageQueryOptions(['workspace-billing', actorId, workspaceSlug], () =>
    loadWorkspaceBillingServerFn({ data: { workspaceSlug } })
  )
}

export const Route = createFileRoute('/workspaces/$workspaceSlug/billing')({
  validateSearch: (search) => decodeBillingSearch(search),
  loader: ({ params, context }) =>
    context.queryClient.query({
      ...billingQuery(context.session.user.id, params.workspaceSlug),
      staleTime: 0
    }),
  component: WorkspaceBillingRoute,
  head: ({ params }) => ({
    meta: [{ title: pageTitle(m.public_meta_billing(), params.workspaceSlug) }]
  })
})

function WorkspaceBillingRoute() {
  const { workspaceSlug } = Route.useParams()
  const { checkout, purchase, interval } = Route.useSearch()
  const { data } = useSuspenseQuery(
    billingQuery(Route.useRouteContext().session.user.id, workspaceSlug)
  )
  const systemRole = Route.useRouteContext().session.user.role
  return (
    <WorkspaceBillingPage
      purchaseIntent={purchaseIntent(purchase, interval)}
      workspaceSlug={workspaceSlug}
      data={data}
      checkoutReturn={checkout === 'success'}
      systemRole={systemRole}
    />
  )
}
