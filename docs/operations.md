# Recovery and production monitoring

An operator owns recovery decisions. Alerts never restore a database or roll
production code back automatically. The shared D1 database serves every
Workspace, so recovery closes and restores the whole application. Selective
Workspace recovery is outside this procedure.

## Production approval

Use paid Cloudflare for customer deployments. Complete an isolated restore drill
before first production use, quarterly, and after material recovery changes.
Keep the signed drill evidence outside the production Cloudflare account.
Enable destructive scheduled cleanup only after the drill passes.

| Incident                                                        | Recovery target from operator start | Maximum lost writes target |
| --------------------------------------------------------------- | ----------------------------------- | -------------------------- |
| Bad writes or migration, valid Time Travel point available      | 1 hour                              | 15 minutes                 |
| Database deletion or account loss, independent backup available | 4 hours                             | 24 hours                   |

These are drill targets at the deployment's tested size. They are not an SLA.
Record the last valid recovery point, actual lost-write interval, and elapsed
recovery time. A corruption discovered late may require an older point and
miss the target; report that explicitly.

D1 [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)
restores a database in place. It cannot clone production into an isolated
copy. Exercise Time Travel on a database created specifically for the drill.
An account-loss drill restores an independent encrypted SQL backup into a new
isolated database.

## Operator configuration

Assign a primary operator and backup operator. Record their email destinations,
Cloudflare account/Worker/environment, notification destinations, independent
availability and heartbeat monitors, and the
secret-manager locations below in the deployment's private operations record.
Do not commit secrets or customer backup contents.

Use [configure-cloudflare-monitoring](../.agents/skills/configure-cloudflare-monitoring/SKILL.md)
for initial alert/dashboard setup, drift reconciliation and scenario verification.
Record provider resource IDs and read-back settings so a rerun updates the same
resources. Retain independent availability and heartbeat monitors.

Keep these recoverable outside the production Cloudflare account:

- Git revision, lockfile, migration history, deployment instructions and Alchemy
  state recovery procedure. Preserve the deployed revision even after refactors.
- DNS and domain registrar access, Cloudflare account recovery, and permission
  to provision D1, Workers, Queues, R2 and email in a replacement account.
- Worker secrets, auth key history needed to read encrypted fields, Stripe and
  OAuth credentials, sender-domain configuration, callback URLs and signing keys.
- Independent backup bucket endpoint, bucket/prefix, credentials, encryption
  key and key-recovery instructions. Keep the decryption key separate from the
  backup bucket and production account.
- Independent deletion and credential-revocation evidence, including any known
  periods when evidence writes failed.
- Cloudflare Issues configuration, alert routing, external monitor inventory and approved budget.

Restore credentials into the isolated environment using its own URLs and keys.
Do not enable live Stripe writes, email delivery or customer webhooks in a drill.
If account loss requires new resource IDs, provision a new stage and bind the
restored database explicitly. Verify every binding and callback before traffic
moves. Recovering SQL alone does not rebuild the service.

For backup configuration and executable restore commands, see
[D1 backup and recovery](backup-recovery.md).

### Operator runbooks

These runbooks describe the minimum operator actions and records. Keep contacts,
contracts, escalation routes, and review schedules as deployment inputs in the
private operations record. They are not a governance application or a library of
evidence templates.

#### Incident response

The on-call operator starts this procedure when an alert, report, or suspected
security event could affect availability, confidentiality, integrity, or
credential safety. Start promptly, even when facts are incomplete.

1. Declare the incident, assign an incident lead, preserve relevant logs and
   provider records, and restrict discussion to the incident's access group.
2. Establish what happened, when it may have started, which deployment,
   Workspace or provider is involved, and whether containment is needed. Use
   [monitoring](monitoring.md), [recovery](backup-recovery.md), and the
   [retention policy](retention.md) to preserve the right evidence.
3. Contain the affected path. Pause risky jobs or deployments, revoke or reset
   exposed credentials, and keep access closed when its validity is uncertain.
