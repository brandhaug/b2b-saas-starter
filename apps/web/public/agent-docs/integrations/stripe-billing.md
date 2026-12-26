# Stripe billing integration

Optional Stripe billing with verified lifecycle state, durable checkout, replay-safe webhooks, and scheduled reconciliation.

Canonical: /docs/integrations/stripe-billing
Source: apps/web/content/docs/integrations/stripe-billing.mdx
Language: en

Billing is an **Optional Provider** built on Stripe. Plan display, seat usage, and entitlement gating work with no Stripe configuration at all; only the provider touchpoints (checkout, the Billing Portal, seat sync, and the inbound webhook) activate when their environment variables are present.

## Behavior

* **Plan catalog**: `packages/capabilities/src/billing/plan-catalog.ts` owns the `PLANS` constant, each plan's pricing shape (`flat` or `per_seat`), and its entitlement ceilings. The workspace billing page, the members page's seat prompt, and the entitlement gate read this one list. As rendered from the catalog:

  | Plan       | Price                           | Billing shape | Entitlement ceilings              | Included seats | How you get on it             |
  | ---------- | ------------------------------- | ------------- | --------------------------------- | -------------- | ----------------------------- |
  | Starter    | $0                              | Flat          | 2 API tokens · 1 webhook endpoint | 3              | Every workspace starts here   |
  | Team       | Configured Stripe price/seat/mo | Per seat      | Unlimited                         | ; (per seat)   | Self-serve Stripe checkout    |
  | Enterprise | Configured Stripe price         | Flat          | Unlimited                         | Unlimited      | Operator-created subscription |

  The starter is MIT. When Stripe is configured, customer-facing pages render the configured Stripe amount and currency; they never substitute the catalog example. Without a provider, pages may show a clearly labeled catalog example. Enterprise is activated only when an operator creates a subscription using the explicitly configured Enterprise price and the normal verified synchronization path.

* **Public pricing and Billing page**: `/pricing` and `/workspaces/$slug/billing` use the same capability-owned catalog and price projection. With Stripe configured, both render configured Stripe amounts and currencies. Without it, the pages identify example pricing and keep provider actions inactive. Owners and admins get status, recovery, portal, and resource-selection controls; other members see an access explanation and a prompt to contact an owner or admin without invoice or payment-method details.

* **Seat usage**: `seatUsage(plan, memberCount)` compares the roster against the plan's seat terms. On a flat plan past its included seats, the members page shows an upgrade prompt; members are never blocked, the workspace is asked to cover them. A per-seat plan never prompts; it bills one **Seat Quantity** per Member.

* **Seat sync**: membership mutations (a Member added or removed) and invitation acceptances enqueue one message onto the `BILLING_QUEUE`. The background worker consumes it and mirrors the member count onto the Stripe subscription item's quantity through `Billing.syncSeats`, so a membership mutation never awaits Stripe. The stored quantity and a `billing.seats_changed` audit event commit together; a Stripe failure retries through the queue.

* **Checkout handoff** starts when the client supplies the workspace slug, plan, and billing interval to `startCheckoutServerFn`. The server derives success and cancel URLs from `BETTER_AUTH_URL` and fixes the request parameters in a durable claim. It calls Stripe's REST API with a form-encoded request and records a `billing.checkout_started` audit event. Concurrent attempts for the same workspace, plan, and price reuse the pending checkout. A different plan or price must wait for that checkout to expire or be canceled. Existing subscribers go to the Billing Portal. On a per-seat plan, checkout starts with the member count recorded by the claim. Reconciliation picks up subsequent membership changes.

* **Entitlement gating** uses `prepareResourceAdmission` on token and endpoint inserts to enforce Starter limits of 2 API tokens and 1 webhook endpoint for both web and API clients. REST returns 402 for `PlanLimitExceeded`. Paid plans have no such caps. A downgrade never deletes members, tokens, or endpoints. If existing tokens or endpoints exceed Starter limits, the affected category is paused until an owner or admin selects the two tokens and one endpoint to remain active. Execution and authorization boundaries enforce the restriction for existing credentials and queued webhook dispatches too.

* **Inbound webhook**: `POST /webhooks/stripe` verifies Stripe's signature against `STRIPE_WEBHOOK_SECRET` and preserves the event ID and creation time. Checkout and subscription events trigger retrieval of current Stripe state. Historical payloads never directly restore a subscription or select an entitlement from stale metadata.

* **Scheduled reconciliation**: a bounded background pass retrieves customer and subscription state, applies recognized price changes, and corrects seat quantity to application membership. It repairs missed events and dropped queue work without another customer action. Billing stays inactive without Stripe configuration.

## Subscription state

Each workspace owns one Stripe customer and at most one current subscription.
`workspace_subscriptions` records that linkage and the observed quantity. A
cancellation clears subscription linkage but retains the customer for invoice
history. Stripe determines subscription state; application membership determines
billable quantity.

D1 also holds provider event evidence, checkout claims, and synchronization state.
Required local changes, audit rows, and event completion commit together. A
recoverable workspace lease prevents overlapping workers from committing stale
state. A duplicate completed delivery has no additional business or audit effect.
Event timestamps are evidence, not an ordering filter, so same-second changes
remain eligible for authoritative synchronization.

