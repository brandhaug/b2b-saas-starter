import { purchaseIntent } from '@/lib/purchase-intent'
import {
  type BillingLifecycle,
  type BillingSynchronizationStatus
} from '@b2b-saas-starter/capabilities/billing/billing'
import { Check, Minus, ExternalLink } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { DowngradeResourceSelector } from './workspace-billing-resources'
import { Link } from '@tanstack/react-router'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  type Plan,
  type BillingInterval,
  type ResourceEntitlement,
  type ResourceSelection,
  type SeatUsage
} from '@b2b-saas-starter/capabilities/billing/plan-catalog'
import { CAPABILITY_UNAVAILABLE_ERROR_NAME } from '@/lib/capability-error'
import { causeMessage } from '@/lib/cause-message'
import { useServerAction } from '@/hooks/use-server-action'
import {
  startCheckoutServerFn,
  startPortalSessionServerFn,
  selectBillingResourcesServerFn
} from '@/lib/server/billing'
import { ActionFeedback } from '@/components/page/action-feedback'
import { Panel } from '@/components/page/panel'
import { SegmentGroup } from '@/components/ui/segment-group'
import { Spinner } from '@/components/ui/spinner'
import { formatCurrency, formatDate, formatNumber } from '@b2b-saas-starter/i18n/format'
import { getLocale } from '@b2b-saas-starter/i18n/runtime'
import { m } from '@b2b-saas-starter/i18n/messages'

export type StartCheckout = (input: {
  readonly data: {
    readonly workspaceSlug: string
    readonly planId: string
    readonly interval?: BillingInterval
  }
}) => Promise<{ url: string }>

export type StartPortalSession = (input: {
  readonly data: { readonly workspaceSlug: string }
}) => Promise<{ url: string }>

export type SelectBillingResources = (input: {
  readonly data: {
    readonly workspaceSlug: string
    readonly apiTokenIds: ReadonlyArray<string>
    readonly webhookEndpointIds: ReadonlyArray<string>
  }
}) => Promise<ResourceSelection>

/**
 * WorkspaceBillingPage accepts all three overrides together so a preview cannot
 * accidentally retain a live mutation. BillingPlans receives the spread bundle.
 */
export type BillingPorts = {
  readonly startCheckout: StartCheckout
  readonly startPortalSession: StartPortalSession
  readonly selectBillingResources: SelectBillingResources
}

const EMPTY_RESOURCES: ReadonlyArray<{ readonly id: string; readonly name: string }> =
  []
const EMPTY_WEBHOOKS: ReadonlyArray<{ readonly id: string; readonly url: string }> = []

/**
 * The catalog record as the page renders it. It is the capability's own `Plan`
 * — including `purchase`, which is what decides a card's action, so no
 * component branches on a plan id.
 */
export type BillingPlan = Plan & {
  readonly providerPrice?: Plan['price']
  readonly annualProviderPrice?: Plan['price'] | undefined
}

/** Public pricing deliberately has no workspace, lifecycle, or recovery state. */
export function PublicBillingPlans({
  plans,
  pricingUnavailable,
  stripeConfigured
}: {
  readonly plans: ReadonlyArray<BillingPlan>
  readonly pricingUnavailable: boolean
  readonly stripeConfigured: boolean
}) {
  const [interval, setInterval] = useState<BillingInterval>('month')
  return (
    <Panel title={m.plans_title()}>
      <BillingIntervalPicker
        plans={plans}
        stripeConfigured={stripeConfigured}
        interval={interval}
        onChange={setInterval}
      />
      {pricingUnavailable ? (
        <p className="mb-4 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          {m.billing_pricing_unavailable()}
        </p>
      ) : null}
      <div className="grid gap-4 md:grid-cols-3">
        {plans.map((plan) => (
          <PlanTile
            key={plan.id}
            plan={plan}
            interval={interval}
            priceNote={stripeConfigured ? null : m.billing_example_price()}
          >
            {plan.purchase === 'self_serve' && purchaseIntent(plan.id) ? (
              <Button
                nativeButton={false}
                render={<Link to="/purchase" search={{ plan: plan.id }} />}
              >
                {m.purchase_plan({ name: plan.name })}
              </Button>
            ) : null}
          </PlanTile>
        ))}
      </div>
    </Panel>
  )
}

