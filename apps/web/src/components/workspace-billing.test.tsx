import { billingResourceUsage } from '@/lib/billing-resource-usage'
import { type WorkspaceBillingPayload } from '@/lib/server/billing'
import { ApiTokenId, WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import {
  effectivePlanDecision,
  emptySubscription
} from '@b2b-saas-starter/capabilities/billing/billing-state'
import { type BillingSynchronizationStatus } from '@b2b-saas-starter/capabilities/billing/billing'
import { fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { describe, expect, it, vi } from 'vite-plus/test'
import {
  PLANS,
  planById,
  resourceEntitlement,
  seatUsage
} from '@b2b-saas-starter/capabilities/billing/plan-catalog'
import { type WorkspaceViewer } from '@/lib/permissions'
import { deferred } from '@/test/deferred'
import { renderWithRouter } from '@/test/router-harness'
import {
  BillingPlans,
  PublicBillingPlans,
  PlanPrice,
  type BillingPlan,
  type StartCheckout,
  type StartPortalSession,
  type SelectBillingResources
} from './workspace-billing'

/**
 * The billing page's own seams: the two server functions are ports, so the
 * tests assert what the page does with them — render the portal button only
 * when Stripe is configured, hide it from viewers who cannot manage billing,
 * and hand the returned URL to the browser.
 */

const inventory = {
  apiTokens: [
    { id: ApiTokenId.make('tok_1'), name: 'First token' },
    { id: ApiTokenId.make('tok_2'), name: 'Second token' },
    { id: ApiTokenId.make('tok_3'), name: 'Third token' }
  ],
  webhookEndpoints: [
    { id: WebhookEndpointId.make('wh_1'), url: 'https://example.test/hook-one' },
    { id: WebhookEndpointId.make('wh_2'), url: 'https://example.test/hook-two' }
  ]
}
const owner: WorkspaceViewer = { role: 'owner' }
const member: WorkspaceViewer = { role: 'member' }

const checkout: StartCheckout = vi.fn(async () => ({
  url: 'https://checkout.stripe.com/c/pay/test'
}))
const portal: StartPortalSession = vi.fn(async () => ({
  url: 'https://billing.stripe.com/p/session/test'
}))
const savedSelection = {
  apiTokenIds: [ApiTokenId.make('tok_1'), ApiTokenId.make('tok_2')],
  webhookEndpointIds: [WebhookEndpointId.make('wh_1')]
}
const selectResources: SelectBillingResources = vi.fn(async () => savedSelection)

/** Resolves with the URL the page hands to `location.assign`. */
function stubLocationAssign(): Promise<string> {
  const assigned = deferred<string>()
  vi.stubGlobal('location', {
    assign: (url: string) => {
      assigned.resolve(url)
    },
    href: 'http://localhost/workspaces/starter-lab/billing'
  })
  return assigned.promise
}

/** Resolves with the next selection the page saves through the port. */
function nextSavedSelection(): Promise<Parameters<SelectBillingResources>[0]> {
  const saved = deferred<Parameters<SelectBillingResources>[0]>()
  vi.mocked(selectResources).mockImplementationOnce(async (input) => {
    saved.resolve(input)
    return savedSelection
  })
  return saved.promise
}

function withAnnualPrice(plan: BillingPlan): BillingPlan {
  return { ...plan, annualProviderPrice: plan.annualPrice }
}

function withProviderPrice(plan: BillingPlan): BillingPlan {
  return {
    ...plan,
    providerPrice:
      plan.id === 'team'
        ? { amount: 12.5, currency: 'USD', interval: 'month' }
        : plan.price
  }
}

async function renderPlans(options?: {
  readonly stripeConfigured?: boolean
  readonly status?: BillingSynchronizationStatus['status']
  readonly viewer?: WorkspaceViewer
  readonly currentPlanId?: string
  readonly apiTokens?: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly webhookEndpoints?: ReadonlyArray<{
    readonly id: string
    readonly url: string
  }>
  readonly plans?: ReadonlyArray<BillingPlan>
  readonly pricingUnavailable?: boolean
  readonly lifecycleStatus?:
    | 'active'
    | 'trialing'
    | 'incomplete'
    | 'past_due'
    | 'unpaid'
    | 'paused'
    | 'canceled'
  readonly interval?: 'month' | 'year' | null
  readonly trialEnd?: string | null
  readonly graceEndsAt?: string | null
  readonly subscribedPlanId?: string
  readonly resourceSelection?: {
    readonly apiTokenIds: ReadonlyArray<ApiTokenId>
    readonly webhookEndpointIds: ReadonlyArray<WebhookEndpointId>
  } | null
  readonly resourceEntitlements?: WorkspaceBillingPayload['resourceEntitlements']
  readonly cancelAtPeriodEnd?: boolean
  readonly currentPeriodEnd?: string | null
}) {
  return renderWithRouter(
    <BillingPlans
      workspaceSlug="starter-lab"
      currentPlanId={options?.currentPlanId ?? 'team'}
      seatUsage={seatUsage(planById(options?.currentPlanId ?? 'team'), 4)}
      plans={options?.plans ?? PLANS}
      pricingUnavailable={options?.pricingUnavailable ?? false}
      lifecycle={{
        access: effectivePlanDecision(
          {
            ...emptySubscription('cus_test'),
            subscribedPlanId:
              options?.subscribedPlanId ?? options?.currentPlanId ?? 'team',
            status: options?.lifecycleStatus ?? 'active',
            paymentVerified:
              (options?.currentPlanId ?? 'team') !== 'starter' && !options?.graceEndsAt,
            lastPaymentAt: '2026-01-01T00:00:00.000Z',
            graceEndsAt: options?.graceEndsAt ?? null,
            trialEnd: options?.trialEnd ?? null,
            cancelAtPeriodEnd: options?.cancelAtPeriodEnd ?? false,
            currentPeriodEnd: options?.currentPeriodEnd ?? null
          },
          '2026-09-23T00:00:00.000Z'
        ),
        interval: options?.interval ?? 'month',
        status: options?.lifecycleStatus ?? 'active',
        planId: options?.subscribedPlanId ?? options?.currentPlanId ?? 'team',
        currentPeriodEnd: options?.currentPeriodEnd ?? null,
        cancelAtPeriodEnd: options?.cancelAtPeriodEnd ?? false,
        trialEnd: options?.trialEnd ?? null,
        graceEndsAt: options?.graceEndsAt ?? null
      }}
      synchronization={{ status: options?.status ?? 'current', lastSyncedAt: null }}
      stripeConfigured={options?.stripeConfigured ?? true}
      canManageBilling={(options?.viewer ?? owner).role !== 'member'}
      apiTokens={options?.apiTokens ?? []}
      webhookEndpoints={options?.webhookEndpoints ?? []}
      resourceSelection={options?.resourceSelection ?? null}
      resourceEntitlements={
        options?.resourceEntitlements ?? {
          apiTokens: billingResourceUsage(
            resourceEntitlement(
              planById(options?.currentPlanId ?? 'team'),
              'api_token',
              (options?.apiTokens ?? []).map(({ id }) => id),
              options?.resourceSelection ?? undefined
            )
          ),
          webhookEndpoints: billingResourceUsage(
            resourceEntitlement(
              planById(options?.currentPlanId ?? 'team'),
              'webhook_endpoint',
              (options?.webhookEndpoints ?? []).map(({ id }) => id),
              options?.resourceSelection ?? undefined
            )
          )
        }
      }
      selectBillingResources={selectResources}
      startCheckout={checkout}
      startPortalSession={portal}
    />,
    { path: '/workspaces/starter-lab/billing' }
  )
}

/**
 * `BillingPlans` under a loader that re-delivers the same payload with new
 * object identities, which is exactly what the page's polling invalidation
 * produces.
 */
function PollingBillingPlans({
  removeDraft = false
}: {
  readonly removeDraft?: boolean
}) {
  const [refreshes, setRefreshes] = useState(0)
  const apiTokens = [
    { id: ApiTokenId.make('tok_1'), name: 'First token' },
    { id: ApiTokenId.make('tok_2'), name: 'Second token' },
    { id: ApiTokenId.make('tok_3'), name: 'Third token' },
    { id: ApiTokenId.make('tok_4'), name: 'Fourth token' }
  ].filter(
    (token) => !removeDraft || refreshes === 0 || token.id !== ApiTokenId.make('tok_2')
  )
  const webhookEndpoints = [
    { id: WebhookEndpointId.make('wh_1'), url: 'https://example.test/hook-one' }
  ]
  const resourceSelection = {
    apiTokenIds: [ApiTokenId.make('tok_1')],
    webhookEndpointIds: []
  }
  return (
    <div>
      <Button onClick={() => setRefreshes(refreshes + 1)}>refresh loader</Button>
      <BillingPlans
        workspaceSlug="starter-lab"
        currentPlanId="starter"
        seatUsage={seatUsage(planById('starter'), 3)}
        plans={PLANS}
        pricingUnavailable={false}
        lifecycle={{
          interval: null,
          access: {
            planId: 'starter',
            paid: false,
            reason: 'incomplete',
            endsAt: null
          },
          status: 'incomplete',
          planId: 'starter',
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          trialEnd: null,
          graceEndsAt: null
        }}
        synchronization={{ status: 'current', lastSyncedAt: null }}
        stripeConfigured
        canManageBilling
        apiTokens={apiTokens}
        webhookEndpoints={webhookEndpoints}
        resourceSelection={resourceSelection}
        resourceEntitlements={{
          apiTokens: billingResourceUsage(
            resourceEntitlement(
              planById('starter'),
              'api_token',
              apiTokens.map(({ id }) => id),
              resourceSelection
            )
          ),
          webhookEndpoints: billingResourceUsage(
            resourceEntitlement(
              planById('starter'),
              'webhook_endpoint',
              webhookEndpoints.map(({ id }) => id),
              resourceSelection
            )
          )
        }}
        selectBillingResources={selectResources}
        startCheckout={checkout}
        startPortalSession={portal}
      />
    </div>
  )
}

describe('BillingPlans', () => {
  it('prevents checkout while a portal handoff is pending', async () => {
    const handoff = deferred<{ url: string }>()
    vi.mocked(portal).mockReturnValueOnce(handoff.promise)
    const assigned = stubLocationAssign()
    try {
      await renderPlans({ currentPlanId: 'starter' })
      fireEvent.click(screen.getByRole('button', { name: /manage billing/i }))
      await vi.waitFor(() =>
        expect(
          screen
            .getByRole('button', { name: /upgrade to team/i })
            .hasAttribute('disabled')
        ).toBe(true)
      )
      handoff.resolve({ url: 'https://billing.stripe.com/p/session/test' })
      expect(await assigned).toBe('https://billing.stripe.com/p/session/test')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows delayed updates without presenting an unverified upgrade', async () => {
    await renderPlans({ currentPlanId: 'starter', status: 'delayed' })
    expect(screen.getByRole('status').textContent).toContain('retrying automatically')
    screen.getByText(/up to 3 seats/)
  })

  it('shows scheduled cancellation for an active subscription', async () => {
    await renderPlans({
      currentPlanId: 'team',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2027-01-31T00:00:00.000Z'
    })
    expect(screen.getByText(/Cancellation is scheduled/)).not.toBeNull()
  })

  it('explains pending updates and conflicts', async () => {
    const view = await renderPlans({ status: 'pending' })
    expect(screen.getByRole('status').textContent).toContain('updates are pending')
    view.unmount()
    await renderPlans({ status: 'conflict' })
    expect(screen.getByRole('status').textContent).toContain('Contact support')
  })

  it('hands the portal URL to the browser when Stripe is configured', async () => {
    const assigned = stubLocationAssign()
    try {
      await renderPlans()
      fireEvent.click(screen.getByRole('button', { name: /manage billing/i }))
      expect(await assigned).toBe('https://billing.stripe.com/p/session/test')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('renders no portal button when Stripe is unconfigured', async () => {
    await renderPlans({ stripeConfigured: false })
    expect(screen.queryByRole('button', { name: /manage billing/i })).toBeNull()
    // The honest degradation note stays, so the page explains itself.
    screen.getByText(/Stripe is not configured on this deployment/)
  })

  it('offers no sales motion for a self-serve plan on an unconfigured deployment', async () => {
    await renderPlans({ stripeConfigured: false, currentPlanId: 'starter' })
    // Team is self-serve: without Stripe there is nothing to click and no
    // sales team to contact, so the card says checkout is unavailable...
    expect(screen.getByText(/Checkout is not available right now/)).toBeTruthy()
    expect(screen.queryByText(/Contact sales to move to Team/)).toBeNull()
    // ...while the sales-led tier keeps the contact line it always had.
    expect(screen.getByText(/Contact sales to move to Enterprise/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /upgrade to team/i })).toBeNull()
  })

  it('renders no portal button for a viewer who cannot manage billing', async () => {
    await renderPlans({ viewer: member })
    expect(screen.queryByRole('button', { name: /manage billing/i })).toBeNull()
  })

  it('words the seat line off the plan record, not a plan id', async () => {
    await renderPlans({ currentPlanId: 'starter' })
    // The current-plan sentence uses the flat plan's included seats...
    screen.getByText(/up to 3 seats/)
    // ...while the per-seat plan's card says what actually bills.
    screen.getByText('Billed per member')
    screen.getByText(/\$12\.00\/seat\/mo/)
  })

  it('uses the supplied token limit and preserves an unlimited webhook selection', async () => {
    await renderPlans({
      ...inventory,
      currentPlanId: 'starter',
      lifecycleStatus: 'incomplete',
      resourceSelection: savedSelection,
      resourceEntitlements: {
        apiTokens: { used: 3, limit: 1, activeCount: 1 },
        webhookEndpoints: { used: 2, limit: null, activeCount: 2 }
      }
    })
    expect(
      screen
        .getByRole('checkbox', { name: 'Second token' })
        .getAttribute('aria-checked')
    ).toBe('false')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Third token' }))
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'https://example.test/hook-two' })
    )
    const saved = nextSavedSelection()
    fireEvent.click(screen.getByRole('button', { name: /save selection/i }))
    const { data } = await saved
    expect(data).toEqual({
      workspaceSlug: 'starter-lab',
      apiTokenIds: ['tok_1'],
      webhookEndpointIds: ['wh_1', 'wh_2']
    })
  })

  it('lets owners select at most two tokens and one webhook after downgrade', async () => {
    await renderPlans({
      currentPlanId: 'starter',
      lifecycleStatus: 'incomplete',
      ...inventory
    })
    expect(screen.getByText(/Choose resources to keep active/)).not.toBeNull()
    fireEvent.click(screen.getByRole('checkbox', { name: 'First token' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Second token' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Third token' }))
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'https://example.test/hook-one' })
    )
    const saved = nextSavedSelection()
    fireEvent.click(screen.getByRole('button', { name: /save selection/i }))
    expect(await saved).toEqual({
      data: {
        workspaceSlug: 'starter-lab',
        apiTokenIds: [ApiTokenId.make('tok_1'), ApiTokenId.make('tok_2')],
        webhookEndpointIds: [WebhookEndpointId.make('wh_1')]
      }
    })
  })

  it('does not expose resource selection to ordinary members', async () => {
    await renderPlans({
      viewer: member,
      currentPlanId: 'starter',
      lifecycleStatus: 'incomplete',
      subscribedPlanId: 'team',
      ...inventory
    })
    expect(screen.queryByText(/Choose resources to keep active/)).toBeNull()
    expect(screen.getByText(/Some workspace features are restricted/)).not.toBeNull()
  })

  it('preserves configured currency precision in plan prices', async () => {
    const plans: ReadonlyArray<BillingPlan> = PLANS.map(withProviderPrice)
    await renderPlans({ plans })
    expect(screen.getByText('$12.50/seat/mo')).not.toBeNull()
  })

  it('links to the selected self-serve interval on public pricing', async () => {
    await renderWithRouter(
      <PublicBillingPlans
        plans={PLANS.map(withProviderPrice).map(withAnnualPrice)}
        stripeConfigured
        pricingUnavailable={false}
      />,
      { path: '/pricing', destinations: ['/purchase'] }
    )
    const link = screen.getByRole('button', { name: 'Continue with Team' })
    expect(link.getAttribute('href')).toBe('/purchase?plan=team')
    fireEvent.click(screen.getByRole('button', { name: 'Annual' }))
    expect(link.getAttribute('href')).toBe('/purchase?plan=team&interval=year')
  })

  it('does not show workspace access copy on public pricing', async () => {
    await renderWithRouter(
      <PublicBillingPlans
        plans={PLANS}
        pricingUnavailable={false}
        stripeConfigured={false}
      />,
      { path: '/pricing' }
    )
    expect(screen.queryByText(/Some workspace features are restricted/)).toBeNull()
    expect(screen.getAllByText('Catalog example price').length).toBeGreaterThan(0)
  })

  it('renders the workspace recovery page when configured pricing is unavailable', async () => {
    await renderPlans({
      pricingUnavailable: true,
      plans: [],
      currentPlanId: 'starter'
    })
    expect(screen.getByText(/Plan pricing is temporarily unavailable/)).not.toBeNull()
    expect(screen.getByRole('button', { name: /manage billing/i })).not.toBeNull()
  })

  it('drops selected resources that are no longer visible', async () => {
    await renderPlans({
      currentPlanId: 'starter',
      lifecycleStatus: 'incomplete',
      resourceSelection: {
        apiTokenIds: [ApiTokenId.make('tok_revoked'), ApiTokenId.make('tok_1')],
        webhookEndpointIds: [WebhookEndpointId.make('wh_revoked')]
      },
      ...inventory
    })
    const saved = nextSavedSelection()
    fireEvent.click(screen.getByRole('button', { name: /save selection/i }))
    const { data } = await saved
    expect(data).toEqual({
      workspaceSlug: 'starter-lab',
      apiTokenIds: ['tok_1'],
      webhookEndpointIds: []
    })
    expect(
      screen.getByRole('checkbox', { name: 'First token' }).getAttribute('aria-checked')
    ).toBe('true')
    expect(
      screen
        .getByRole('checkbox', { name: 'https://example.test/hook-one' })
        .getAttribute('aria-checked')
    ).toBe('false')
  })

  it('keeps an unsaved selection across a loader refresh that changed nothing', async () => {
    // The page polls `router.invalidate()` every 10-30s, so the loader hands
    // down fresh array identities for unchanged data. A draft resync keyed on
    // those identities would discard the selection the user is still editing.
    await renderWithRouter(<PollingBillingPlans />, {
      path: '/workspaces/starter-lab/billing'
    })
    const second = screen.getByRole('checkbox', { name: 'Second token' })
    expect(second.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(second)
    expect(
      screen
        .getByRole('checkbox', { name: 'Second token' })
        .getAttribute('aria-checked')
    ).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'refresh loader' }))
    expect(
      screen
        .getByRole('checkbox', { name: 'Second token' })
        .getAttribute('aria-checked')
    ).toBe('true')
  })

  it('removes a disappeared unsaved resource without restoring the saved draft', async () => {
    await renderWithRouter(<PollingBillingPlans removeDraft />, {
      path: '/workspaces/starter-lab/billing'
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'First token' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Second token' }))
    fireEvent.click(screen.getByRole('button', { name: 'refresh loader' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Third token' }))
    const saved = nextSavedSelection()
    fireEvent.click(screen.getByRole('button', { name: /save selection/i }))
    expect(await saved).toEqual({
      data: {
        workspaceSlug: 'starter-lab',
        apiTokenIds: [ApiTokenId.make('tok_3')],
        webhookEndpointIds: []
      }
    })
  })

  it('shows active-status renewal grace alongside scheduled cancellation', async () => {
    await renderPlans({
      lifecycleStatus: 'active',
      graceEndsAt: '2027-01-31T00:00:00.000Z',
      cancelAtPeriodEnd: true,
      currentPeriodEnd: '2027-02-01T00:00:00.000Z'
    })
    expect(screen.getByText(/Paid access remains available until/)).not.toBeNull()
    expect(screen.getByText(/cancel/i, { selector: 'output' })).not.toBeNull()
  })

  it.each([
    {
      name: 'active grace at its deadline',
      lifecycleStatus: 'active',
      graceEndsAt: '2026-09-23T00:00:00.000Z',
      trialEnd: null
    },
    {
      name: 'trial at its deadline',
      lifecycleStatus: 'trialing',
      graceEndsAt: null,
      trialEnd: '2026-09-23T00:00:00.000Z'
    }
  ] satisfies ReadonlyArray<{
    name: string
    lifecycleStatus: 'active' | 'trialing'
    graceEndsAt: string | null
    trialEnd: string | null
  }>)('shows restricted access for $name', async (scenario) => {
    await renderPlans({
      ...scenario,
      currentPlanId: 'starter',
      subscribedPlanId: 'team'
    })
    expect(
      screen.getByText(/Paid access is unavailable for this subscription/)
    ).not.toBeNull()
    expect(screen.queryByText(/Paid access remains available until/)).toBeNull()
    expect(screen.queryByText(/This verified trial ends/)).toBeNull()
  })

  it('prioritizes ended unpaid access over a retained grace deadline', async () => {
    await renderPlans({
      currentPlanId: 'starter',
      lifecycleStatus: 'unpaid',
      graceEndsAt: '2027-01-31T00:00:00.000Z'
    })
    expect(screen.getByText(/marked this subscription unpaid/)).not.toBeNull()
    expect(screen.queryByText(/Paid access remains available until/)).toBeNull()
  })

  it('uses effective entitlement rather than raw lifecycle status for member copy', async () => {
    await renderPlans({
      viewer: member,
      currentPlanId: 'starter',
      lifecycleStatus: 'active',
      subscribedPlanId: 'team'
    })
    expect(screen.getByText(/Some workspace features are restricted/)).not.toBeNull()
  })

  it('restricts members when terminal cancellation leaves excess resources partially active', async () => {
    await renderPlans({
      viewer: member,
      currentPlanId: 'starter',
      subscribedPlanId: 'starter',
      lifecycleStatus: 'canceled',
      resourceEntitlements: {
        apiTokens: {
          used: 3,
          limit: 2,
          activeCount: 2
        },
        webhookEndpoints: {
          used: 0,
          limit: 1,
          activeCount: 0
        }
      }
    })
    expect(screen.getByText(/Contact an owner or admin/)).not.toBeNull()
  })

  it('does not restrict a valid paid trial', async () => {
    await renderPlans({
      viewer: member,
      currentPlanId: 'team',
      lifecycleStatus: 'trialing',
      trialEnd: '2026-10-23T00:00:00.000Z',
      subscribedPlanId: 'team'
    })
    screen.getByText(/This verified trial ends/)
    expect(screen.queryByText(/Some workspace features are restricted/)).toBeNull()
  })
})

// The selected offer must not mislabel the subscription's verified interval.
it.each(['month', 'year'] satisfies ReadonlyArray<'month' | 'year'>)(
  'marks only the verified %s subscription offer as current',
  async (interval) => {
    await renderPlans({
      interval,
      plans: PLANS.map(withAnnualPrice)
    })
    const selected = interval === 'year' ? 'Annual' : 'Monthly'
    const other = interval === 'year' ? 'Monthly' : 'Annual'
    await screen.findByRole('button', { name: selected })
    expect(
      screen.getByRole('button', { name: selected }).getAttribute('aria-pressed')
    ).toBe('true')
    expect(screen.getByText('Current', { exact: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: other }))
    expect(screen.queryByText('Current', { exact: true })).toBeNull()
  }
)

it('does not substitute an example annual amount when that provider price is unavailable', async () => {
  await renderWithRouter(
    <PlanPrice plan={withProviderPrice(planById('team'))} interval="year" />
  )
  screen.getByText(/Plan pricing is temporarily unavailable/)
  expect(screen.queryByText('$144.00/seat/year', { exact: true })).toBeNull()
})
