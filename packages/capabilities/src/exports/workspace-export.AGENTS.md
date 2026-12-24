# Workspace exports

Workspace export (ADR 0055): an owner requests an archive, the background consumer writes gzipped JSON to R2, and the API worker serves signed downloads.

- `workspace-export.ts` is the transition owner module (ADR 0077): it declares the `pending → ready | failed` set (settled exports refuse everything), the status a request births, the settled set retention composes from, and `isWorkspaceExportDownloadable`'s ready gate. The generation worker's status writes, the adapter's pending matches, and signed-link gating route through it; its doc comment names the `workspace_exports_retention_idx` / `workspace_exports_secret_expiry_idx` CASE expressions and `workspace_exports_recovery_idx` that mirror the sets in SQL.

Forks can delete this feature. Mark its lines in shared files as [code conventions](../../../../docs/agents/code-conventions.md#removable-features) describe.

## Contracts

- `WorkspaceExportGeneration` owns queued generation: suspension re-check,
  context resolution, snapshot collection, archive construction, workspace
  identity matching, completion, and terminal failure settlement. The queue
  adapter only decodes the message, selects the trusted context resolver,
  annotates the wide event, and turns a retry disposition into platform
  scheduling.
- `request` batches the `pending` row with `workspace.export_requested`, then enqueues, and answers the `pending` projection. An enqueue failure marks the row `failed` (`enqueue_failed`); unconfigured fails `CapabilityUnavailable('not_configured')`.
- Settling an export as failed is audited `workspace.export_failed` and batched with the transition, so an operator sees why a pending export stopped.
- `issueDownloadLink` requires an explicit session or API Token recipient and returns a path and expiry, never an origin. TTL is 15 minutes, capped at the artifact's horizon. Human links sign the user, session and Workspace slug with the artifact identity. Issuance boundaries check recent authentication and download permission.
- The API download boundary rechecks human session freshness and current Workspace membership/permission. `openDownload` verifies the complete signature, expiry and `isWorkspaceExportDownloadable`, then audits the signed recipient. Refusals answer 404 before artifact storage is read.

`workspace-export.contract.ts` holds the lifecycle cases; `workspace-export.live.test.ts` runs them and covers the artifact half.

## Pitfalls

- `WORKSPACE_EXPORT_RETENTION_DAYS` and the R2 lifecycle rule in `infra/bindings.ts` must stay equal, as `export-consumer.test.ts` asserts.
- `downloadSecret` is 32 random bytes per export, so the workers share only the D1 row and a leaked link buys one artifact. `workspace-export-archive.ts` stays pure, so one snapshot always yields the same bytes.
- The snapshot comes from the capability services, so an export cannot show a field the UI hides: tokens are metadata only, endpoints carry no signing secret, audit events no `metadata`, notifications only broadcasts (the consumer runs with `actor: null`).

## Boundaries

- No snapshot built from Drizzle rows, and no API worker origin inside the capability.
- No skipping `isWorkspaceExportDownloadable` on verify because issue checked; the row can expire between them.
- Queue execution rechecks the current workspace suspension and matches `(exportId, workspaceId, status = pending)` before writing an artifact. A stale or cross-workspace message cannot complete a row; the adapter checks pending before the bucket write so a duplicate ready message cannot overwrite an artifact.
- A transient snapshot, archive, or completion failure returns a retry
  disposition while attempts remain. On the final attempt the generation
  workflow marks the pending row failed; if that settlement write is itself
  unavailable, the typed failure remains visible so the queue retries and the
  row honestly remains pending.