/**
 * The current plan and the catalog of plans beside it, with whatever action
 * each plan's `purchase` mode allows. Props-only so tests render it without
 * the router. Degradation is honest: when Stripe is not configured the upgrade
 * buttons explain themselves instead of failing on click.
 */
export function BillingPlans({
  workspaceSlug,
  currentPlanId,
  seatUsage,
  plans,
  stripeConfigured,
  pricingUnavailable = false,
  synchronization,
  lifecycle,
  resourceSelection = null,
  apiTokens = EMPTY_RESOURCES,
  webhookEndpoints = EMPTY_WEBHOOKS,
  resourceEntitlements,
  canManageBilling,
  startCheckout = startCheckoutServerFn,
  startPortalSession = startPortalSessionServerFn,
  selectBillingResources = selectBillingResourcesServerFn
}: {
  readonly workspaceSlug: string
  readonly currentPlanId: string
  readonly seatUsage: SeatUsage
  readonly plans: ReadonlyArray<BillingPlan>
  readonly stripeConfigured: boolean
  readonly pricingUnavailable?: boolean
  readonly synchronization: BillingSynchronizationStatus
  readonly lifecycle: BillingLifecycle
  readonly resourceSelection?: {
    readonly apiTokenIds: ReadonlyArray<string>
    readonly webhookEndpointIds: ReadonlyArray<string>
  } | null
  readonly apiTokens?: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly webhookEndpoints?: ReadonlyArray<{
    readonly id: string
    readonly url: string
  }>
  readonly resourceEntitlements: {
    readonly apiTokens: ResourceEntitlement
    readonly webhookEndpoints: ResourceEntitlement
  }
  /** Whether the viewer may change the plan (`organization:update`). */
  readonly canManageBilling: boolean
  readonly startCheckout?: StartCheckout
  readonly startPortalSession?: StartPortalSession
  readonly selectBillingResources?: SelectBillingResources
}) {
  const handoffInFlight = useRef(false)
  const [interval, setInterval] = useState<BillingInterval>(
    lifecycle.interval === 'year' &&
      plans.some((plan) => plan.annualProviderPrice !== undefined)
      ? 'year'
      : 'month'
  )
  // Checkout leaves the app, so there is no loader to refresh.
  const upgrade = useServerAction(
    (planId: string) => startCheckout({ data: { workspaceSlug, planId, interval } }),
    {
      failureMessage: m.checkout_failed(),
      describeFailure: checkoutErrorText,
      invalidate: false,
      onSuccess: (session) => window.location.assign(session.url)
    }
  )

  const portal = useServerAction<undefined, { url: string }>(
    () => startPortalSession({ data: { workspaceSlug } }),
    {
      failureMessage: m.portal_failed(),
      describeFailure: portalErrorText,
      invalidate: false,
      onSuccess: (session) => window.location.assign(session.url)
    }
  )

  const currentPlan = plans.find((plan) => plan.id === currentPlanId)
  async function handoff(
    request:
      | { readonly kind: 'portal' }
      | { readonly kind: 'checkout'; readonly planId: string }
  ) {
    if (handoffInFlight.current) {
      return
    }
    handoffInFlight.current = true
    await (
      request.kind === 'portal'
        ? portal.runAsync(undefined)
        : upgrade.runAsync(request.planId)
    ).finally(() => {
      handoffInFlight.current = false
    })
  }

  return (
    <>
      <Panel
        title={m.current_plan()}
        // The portal is the same handoff shape as checkout: the server fn
        // returns the hosted URL, the browser leaves. It renders only when
        // Stripe is configured — one definition, read off the capability's
        // own `configured` — and the workspace's customer must exist.
        actions={
          stripeConfigured && canManageBilling ? (
            <Button
              variant="secondary"
              disabled={portal.pending || upgrade.pending}
              onClick={() => void handoff({ kind: 'portal' })}
            >
              {portal.pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <ExternalLink data-icon="inline-start" />
              )}
              {m.manage_billing()}
            </Button>
          ) : null
        }
      >
        <div className="grid gap-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid gap-1">
              <h3 className="text-2xl font-semibold tracking-tight">
                {currentPlan?.name ?? currentPlanId}
              </h3>
            </div>
            <p className="basis-full text-sm text-muted-foreground">
              {m.entitlements_follow_plan()}
              {currentPlan === undefined
                ? '.'
                : `: ${entitlementSentence(currentPlan)}`}
            </p>
          </div>
          {lifecycle.interval === null ? null : (
            <p className="text-sm text-muted-foreground">
              {lifecycle.interval === 'year'
                ? m.billing_subscription_annual()
                : m.billing_subscription_monthly()}
            </p>
          )}
          <dl className="grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
            <div className="grid gap-1">
              <dt className="text-xs text-muted-foreground">{m.seats()}</dt>
              <dd className="text-sm">
                {formatNumber(seatUsage.used, getLocale())}
                {seatUsage.included === null
                  ? ''
                  : ` / ${formatNumber(seatUsage.included, getLocale())}`}
              </dd>
            </div>
            {lifecycle.currentPeriodEnd ? (
              <div className="grid gap-1">
                <dt className="text-xs text-muted-foreground">{m.billing_period()}</dt>
                <dd className="text-sm">
                  {formatBillingDate(lifecycle.currentPeriodEnd)}
                </dd>
              </div>
            ) : null}
          </dl>
        </div>
      </Panel>
      <BillingSynchronization status={synchronization.status} />
      <BillingLifecycleStatus lifecycle={lifecycle} />
      {stripeConfigured && canManageBilling && lifecycle.planId !== 'starter' ? (
        <p className="text-sm text-muted-foreground">{m.billing_interval_portal()}</p>
      ) : null}
      <BillingResourceAccess
        canManageBilling={canManageBilling}
        currentPlanId={currentPlanId}
        lifecycle={lifecycle}
        workspaceSlug={workspaceSlug}
        resourceSelection={resourceSelection}
        apiTokens={apiTokens}
        webhookEndpoints={webhookEndpoints}
        resourceEntitlements={resourceEntitlements}
        selectBillingResources={selectBillingResources}
      />
      <ActionFeedback error={portal.error} />
      {stripeConfigured ? null : (
        <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
          {m.billing_not_configured()}{' '}
          <Link
            to="/docs/$category/$slug"
            params={{ category: 'integrations', slug: 'stripe-billing' }}
            className="font-medium text-foreground underline underline-offset-4 hover:no-underline"
          >
            {m.billing_setup_guide()}
          </Link>
        </p>
      )}
      <ActionFeedback error={upgrade.error} />
      <Panel title={m.plans_title()}>
        <BillingIntervalPicker
          plans={plans}
          stripeConfigured={stripeConfigured}
          interval={interval}
          onChange={setInterval}
          disabled={upgrade.pending || portal.pending}
        />
        {pricingUnavailable ? (
          <p className="mb-4 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            {m.billing_pricing_unavailable()}
          </p>
        ) : null}
        <div className="grid gap-4 md:grid-cols-3">
          {plans.map((plan) => (
            <PlanTile
              key={plan.id}
              plan={plan}
              interval={interval}
              isCurrent={isCurrentOffer(
                plan,
                currentPlanId,
                lifecycle.interval,
                interval
              )}
              priceNote={stripeConfigured ? null : m.billing_example_price()}
            >
              <PlanAction
                plan={plan}
                currentPlanId={currentPlanId}
                interval={interval}
                canManageBilling={canManageBilling}
                stripeConfigured={stripeConfigured}
                pendingPlan={upgrade.pendingInput ?? null}
                handoffPending={portal.pending || upgrade.pending}
                onUpgrade={() => void handoff({ kind: 'checkout', planId: plan.id })}
              />
            </PlanTile>
          ))}
        </div>
      </Panel>
    </>
  )
}