Unknown or unsupported prices, intervals, or pricing models, multiple subscriptions, and customer ownership mismatches produce
durable conflict evidence. The worker preserves the last verified entitlement
while operators resolve the conflict. It never cancels subscriptions, refunds
payments, or reassigns customers to resolve a conflict automatically.

The billing page shows pending, delayed, or conflict state and refreshes while
Stripe is configured. An outage preserves the last verified plan and withholds
unverified upgrades.

The effective plan is checked again when a request needs an entitlement. A
stored Team subscription therefore does not keep creating or authorizing paid
resources after its verified trial, cancellation, or renewal-grace deadline
passes while Stripe is unavailable. The subscribed plan remains stored so a
verified recovery can restore it.

## Payment and access policy

Paid access follows the last verified Stripe subscription state, never the fact
that a Checkout Session completed. An incomplete first payment does not grant
paid access. For a subscription that has previously paid, the first failed
renewal starts a seven-day grace period; later retry attempts do not extend it.
Stripe's `unpaid` or `canceled` state ends paid access immediately, even during
that period. A successful payment restores the applicable verified entitlements,
but never clears an independent administrative suspension.

An operator-created Stripe trial grants the subscribed plan through its verified
trial end. A trial that expires without payment returns to Starter immediately;
renewal grace applies only after a subscription has previously paid. A
period-end cancellation retains access until the paid period ends and can be
undone in the Billing Portal. An immediate cancellation performed in Stripe is
effective when verified; refunds remain an operator action in Stripe.

Membership changes count every current member, including owners and admins;
pending invitations do not count. Stripe quantity changes immediately, with
proration applied to the next invoice rather than charging a separate invoice
for each change.

Returning to Starter is non-destructive. The soft three-member seat limit is
explained but does not remove or block members. Only over-limit API-token and
webhook categories require an owner/admin selection, and excess resources stay
stored for later recovery.

## Env gate

| Variable                     | Purpose                                                                  |
| ---------------------------- | ------------------------------------------------------------------------ |
| `STRIPE_SECRET_KEY`          | API key used for checkout, the Billing Portal, and seat-quantity updates |
| `STRIPE_WEBHOOK_SECRET`      | Signing secret of the webhook endpoint pointing at the background Worker |
| `STRIPE_PRICE_ID_TEAM`       | Monthly licensed per-seat Team price                                     |
| `STRIPE_PRICE_ID_ENTERPRISE` | Monthly operator-provisioned Enterprise price                            |

\| `STRIPE_PRICE_ID_TEAM_ANNUAL` | Optional yearly licensed per-seat Team price |
\| `STRIPE_PRICE_ID_ENTERPRISE_ANNUAL` | Optional yearly operator-provisioned Enterprise price |

All six are optional fields in `packages/env/src/server.ts`. Team is required
for complete self-serve Stripe configuration; Enterprise is required before an
operator can provision Enterprise. Unset, checkout and the portal answer
`provider_not_configured` (and the webhook route answers 503) while plan
display, seat usage, and entitlements stay fully functional; `syncSeats` is an
no-op. The adapter accepts one-month and one-year licensed per-unit prices and rejects other intervals and pricing models
instead of displaying inaccurate customer-facing prices.

## Queue topology

Seat sync uses `b2b-saas-starter-billing`, produced by the web worker and consumed
by the background worker. Membership changes enqueue best-effort work and never
await Stripe. Failed work retries with backoff; exhausted jobs produce durable
failure evidence and observable terminal outcomes through the billing dead-letter
consumer. Scheduled reconciliation recovers both exhausted jobs and publication
failures.

The repair target is 15 minutes while Stripe is available. An unresolved failure
beyond that target emits an alert signal through the existing observability
system. ADR 0060, `docs/adr/0060-durable-seat-based-billing.md`, records the
ordering, concurrency, and recovery decision.

## Evidence and recovery

Retain minimal event IDs, workspace and subscription IDs, processing outcomes,
timestamps, and sanitized errors for 90 days. No raw webhook payload is retained.
Keep unresolved failures until resolution, then start their 90-day clock.
Cleanup of expired billing evidence requires an approved retention policy for
the target database, backed by a successful preview and recovery evidence.
Events older than this evidence window still retrieve current Stripe state.

Operators can inspect failures and request an audited retry for one workspace.
Resolve ownership, price, or duplicate-subscription conflicts at the provider
before retrying; the application does not make destructive financial decisions.

## Billing Portal and webhook setup

Configure Stripe's Billing Portal to permit payment-method updates, invoice
history, and period-end cancellation/reactivation. Point a Stripe webhook
endpoint at `<background-worker>/webhooks/stripe` subscribed to
`checkout.session.completed`, `customer.subscription.created`,
`customer.subscription.updated`, and `customer.subscription.deleted`. The
handler matches Stripe's `t=/v1=` signature header scheme with HMAC-SHA256,
rejects timestamps older than five minutes, and returns non-2xx on processing
failure so Stripe schedules redelivery. The application verifies provider state
before changing access, preserving the grace and cancellation semantics above.
