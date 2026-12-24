# Workspace suspension

Workspace suspension stops product access while preserving membership, credentials, and billing state. This identity-keyed service is shared by web, REST, MCP, authentication, and background consumers.

- `workspace-suspension.ts` is the transition owner module (ADR 0077): it declares the `active ↔ suspended` set — a same-status request is refused, and the adapter answers that refusal with silence (no write, audit, or notice) — plus `isSuspendedWorkspace` and the shared audit/explanation helpers. Its doc comment names the `assistant_workspace_suspension` trigger and the column's `active` default that mirror the set in SQL.
- `transition` verifies the current System Admin role and rejects impersonation. Both actions require an internal reason; suspension also requires a customer explanation. Same-state requests produce no audit or notice.
- `transition` batches the state change, audit, and prepared notification rows through `auditedMutations`' transition mode, gated on a transition-id predicate; a loser reads the winner's projection back. A notice persistence failure rolls back the transition. Internal reasons remain on the workspace row and never enter public schemas, audits, or notifications.
- `requireAllowed` applies suspension policy after normal membership and RBAC checks. Recovery operation names do not confer permission. Owner-only SSO repair, permitted credential metadata/revocation, billing recovery, and security cleanup remain available.
- Product requests recheck current state; do not cache suspension in a session, API token, or MCP grant. Outsider workspace resolution must still return not found.
- Unknown workspace IDs are denied. `list` orders by `(name, id)` under SQLite's BINARY collation, since the operator console renders it as-is.
- Lifecycle removal and exports enforce the policy inside their capabilities too. Signed download links recheck state. Account deletion must not delete a suspended sole-member workspace indirectly.
- Background consumers check at execution. Suppressed ordinary work is acknowledged or marked skipped, so reactivation cannot replay it. Billing, security, lifecycle notices, and cleanup continue.

`workspace-suspension.live.test.ts` runs the adjacent contract cases. HTTP and mounted web guards have separate boundary tests. Operator policy is in [workspace suspension](../../../../docs/workspace-suspension.md).
