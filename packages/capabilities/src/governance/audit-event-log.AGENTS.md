# Audit event log

Append-only audit stream. Add event and target names to `audit-event-taxonomy.ts` before using them.

- D1-writing capabilities use `auditedMutations`; `prepareRecord` builds an unexecuted insert for their batch. Both it and `record` decode `actorType` at the Live insert and refuse `CapabilityUnavailable('audit_actor_type_invalid')`: `audit_events.actor_type` has no CHECK constraint, and provenance is the part of a row a reader trusts most. Plugin-backed mutations use `recordCompletedMutationAudit` (or `recordCompletedAudit` for identity-keyed actions) after the plugin call so a completed action remains successful when its audit write fails; the helper logs and emits `audit_write_gap`.
- Workspace-scoped rows take `workspaceId`, `actorUserId` and `actorType` from `workspaceAuditAttribution(ctx)`, never restated per write.
- For `billing.sync_retry_requested`, supply the stable operator request ID and workspace ID. The audit insert deduplicates queue redeliveries by that pair and leaves the original evidence intact.
- Projected actor values are display names from the `user` join, or `system` for an unattributed row, never raw IDs.
- Workspace reads trust the caller's authenticated `WorkspaceContext`. Global reads include system events and require the System Admin boundary.
- Keep metadata off unsanitized wire projections; it may contain IPs, scopes, and personal data.
- Cursor decode failure returns an empty page. The default page size must not truncate an explicitly requested page.
- `AuditView` filters speak the shared table-filter vocabulary: `internal/table-filter.ts` interprets them in memory for web tables and `internal/table-filter-query.ts` in SQL for this capability. A `createdAt` day arrives as the instant range `value`..`endValue`. Change filter semantics there, never per caller.
