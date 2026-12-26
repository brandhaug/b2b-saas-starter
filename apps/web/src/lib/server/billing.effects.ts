import { billingResourceUsage } from '@/lib/billing-resource-usage'
import { narrowedFrom } from '@b2b-saas-starter/failure/narrowing'
import { requireEmailVerification } from '@b2b-saas-starter/env/server'
import { UnverifiedEmailError } from '../capability-error'
import { purchaseReturnSearch, type PurchaseIntent } from '../purchase-intent'
import {
  Billing,
  type BillingInterface,
  type ReconcileResult
} from '@b2b-saas-starter/capabilities/billing/billing'
import { ResourceEntitlements } from '@b2b-saas-starter/capabilities/billing/resource-entitlements'
import { ApiTokenRegistry } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { WebhookEndpoints } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { WorkspaceMembership } from '@b2b-saas-starter/capabilities/governance/workspace-membership'
import {
  planById,
  seatUsage,
  type ResourceSelection
} from '@b2b-saas-starter/capabilities/billing/plan-catalog'
import { Effect } from 'effect'
import { env as cloudflareEnv } from 'cloudflare:workers'

import { runCapabilities, runWorkspaceCapabilities } from '../capabilities'
import { requireRequestSession } from './auth'
import { requireWorkspacePermission, whenPermitted } from './authorize'
import {
  WorkspaceContext,
  WorkspaceCaller
} from '@b2b-saas-starter/capabilities/workspace-context'
import { workspacePage, type WorkspacePageFrame } from './page-frame'
import {
  type StartCheckoutInput,
  type WorkspaceBillingInput,
  type WorkspaceBillingPayload,
  type SelectResourcesInput,
  type PublicPricingPayload
} from './billing'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { annotateWideEvent } from '@b2b-saas-starter/logger'

/**
 * The displayed plans, or `null` when provider pricing cannot be shown. Pages
 * render "pricing unavailable" either way; the wide event keeps the code-owned
 * reason (`price_not_configured`, `unsupported_price`, …) so a missing price ID
 * is distinguishable from a provider outage.
 */
export function displayedPlansOrUnavailable(billing: BillingInterface) {
  return billing.displayedPlans.pipe(
    Effect.catchTag('CapabilityUnavailable', (error) =>
      annotateWideEvent({
        billingOutcome: 'pricing_unavailable',
        billingFailureReason: error.reason
      }).pipe(Effect.as(null))
    )
  )
}

/** The billing route's loader effect. Hard-gated like the other pages. */
const billingPayload: WorkspacePageFrame<WorkspaceBillingPayload> = workspacePage(
  { notification: ['read'] },
  (ctx) =>
    Effect.flatMap(Billing, (billing) =>
      Effect.map(
        Effect.all(
          {
            memberCount: Effect.flatMap(WorkspaceMembership, (membership) =>
              membership
                .countMembers([ctx.workspace.id])
                .pipe(Effect.map((counts) => counts.get(ctx.workspace.id) ?? 0))
            ),
            stripeConfigured: billing.configured,
            synchronization: billing.synchronizationStatus,
            lifecycle: billing.lifecycleStatus,
            plans: displayedPlansOrUnavailable(billing),
            resourceSelection: whenPermitted(
              { apiToken: ['list'], webhook: ['list'] },
              Effect.flatMap(
                ResourceEntitlements,
                (resources) => resources.getSelection
              )
            ),
            apiTokenEntitlements: Effect.flatMap(ResourceEntitlements, (resources) =>
              resources.summarize({ resource: 'api_token' })
            ),
            webhookEntitlements: Effect.flatMap(ResourceEntitlements, (resources) =>
              resources.summarize({ resource: 'webhook_endpoint' })
            ),
            apiTokens: whenPermitted(
              { apiToken: ['list'] },
              Effect.flatMap(ApiTokenRegistry, (registry) => registry.list)
            ),
            webhookEndpoints: whenPermitted(
              { webhook: ['list'] },
              Effect.flatMap(WebhookEndpoints, (webhooks) => webhooks.list)
            )
          },
          { concurrency: 'unbounded' }
        ),
        (segments) => {
          const plan = planById(segments.lifecycle.access.planId)
          const apiTokenIds = new Set(segments.apiTokenEntitlements.eligibleIds)
          const webhookEndpointIds = new Set(segments.webhookEntitlements.eligibleIds)
          return {
            workspaceName: ctx.workspace.name,
            plans: segments.plans ?? [],
            pricingUnavailable: segments.plans === null,
            currentPlanId: plan.id,
            seatUsage: seatUsage(plan, segments.memberCount),
            stripeConfigured: segments.stripeConfigured,
            synchronization: segments.synchronization,
            lifecycle: segments.lifecycle,
            resourceSelection: segments.resourceSelection,
            apiTokens:
              segments.apiTokens?.flatMap(({ id, name }) => {
                if (!apiTokenIds.has(id)) {
                  return []
                }
                return [{ id, name }]
              }) ?? [],
            webhookEndpoints:
              segments.webhookEndpoints?.flatMap(({ id, url }) => {
                if (!webhookEndpointIds.has(id)) {
                  return []
                }
                return [{ id, url }]
              }) ?? [],
            resourceEntitlements: {
              apiTokens: billingResourceUsage(segments.apiTokenEntitlements),
              webhookEndpoints: billingResourceUsage(segments.webhookEntitlements)
            }
          }
        }
      )
    )
)

