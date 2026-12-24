# @b2b-saas-starter/capabilities

Effect application layer: every business use case is a service here. Web server functions, the API worker, MCP tools, and background workers consume these services and never touch Drizzle directly.

Each capability is Schema + `Context.Service` class + one `LiveXxx` adapter over D1, composed in `layers.ts` by `makeLiveCapabilitiesLayer` (ADR 0044). `runtime.ts` builds that layer from a Worker env. Without a `DB` binding every query fails, so capabilities fail with `CapabilityUnavailable`.

## Contracts

Read the capability's adjacent `<capability>.AGENTS.md` before changing its contract.

| Context            | Capabilities                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| billing            | [`billing`](src/billing/AGENTS.md), [`resource-entitlements`](src/billing/resource-entitlements.AGENTS.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| developer-platform | [`api-token-registry`](src/developer-platform/api-token-registry.AGENTS.md), [`mcp-client-connections`](src/developer-platform/mcp-client-connections.AGENTS.md), [`webhook-endpoints`](src/developer-platform/webhook-endpoints.AGENTS.md), [`webhook-deliveries`](src/developer-platform/webhook-deliveries.AGENTS.md), [`webhook-delivery-admin`](src/developer-platform/webhook-delivery-admin.AGENTS.md), [`webhook-dispatch`](src/developer-platform/webhook-dispatch.AGENTS.md), [`webhook-publisher`](src/developer-platform/webhook-publisher.AGENTS.md), [`webhook-investigation-tasks`](src/developer-platform/webhook-investigation-tasks.AGENTS.md)                                                                                                                                                                                                                                       |
| exports            | [`workspace-export`](src/exports/workspace-export.AGENTS.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| governance         | [`account-lifecycle`](src/governance/account-lifecycle.AGENTS.md), [`account-preferences`](src/governance/account-preferences.AGENTS.md), [`audit-event-log`](src/governance/audit-event-log.AGENTS.md), [`platform-user-admin`](src/governance/platform-user-admin.AGENTS.md), [`strong-authentication`](src/governance/strong-authentication.AGENTS.md), [`turnstile-verification`](src/governance/turnstile-verification.AGENTS.md), [`workspace-invitations`](src/governance/workspace-invitations.AGENTS.md), [`workspace-lifecycle`](src/governance/workspace-lifecycle.AGENTS.md), [`workspace-suspension`](src/governance/workspace-suspension.AGENTS.md), [`workspace-membership`](src/governance/workspace-membership.AGENTS.md), [`workspace-onboarding`](src/governance/workspace-onboarding.AGENTS.md), [`workspace-sso-connections`](src/governance/workspace-sso-connections.AGENTS.md) |
| notifications      | [`notification-feed`](src/notifications/notification-feed.AGENTS.md), [`notification-preferences`](src/notifications/notification-preferences.AGENTS.md)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Operator monitoring reads are documented in [operational-health](src/governance/operational-health.AGENTS.md).
Retention policy, approval and cleanup changes use [retention](src/governance/retention.AGENTS.md).
Personal account archives use [personal-data-export](src/governance/personal-data-export.AGENTS.md).

Persistent conversation directory, admission and lifecycle changes use [assistant persistence](src/assistant/AGENTS.md).

## Shared contracts

- `workspace-context.ts` resolves slugs and refuses unknown workspaces and non-members identically.
- Request boundaries name their caller with one `WorkspaceCaller`: a user with an id, an API token, or the system. The resolved `WorkspaceContext` keeps that union (a `user` context carries its `Actor`, the others `actor: null`), so a user provenance without a user does not compile. `testWorkspaceContext` defaults to `system` when given no actor. Audit rows take `workspaceId`, `actorUserId` and `actorType` from `workspaceAuditAttribution(ctx)` in `governance/audit-event-log.ts`, never restated per write.
- `workspace-projections.ts` composes reads without its own adapters (ADR 0044). Each projection covers one permission; callers assemble and withhold segments spanning permissions.
- The Seed Workspace is plain data: `seed-identity.ts` (the demo identity and members, safe for browser code), `seed-fixture.ts` (the remaining rows) and `seed-statements.ts` (both as SQL). Databases load it only through `seedWorkspaceStatements`.
- Import identity types from `governance/workspace-identity.ts`.
- Plugin adapters use `governance/plugin-binding-failure.ts` to distinguish refused writes from unreachable storage.
- Transactional email claims and evidence belong to [email-delivery](src/email-delivery/AGENTS.md).

## Changes

Adding a capability:

Place new capabilities in the owning context. Keep one module until contract and adapter need separate consumers. Add an adjacent intent node and wire the adapter in `layers.ts`. Consumers use curated package exports, without barrels or re-export shims.

Mutating capabilities that write to D1 wrap the write in `governance/audited-mutation.ts` so mutation and audit row commit together. Contract cases (`<capability>.contract.ts`) are named lists of behavior that run from a `*.live.test.ts` suite.

Live suites run on a migrated local D1. A suite that owns its rows uses `TestDatabase` and `inWorkspace` from `testing/live-harness.ts`; a suite that needs the demo data uses `SeedWorkspaceDatabase` or `seedWorkspaceCapabilities(bindings?)` from `testing/seed-workspace.ts`.

## Boundaries

- Compose Effects in the caller environment; do not execute runtimes inside services or repositories. Named framework binding adapters follow [execution ownership](../../docs/agents/code-conventions.md#execution-ownership). Digest and HMAC helpers return Effects directly.

- No `slug` parameter on per-workspace methods. Depend on `WorkspaceContext` and read `ctx.workspace`. Identity-keyed methods (invitations by id, notification preferences, account lifecycle, platform user admin, SSO resolution, background feed writers) are the exception and take their key explicitly. So are the "my workspaces" counts, `WorkspaceMembership.countMembers(workspaceIds)` and `NotificationFeed.countVisibleToUser(userId, workspaceIds)`: they check no membership, so callers pass only workspace ids that `listWorkspacesForUser` returned for that user.
- No authorization inside a capability. `WorkspaceContext` proves membership; `requirePermission` at the route boundary decides permission. `verifyBearerToken` authenticates only.
- One adapter per capability: no in-memory implementation of a service that reads or writes D1. Rules that need no storage (transition tables, validators) stay in their own module, where the adapter and tests call them.
- No Drizzle row types on an `XxxInterface`. The schema struct is the wire contract.
- Do not replace a plugin-backed write (membership, invitations, lifecycle, user admin, account lifecycle, SSO) with a direct Drizzle write to gain atomicity with its audit row. The divergence is an accepted trade (ADR 0051); the direct write would skip plugin validation and hooks.

## Dependencies

- [`db`](../db/AGENTS.md): table shapes. [`authz`](../authz/AGENTS.md): `AuthorizationDenied`, `requirePermission`.
- [`ARCHITECTURE.md`](../../ARCHITECTURE.md#authorization-model): where capability calls are gated.

## Pitfalls

- Provider selection uses typed env bags and `select*Layer`, not Effect Config: invocation bindings activate optional providers (`runtime.ts`) and leave unconfigured ones inactive.
- Every Live D1 or queue failure surfaces as `CapabilityUnavailable` (503) via `orUnavailable` from `@b2b-saas-starter/failure/capability`, never as a defect.
- Table-view filters (audit, global deliveries, web tables) share `internal/table-filter.ts`: one operator vocabulary and its semantics, interpreted in memory there for web tables and in SQL by `internal/table-filter-query.ts` for capabilities. Callers use these, never their own operator switch.
- Paged list reads share `internal/keyset-cursor.ts` and the `Page<T>` shape (ADR 0057). Timestamped collections page newest-first on `(createdAt, id)`; untimestamped ones forward on `id`. Unpaged reads stay for the web app's own small pages.
- `auditedMutations(deps)` requires `RawD1` at layer construction; the mutations it returns carry no requirement. Every mutation gates its audit on the nominated write's change count and resolves `false` on zero matches. The audit immediately follows that write, before other statements can overwrite `changes()`. Compound mutations nominate `transition.writeIndex` when the first write is not decisive; dependent statements carry their own predicates.
- D1 rejects explicit `BEGIN`, so `db.transaction()` does not work. Atomicity is `batch()` only.