4. Assess impact and notification duties with qualified legal advice. Identify
   the applicable role, jurisdictions, affected people or organizations,
   processor/controller relationships, and any required regulator or individual
   communications. Do not choose a blanket deadline or recipient list before
   that assessment. The [EDPB personal-data breach guidance](https://www.edpb.europa.eu/topics/security-data-breaches/personal-data-breaches_en)
   and its [SME guide](https://www.edpb.europa.eu/sme/assess-the-risks/data-breaches_en)
   are discovery links, not legal advice.
5. Recover or remediate using the applicable procedure. Reconcile external
   provider state, verify fresh access and denied old credentials, and reopen
   traffic only after the incident lead records the decision.
6. Record follow-up actions, owners, and due dates chosen by the operator.

The minimum restricted record is the incident ID, UTC discovery and decision
times, attributable actors, affected scope, evidence references, containment and
recovery actions, legal-advice reference, notification decision, and closure
approval. Do not copy secrets, customer payloads, or raw provider responses.

Worked record, hypothetical, 2026-09-09 UTC:

- `INC-2026-0909-01` was discovered at 09:10 by on-call operator A-17 from
  request-log reference `[evidence: request-log-2026-0909]`.
- At 09:18, security operator B-04 revoked the token and paused the integration.
  At 09:24, the API boundary denied a test request; review telemetry reference
  `[evidence: access-review-2026-0909]` found no later accepted use, while the
  record retained uncertainty about earlier activity.
- At 09:40, privacy adviser C-09 assessed the available facts and legal duties.
  At 09:48, incident lead A-17 recorded the notification decision as pending,
  because the available evidence did not resolve whether earlier activity
  affected personal data; C-09's advice reference is
  `[evidence: legal-advice-2026-0909]`.
- At 10:05, A-17 recorded that closure was not approved. C-09 and A-17 will
  reassess notification duties at 14:00 UTC on 2026-09-09 or sooner if new facts
  appear. B-04 owns a review of the integration's credential owner, due
  2026-09-12.

#### Access review

The security or platform operator performs this review before customer use, after
a privileged-role change or incident, and on the deployment's chosen recurring
schedule. The operator records that schedule and the systems in scope privately.

1. Export or inspect current privileged access for Cloudflare, GitHub Actions,
   monitoring, backup and evidence stores, identity providers, billing, and other
   enabled vendors. Include application System Admins, Workspace owners, admins,
   and members, API tokens, MCP grants, break-glass accounts, service tokens,
   and recovery contacts.
2. For human accounts, confirm an attributable owner, current need, least
   privilege, strong authentication, and an independent recovery path. For API
   tokens and MCP grants, confirm an attributable owner, permitted scope,
   expiry or rotation, revocation state, and last-use evidence. Do not treat
   human MFA as evidence for a token or grant.
3. Remove stale users, unused tokens, excess roles, and unneeded vendor access.
   Rotate credentials when ownership or exposure is uncertain. Test the intended
   human and machine access after the change.
4. Reconcile the result with [strong authentication](strong-authentication.md),
   [recovery custody](#operator-configuration), and the enabled rows in the
   [provider register](security-checklist.md#provider-and-region-register).

Keep a dated, attributable, access-controlled record containing the reviewer,
review time, systems and accounts covered, removals or exceptions, verification
result, and next review date. Store the record with the deployment's restricted
operations evidence. This record shows that a review happened; it does not prove
that access was continuously effective between reviews.

### Independent security evidence store

Production web and API Workers can use `SECURITY_EVIDENCE_URL` and the
`SECURITY_EVIDENCE_TOKEN` secret. When configured, the URL must be an HTTPS service whose data,
credentials, and recovery path are outside the production Cloudflare account.
The Workers send `POST` requests with `Authorization: Bearer <token>` and
`Content-Type: application/json`. The service must append the record
durably before returning a 2xx response. It must treat duplicate record IDs
idempotently, returning 2xx without overwriting or deleting an earlier record,
and retain records for at least the full age of the oldest backup that an
operator may restore. Restrict the token to append-only access; use a separate
operator credential for export.

Each request body has this shape:

```json
{
  "id": "sec_...",
  "kind": "api_token_revoked",
  "subjectId": "tok_...",
  "workspaceId": "wrk_...",
  "occurredAt": "2026-09-07T12:10:00.000Z"
}
```

`kind` is one of `account_deleted`, `account_banned`, `system_role_changed`, `workspace_deleted`,
`workspace_access_removed`, `api_token_revoked`, `oauth_grant_revoked`,
`sessions_revoked`, `credential_changed`, or `assistant_conversation_deleted`. Conversation deletion records also include `creatorUserId` and `workspaceId`, which preserve the immutable object address even if the directory entry is absent from the restored database. A workspace role change uses
`workspace_access_removed`: after a restore, the sanitizer removes that
membership for operator review so an older admin or owner role cannot reopen.
This applies to workspace role changes through both workspace administration and
System Admin operations. Completed System Admin bans emit `account_banned`,
including bans through Better Auth's `/admin/ban-user` endpoint.
`/admin/set-role` emits `system_role_changed` for the target account, which the
sanitizer resets to the plain `user` system role.

Replay is conservative. A later unban or promotion never cancels a restriction
in the recovery interval. Operators must review removed memberships, system-role
changes, and bans before restoring access. Every recovery ban clears `banExpires`,
including credential-reset and evidence-gap bans, so a restored expiry cannot
silently lift it. The `PlatformUserAdmin` capability records evidence immediately
after its binding succeeds, before member readback or the application audit write.
The IDs are references only. Do not store passwords, tokens, email bodies, or
provider payloads.

Export the recovery interval as one JSON bundle. `coverageStart` must be at or
before the selected restore point, and `coverageEnd` must be at or after the
time maintenance stopped writes:

```json
{
  "version": 1,
  "coverageStart": "2026-09-07T12:00:00.000Z",
  "coverageEnd": "2026-09-07T12:15:00.000Z",
  "gaps": [],
  "records": [
    {
      "id": "sec_...",
      "kind": "workspace_access_removed",
      "subjectId": "usr_...",
      "workspaceId": "wrk_...",
      "occurredAt": "2026-09-07T12:10:00.000Z"
    }
  ]
}
```

The evidence write has a three-second timeout and never rolls back the live
security mutation. Any failed append emits `security_evidence_gap` through the
Cloudflare error-log path with the evidence ID, kind, subject reference, Workspace
reference, service, and environment. Investigate every event. If the mutation
can be reconstructed, append its record and document the gap as resolved before
export. Otherwise include the sanitized reference in `gaps`; the recovery
sanitizer then revokes every API token, removes account credentials and passkeys,
and bans restored users pending verification. Keep maintenance enabled until an
operator has reset or verified the affected access and resolved the corresponding incident.

An application audit write that follows a completed plugin or provider action
uses the same bounded gap procedure. It emits `audit_write_gap` with the
operation, capability, and sanitized subject or Workspace references while the
caller receives the completed action result. Inspect the provider or plugin
state and the request or trace record, then append a corrected audit event only
when those sources establish the action. If they do not, record the uncertainty
and apply the security restriction or credential reset required for the action;
do not claim that the audit table can reconstruct it.

## Choose the recovery action

| Finding                                                   | Operator action                                                                      | Required evidence before reopening                                                           |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Bad code, current schema compatible with previous version | Roll back all affected Worker versions                                               | Previous version passes restored-schema and sign-in checks; bindings and secrets still match |
| Schema defect with intact data                            | Apply a reviewed forward migration                                                   | Rehearsed repair, row/invariant checks, migration history and application smoke pass         |
| Corrupt writes or irreversible migration                  | Restore a known D1 point, then repair security and external state                    | Restore point predates defect, lost-write interval accepted, reopening checklist complete    |
| Deleted database or lost account                          | Rebuild from independent encrypted SQL backup and separately recovered configuration | Data integrity, configuration, sign-in and provider reconciliation verified                  |

Do not run `alchemy deploy` at an old revision as a shortcut for code rollback:
it can mutate infrastructure and apply migrations. Record current Worker version
IDs and use the Cloudflare Worker version rollback controls for each affected
Worker after reviewing schema and binding compatibility. A code rollback does
not revert D1, queued messages, R2 objects, Stripe operations or sent email.
Reconcile Alchemy state with the chosen code before the next ordinary deploy.

For customer deployments, retain migration history and use forward migrations.
The starter’s baseline compares creation-only SQL with stored definitions. It leaves mixed migrations pending and cannot establish data equivalence for a customer database. Never destroy/reseed to
repair that mismatch. Rehearse a targeted migration against an isolated copy.

## Close the system before restoring

1. Declare the incident and stop automatic deployments. Record UTC start,
   operator, account ID, stage, database ID, current Worker versions and
   selected recovery point in the independent incident record.
2. Enable system-wide maintenance on web, API and background Workers. Verify
   customer requests, auth routes, inbound provider callbacks and business
   scheduled work cannot write. Pause queue delivery at the provider too; retries
   alone consume retention and retry budgets. Allow active invocations to drain.
3. Record queue names, pending counts, oldest-message age and retention deadlines.
   Record the current database bookmark and preserve forensic evidence when
   available. Do not rely on an export of corrupt data as the only backup.
4. Confirm the exact account and database target before any destructive command.
   Drills must use dedicated isolated targets with synthetic data. A production
   incident requires an operator's explicit production-target confirmation.

## Verify and reopen

Keep maintenance enabled until every step has evidence and an operator signs off.

1. Verify SQL integrity, foreign keys, expected users, Workspaces, memberships,
   role assignments and application records. Compare known fixture values and
   counts to evidence captured at the recovery point. Record the schema revision.
2. Invalidate restored sessions and OAuth grants. Replay independently retained
   deletion and revocation evidence. Revoke API credentials whose continued
   validity cannot be proved. Missing evidence is a reason to keep affected
   access closed, not to assume that restored credentials are valid.
3. A live revocation must succeed even if the independent evidence store is down.
   Resolve the resulting evidence gap before reopening a restore across it.
   If evidence cannot be recovered, revoke/reset the affected credentials and
   remove uncertain access. Never recover old password-reset links or OTPs.
4. Quarantine uncertain email and webhook jobs. Provider queues were not rewound
   with D1. Remove or hold pre-restore messages before resuming consumers so
   they cannot recreate outgoing actions. Users initiate fresh auth and invitation
   resends. Operators review and explicitly replay suitable webhooks.
5. Treat Stripe as current financial authority. Inspect each affected Workspace
   through `pnpm run billing:operator -- inspect --workspace <id>`, reconcile
   current subscriptions and billable membership, and resolve conflicts using
   [billing operations](billing-operator-runbook.md). Do not replay old charges,
   refunds, cancellations or checkout creation blindly.
6. Invalidate existing Workspace export links and mark stale export jobs for
   regeneration. Export archives in R2 are disposable and are not system backups.
   D1 recovery cannot remove copies already downloaded or rewind R2 state.
7. Verify sign-in with fresh credentials and confirm old sessions, OAuth tokens
   and revoked API Tokens fail. Check a permitted Workspace action and a denied
   cross-Workspace action. In a drill, use synthetic identities only.
8. Reopen customer requests under operator observation, then resume reviewed
   queue work and scheduled jobs. Verify readiness, provider reconciliation and
   alert recovery notifications. Record finish time and measured lost writes.

A recovery point does not undo messages already delivered, webhook side effects,
Stripe state, external identity changes or deleted access. Keep an incident list
of these differences and the operator's resolution for each.

## Alert ownership and response

Configure Cloudflare Issues automations to a verified operator destination.
Notification delivery must be independent of the application's transactional
email provider. Issues shares Cloudflare's failure domain, so retain independent
availability and heartbeat monitors outside that account. Configure and test
incident opening and recovery notifications in the chosen monitor; enabling
Issues alone does not supply these policies. Group repeated events by
service, environment and failure kind, preserving request/job/provider IDs as
evidence rather than incident keys. A missing check-in or deactivated monitor
is not a healthy result.

| Condition                   | Initial policy                                                        | Evidence and first action                                                                                                     |
| --------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Web/API readiness           | Failure continuously for 5 minutes                                    | URL, dependency result, release, first/last failure; inspect bindings/D1, then evaluate code rollback                         |
| Worker server errors        | More than 5% in 5 minutes, at least 20 requests                       | Numerator, denominator, service, release, trace IDs; identify failing route and dependency                                    |
| Billing synchronization     | Unresolved for 15 minutes                                             | Workspace, provider event and reconciliation outcome; inspect current Stripe state and use audited recovery                   |
| Queue backlog               | Oldest pending work exceeds the deployment's agreed processing budget | Queue name, age, count, retry/DLQ counts; inspect consumer and provider health before resuming                                |
| Exhausted background work   | Any terminal exhausted job                                            | Job/delivery ID, queue, attempts, sanitized cause; repair cause, then review explicit retry                                   |
| Scheduled work              | Failed, missed or timed-out completion                                | Monitor slug, scheduled time, check-in ID; inspect invocation and overlapping executions                                      |
| Nightly backup              | Failed run or no successful backup in 26 hours                        | Object key, completion time, encrypted object verification, export duration; repair credentials/store and run backup          |
| Systemic email failures     | Repeated transport or event-consumer failures                         | Purpose, sanitized outcome, provider/message IDs; inspect sender/provider and event subscription                              |
| Recovery evidence gap       | Any failed independent security-record write                          | Mutation category, safe identity reference, time; preserve live revocation and resolve recovery evidence                      |
| Completed action audit gap  | Any `audit_write_gap` signal after a plugin or provider mutation      | Operation, capability, safe identity reference and trace; inspect authoritative external state, repair or restrict access     |
| SSO enforcement unavailable | Any `sso_enforcement_unavailable` signal                              | Capability, reason and trace; restore the SSO connection lookup, since require-SSO domains accept passwords until it succeeds |

Individual recipient bounces remain delivery diagnostics. They should not page
operators as systemic email outages. Never attach raw email bodies, tokens,
secret links, payment details or raw provider payloads to alerts.

See [monitor configuration](monitoring.md) for runtime event names,
cron slugs, initial thresholds and provider setup gaps.

## External monitors and budget

[Monitoring configuration](monitoring.md) owns the uptime, heartbeat, operational signal, and
queue monitor inventory. Record the deployment's current provider quote and
approved budget privately. Verify active monitors and failure/recovery routing
after adding jobs or changing the budget; enabling telemetry collection alone configures neither.

## Drill evidence

The [2026-09-07 synthetic drill](operations/2026-09-07-isolated-drill.md) records
partial implementation evidence and outstanding provider checks.

Use the [drill record](operations/drill-record.md) to capture results for both
recovery paths and every alert. Keep the completed record outside the production
Cloudflare account.

For each recovery path, capture known data before the fault, fault time,
recovery point, restore start/end, security cleanup, fresh sign-in and denied old
credentials, external-state review and controlled reopening. Record whether each
target passed. Measure the D1 export blocking interval at the tested size; the
budget is 60 seconds. A missed budget blocks production approval until the
backup approach is revised and retested.

Exercise each alert with a controlled failure and recovery in isolation. Capture
both delivered notifications and their UTC timestamps. Include a five-minute
readiness outage, at least twenty requests with a server-error ratio above 5%,
15-minute unresolved billing synchronization, queue backlog/exhaustion, failed
and missed scheduled jobs, failed and stale backups, systemic email/event
processing failure and independent security-store failure. Restore each
component and prove recovery notification delivery and incident deduplication.
During the email failure, operator notifications must still arrive.

Local tests can prove policy decisions and safety guards. They cannot establish
D1 Time Travel performance, independent account/key recovery, remote queue
behavior or notification delivery. Do not mark those checks passed without a
live isolated drill and its evidence.

## Private Assistant Conversation recovery

D1 holds the conversation directory, deletion fences, admission reservations and
personal archive manifests. The conversation Durable Object holds its transcript
and replay state. A D1 SQL backup does not contain that object storage. Record
which conversation storage was recovered alongside the selected D1 restore point;
unrecovered transcripts remain unavailable and must never be regenerated as recovery.

Keep dispatch and background generation closed while applying `recovery-security.ts`.
It removes retained session authority and cached personal archives, releases old
reservations, and reconstructs conversation tombstones from independent deletion
evidence. Account and Workspace deletion triggers preserve their object cleanup
addresses before removing parent rows. Apply this sanitation before allowing a
restored object to serve content. Every object access still requires current D1
identity, policy revision and membership; restored session snapshots grant nothing.

The minute background tick retries fenced object deletion independently of the
retention approval gate. Its `assistant_cleanup` event reports cleaned conversations
and expired reservations, with a failed-conversation count when cleanup is incomplete.
Inspect pending D1 cleanup rows to locate repeated failures. Keep a tombstone after cleanup so a stale object address cannot recreate
content. A restored active answer becomes Interrupted and requires explicit Retry.