/**
 * One plan option inside the Plans panel: a muted lift on the panel surface,
 * not a nested card. The action follows the plan's `purchase` mode.
 */
function PlanTile({
  plan,
  interval = 'month',
  isCurrent = false,
  priceNote,
  children
}: {
  readonly plan: BillingPlan
  readonly interval?: BillingInterval
  readonly isCurrent?: boolean
  readonly priceNote: ReactNode
  readonly children?: ReactNode
}) {
  return (
    <div
      className={`grid h-full content-start gap-3 rounded-none border bg-muted p-4 [grid-template-rows:auto_auto_auto_1fr_auto] ${
        isCurrent ? 'border-primary/60' : 'border-border'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{plan.name}</h3>
        {isCurrent ? <Badge variant="neutral">{m.common_current()}</Badge> : null}
      </div>
      <p className="text-2xl font-semibold">
        <PlanPrice plan={plan} interval={interval} />
      </p>
      {priceNote ? <p className="text-xs text-muted-foreground">{priceNote}</p> : null}
      <p className="text-sm text-muted-foreground">{planDescription(plan)}</p>
      <ul className="grid gap-1 text-sm text-muted-foreground">
        <EntitlementRow
          label={m.seats()}
          limit={plan.pricing === 'per_seat' ? null : plan.limits.seats}
          unlimitedLabel={
            plan.pricing === 'per_seat'
              ? m.shell_plan_billed_member()
              : m.shell_plan_row_unlimited_seats()
          }
        />
        <EntitlementRow
          label={m.nav_api_tokens()}
          limit={plan.limits.apiTokens}
          unlimitedLabel={m.shell_plan_row_unlimited_api_tokens()}
        />
        <EntitlementRow
          label={m.nav_webhook_endpoints()}
          limit={plan.limits.webhookEndpoints}
          unlimitedLabel={m.shell_plan_row_unlimited_webhook_endpoints()}
        />
      </ul>
      {children}
    </div>
  )
}

/**
 * Whether a plan tile is the workspace's current offer. A self-serve plan is
 * current only on the interval its subscription bills; with no recorded
 * interval (no provider subscription), the plan is current on either view.
 */
function isCurrentOffer(
  plan: BillingPlan,
  currentPlanId: string | null,
  subscribedInterval: BillingInterval | null,
  shownInterval: BillingInterval
): boolean {
  if (plan.id !== currentPlanId) {
    return false
  }
  return (
    plan.purchase !== 'self_serve' ||
    subscribedInterval === null ||
    subscribedInterval === shownInterval
  )
}

/**
 * Which action goes under a plan card: the self-serve Team upgrade button, a
 * static hint for plans sold outside the product, or nothing. Each branch is
 * its own named component, so no boolean flags leak between variants.
 */
function PlanAction({
  plan,
  currentPlanId,
  interval,
  canManageBilling,
  stripeConfigured,
  pendingPlan,
  handoffPending,
  onUpgrade
}: {
  readonly plan: BillingPlan
  readonly currentPlanId: string | null
  readonly interval: BillingInterval
  readonly canManageBilling: boolean
  readonly stripeConfigured: boolean
  readonly pendingPlan: string | null
  readonly handoffPending: boolean
  readonly onUpgrade: () => void
}) {
  if (plan.id === currentPlanId || !canManageBilling) {
    return null
  }
  if (plan.purchase === 'self_serve') {
    if (
      stripeConfigured &&
      interval === 'year' &&
      plan.annualProviderPrice === undefined
    ) {
      return (
        <p className="text-sm text-muted-foreground">
          {m.billing_pricing_unavailable()}
        </p>
      )
    }
    // A self-serve plan on a deployment without Stripe has no sales motion to
    // fall back on; say checkout is unavailable rather than invent a sales team.
    return stripeConfigured ? (
      <UpgradeButton
        planName={plan.name}
        disabled={handoffPending}
        busy={pendingPlan === plan.id}
        onUpgrade={onUpgrade}
      />
    ) : (
      <p className="mt-2 text-xs text-muted-foreground">{m.checkout_disabled()}</p>
    )
  }
  return <StaticPlanHint plan={plan} />
}

/**
 * The self-serve upgrade CTA, rendered for whichever plans the catalog marks
 * `purchase: 'self_serve'`. Its own component so the pending spinner and the
 * disabled-during-any-checkout behavior live beside the one control that has
 * them.
 */
function UpgradeButton({
  planName,
  disabled,
  busy,
  onUpgrade
}: {
  readonly planName: string
  /** Any checkout in flight disables every button, not just its own plan's. */
  readonly disabled: boolean
  readonly busy: boolean
  readonly onUpgrade: () => void
}) {
  return (
    <Button
      className="mt-2 w-fit"
      variant="outline"
      disabled={disabled}
      onClick={onUpgrade}
    >
      {busy ? <Spinner data-icon="inline-start" /> : null}
      {m.shell_plan_upgrade({ name: planName })}
    </Button>
  )
}

/** The copy under plans this product never sells itself: downgrades and sales-led tiers. */
function StaticPlanHint({ plan }: { readonly plan: BillingPlan }) {
  return (
    <p className="text-xs text-muted-foreground">
      {plan.purchase === 'downgrade'
        ? m.shell_plan_downgrade()
        : m.shell_plan_contact({ name: plan.name })}
    </p>
  )
}

/** The current plan's ceilings as one sentence, read off the plan itself. */
function entitlementSentence(plan: BillingPlan): string {
  return m.shell_plan_entitlements({
    name: plan.name,
    seats: seatPhrase(plan),
    tokens:
      plan.limits.apiTokens === null
        ? m.shell_plan_unlimited_tokens()
        : m.shell_plan_tokens({
            count: plan.limits.apiTokens,
            formattedCount: formatNumber(plan.limits.apiTokens, getLocale())
          }),
    webhooks:
      plan.limits.webhookEndpoints === null
        ? m.shell_plan_unlimited_webhooks()
        : m.shell_plan_webhooks({
            count: plan.limits.webhookEndpoints,
            formattedCount: formatNumber(plan.limits.webhookEndpoints, getLocale())
          })
  })
}

function seatPhrase(plan: BillingPlan): string {
  if (plan.pricing === 'per_seat') {
    return m.shell_plan_seat_per_member()
  }
  if (plan.limits.seats === null) {
    return m.shell_plan_unlimited_seats()
  }
  return m.shell_plan_seats({
    count: plan.limits.seats,
    formattedCount: formatNumber(plan.limits.seats, getLocale())
  })
}

export function PlanPrice({
  plan,
  interval = 'month'
}: {
  readonly plan: BillingPlan
  readonly interval?: BillingInterval
}): string {
  if (plan.price === null) {
    return m.shell_plan_custom()
  }
  const price =
    interval === 'year' && plan.purchase === 'self_serve'
      ? (plan.annualProviderPrice ??
        (plan.providerPrice === undefined ? plan.annualPrice : undefined))
      : (plan.providerPrice ?? plan.price)
  if (price === undefined) {
    return m.billing_pricing_unavailable()
  }
  const amount = formatCurrency(price.amount, price.currency, getLocale())
  if (price.amount === 0) {
    return amount
  }
  if (price.interval === 'year') {
    return plan.pricing === 'per_seat'
      ? m.shell_plan_annual_seat_price({ amount })
      : m.shell_plan_year_price({ amount })
  }
  return plan.pricing === 'per_seat'
    ? m.shell_plan_seat_price({ amount })
    : m.shell_plan_month_price({ amount })
}

function BillingLifecycleStatus({
  lifecycle
}: {
  readonly lifecycle: BillingLifecycle
}) {
  const { access } = lifecycle
  let message: string | null = null
  if (!access.paid && access.reason === 'unpaid') {
    message = m.billing_payment_unpaid()
  } else if (!access.paid && access.reason === 'incomplete') {
    message = m.billing_payment_incomplete()
  } else if (!access.paid && lifecycle.planId !== 'starter') {
    message = m.billing_access_restricted()
  } else if (access.reason === 'trialing' && access.endsAt) {
    message = m.billing_trial({ date: formatBillingDate(access.endsAt) })
  } else if (access.reason === 'grace' && access.endsAt) {
    message = m.billing_payment_grace({ date: formatBillingDate(access.endsAt) })
  }
  return (
    <>
      {message && (
        <output className="block text-sm text-muted-foreground">{message}</output>
      )}
      {lifecycle.cancelAtPeriodEnd && lifecycle.currentPeriodEnd && (
        <output className="block text-sm text-muted-foreground">
          {m.billing_cancel_at_period_end({
            date: formatBillingDate(lifecycle.currentPeriodEnd)
          })}
        </output>
      )}
    </>
  )
}

function formatBillingDate(value: string): string {
  return formatDate(value, getLocale(), { dateStyle: 'medium' }, 'UTC')
}

function BillingResourceAccess({
  canManageBilling,
  currentPlanId,
  lifecycle,
  resourceEntitlements,
  ...props
}: {
  readonly canManageBilling: boolean
  readonly currentPlanId: string
  readonly lifecycle: BillingLifecycle
  readonly resourceEntitlements: {
    readonly apiTokens: ResourceEntitlement
    readonly webhookEndpoints: ResourceEntitlement
  }
  readonly workspaceSlug: string
  readonly resourceSelection: {
    readonly apiTokenIds: ReadonlyArray<string>
    readonly webhookEndpointIds: ReadonlyArray<string>
  } | null
  readonly apiTokens: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly webhookEndpoints: ReadonlyArray<{
    readonly id: string
    readonly url: string
  }>
  readonly selectBillingResources: SelectBillingResources
}) {
  if (canManageBilling) {
    return (
      <DowngradeResourceSelector
        {...props}
        resourceEntitlements={resourceEntitlements}
      />
    )
  }
  // `currentPlanId` is Billing's deadline-aware effective entitlement. The
  // lifecycle plan is the subscribed plan, so a paid subscription that has
  // fallen back to Starter is restricted even when its raw status is active;
  // a valid paid trial is not restricted merely because it is trialing.
  if (
    (currentPlanId === 'starter' && lifecycle.planId !== 'starter') ||
    resourceEntitlements.apiTokens.used >
      resourceEntitlements.apiTokens.activeIds.length ||
    resourceEntitlements.webhookEndpoints.used >
      resourceEntitlements.webhookEndpoints.activeIds.length
  ) {
    return (
      <p className="text-sm text-muted-foreground">
        {m.billing_restricted_contact_admin()}
      </p>
    )
  }
  return null
}

function EntitlementRow({
  label,
  limit,
  unlimitedLabel
}: {
  label: string
  limit: number | null
  /** The whole unlimited row, written per entitlement so each locale owns its casing. */
  unlimitedLabel: string
}) {
  if (limit === null) {
    return (
      <li className="flex items-center gap-2">
        <Check className="size-4 text-status-ok" />
        {unlimitedLabel}
      </li>
    )
  }
  return (
    <li className="flex items-center gap-2">
      <Minus className="size-4 text-muted-foreground" />
      {m.shell_plan_limit_label({ label, limit: formatNumber(limit, getLocale()) })}
    </li>
  )
}

function planDescription(plan: BillingPlan): string {
  switch (plan.descriptionKey) {
    case 'shell_plan_starter_description': {
      return m.shell_plan_starter_description()
    }
    case 'shell_plan_team_description': {
      return m.shell_plan_team_description()
    }
    case 'shell_plan_enterprise_description': {
      return m.shell_plan_enterprise_description()
    }
  }
}

function BillingSynchronization({
  status
}: {
  readonly status: BillingSynchronizationStatus['status']
}) {
  let message: string
  switch (status) {
    case 'current': {
      return null
    }
    case 'pending': {
      message = m.billing_sync_pending()
      break
    }
    case 'delayed': {
      message = m.billing_sync_delayed()
      break
    }
    case 'conflict': {
      message = m.billing_sync_conflict()
      break
    }
  }
  return <output className="block text-sm text-muted-foreground">{message}</output>
}

function BillingIntervalPicker({
  plans,
  stripeConfigured,
  interval,
  onChange,
  disabled = false
}: {
  readonly plans: ReadonlyArray<BillingPlan>
  readonly stripeConfigured: boolean
  readonly interval: BillingInterval
  readonly onChange: (interval: BillingInterval) => void
  readonly disabled?: boolean
}) {
  const hasAnnual = plans.some((plan) =>
    stripeConfigured
      ? plan.annualProviderPrice !== undefined && plan.annualProviderPrice !== null
      : plan.annualPrice !== undefined
  )
  if (!hasAnnual) {
    return null
  }
  return (
    <SegmentGroup className="mb-4" aria-label={m.billing_interval()}>
      <Button
        variant="segment"
        aria-pressed={interval === 'month'}
        disabled={disabled}
        onClick={() => onChange('month')}
      >
        {m.billing_monthly()}
      </Button>
      <Button
        variant="segment"
        aria-pressed={interval === 'year'}
        disabled={disabled}
        onClick={() => onChange('year')}
      >
        {m.billing_annual()}
      </Button>
    </SegmentGroup>
  )
}

// An unbilled workspace or removed Stripe configuration needs portal-specific
// guidance; other failures use the shared safe error messages.
// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- `unknown` is the input: a rejected promise's value has no boundary schema, and probing it realm-safe needs one typeof
function portalErrorText(thrown: unknown): string {
  if (
    typeof thrown === 'object' &&
    thrown !== null &&
    'name' in thrown &&
    thrown.name === CAPABILITY_UNAVAILABLE_ERROR_NAME
  ) {
    return m.portal_unavailable()
  }
  return causeMessage(thrown, m.portal_failed())
}
// oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof

/** Checkout conflicts and provider outages share the translated availability response. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- rejected promises are untrusted input at the UI boundary
function checkoutErrorText(thrown: unknown): string {
  return causeMessage(thrown, m.checkout_failed())
}