export async function loadWorkspaceBillingHandler(
  input: WorkspaceBillingInput
): Promise<WorkspaceBillingPayload> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    billingPayload,
    WorkspaceCaller.user(session.user.id)
  )
}

export async function selectBillingResourcesHandler(
  input: SelectResourcesInput
): Promise<ResourceSelection> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    Effect.gen(function* () {
      yield* requireWorkspacePermission({ organization: ['update'] })
      const resources = yield* ResourceEntitlements
      return yield* resources.select({
        apiTokenIds: input.apiTokenIds,
        webhookEndpointIds: input.webhookEndpointIds
      })
    }),
    WorkspaceCaller.user(session.user.id)
  )
}

export async function loadPublicPricingHandler(): Promise<PublicPricingPayload> {
  return runCapabilities(
    Effect.flatMap(Billing, (billing) =>
      Effect.map(
        Effect.all(
          {
            plans: displayedPlansOrUnavailable(billing),
            stripeConfigured: billing.configured
          },
          { concurrency: 'unbounded' }
        ),
        (value) => ({
          plans: value.plans ?? [],
          pricingUnavailable: value.plans === null,
          stripeConfigured: value.stripeConfigured
        })
      )
    )
  )
}

/**
 * The upgrade action below the session and permission gates. Redirect URLs
 * are composed server-side from the configured base URL — the client names
 * only its slug, plan and interval — so a crafted success/cancel URL cannot turn
 * the checkout handoff into an open redirect.
 */
export async function startCheckoutHandler(
  input: StartCheckoutInput,
  purchase?: PurchaseIntent
): Promise<{ url: string }> {
  const session = await requireRequestSession()
  if (
    requireEmailVerification(cloudflareEnv.ENVIRONMENT) &&
    !session.user.emailVerified
  ) {
    // oxlint-disable-next-line effect/noThrowStatement -- server functions serialize typed UI refusals.
    throw new UnverifiedEmailError()
  }
  const base = cloudflareEnv.BETTER_AUTH_URL.replace(/\/$/, '')
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    Effect.gen(function* () {
      yield* requireWorkspacePermission(
        { organization: ['update'] },
        'billing_recovery'
      )
      const billing = yield* Billing
      const backTo = `${base}/workspaces/${encodeURIComponent(input.workspaceSlug)}/billing`
      return yield* billing.startCheckout({
        planId: input.planId,
        interval: input.interval,
        successUrl: `${backTo}?checkout=success`,
        cancelUrl: `${backTo}?checkout=canceled${purchase ? `&${purchaseReturnSearch(purchase)}` : ''}`
      })
    }),
    WorkspaceCaller.user(session.user.id)
  )
}

/**
 * The "Manage billing" action below the session and permission gates. The
 * return URL is composed server-side from the configured base URL — same
 * open-redirect posture as checkout — and the portal itself owns invoices,
 * payment method, and cancellation.
 */
export async function startPortalSessionHandler(
  input: WorkspaceBillingInput
): Promise<{ url: string }> {
  const session = await requireRequestSession()
  const base = cloudflareEnv.BETTER_AUTH_URL.replace(/\/$/, '')
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    Effect.gen(function* () {
      yield* requireWorkspacePermission(
        { organization: ['update'] },
        'billing_recovery'
      )
      const billing = yield* Billing
      return yield* billing.startPortalSession({
        returnUrl: `${base}/workspaces/${encodeURIComponent(input.workspaceSlug)}/billing`
      })
    }),
    WorkspaceCaller.user(session.user.id)
  )
}

/** Re-check the authenticated workspace after Stripe sends the browser back. */
export async function reconcileCheckoutReturnHandler(
  input: WorkspaceBillingInput
): Promise<ReconcileResult> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    Effect.gen(function* () {
      yield* requireWorkspacePermission({ organization: ['update'] })
      const context = yield* WorkspaceContext
      const billing = yield* Billing
      return yield* billing
        .reconcileWorkspace({
          workspaceId: context.workspace.id,
          reason: 'checkout_return'
        })
        .pipe(
          Effect.timeout('8 seconds'),
          Effect.catchTag('TimeoutError', (timeout) =>
            Effect.fail(
              narrowedFrom(
                timeout,
                new CapabilityUnavailable({
                  capability: 'billing',
                  reason: 'reconciliation_timeout'
                })
              )
            )
          )
        )
    }),
    WorkspaceCaller.user(session.user.id)
  )
}
