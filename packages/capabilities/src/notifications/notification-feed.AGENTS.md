# Notification feed

The one place a Notification row is created (ADR 0061). Producers call `create` / `record` / `notifyUser`; the instant-email queue and the daily digest read from here.

`notification-email-eligibility.ts` is the shared read-time policy for those
two email callers. It owns current feed visibility, Notification Preferences,
Workspace suspension exceptions, and durable suppression sequencing; it does
not render or transport email, and EmailDelivery remains the claims/evidence
authority.

## Contracts

- `create` is keyed by `workspaceId`, since background producers hold an id. It persists the row, then enqueues one `NotificationEmailQueueMessage` per recipient whose channel resolves to `instant`; `userId: null` broadcasts.
- `notifyUser` is identity-keyed and inserts one row per workspace the user belongs to, but enqueues at most one email: the extra rows are copies of one event.
- Both email reads skip feed-only records and recheck workspace membership. Only the first copy of an account notice is eligible for instant email or digest. It remains eligible after the user leaves and never carries workspace details.
- `loadForEmail` and the digest skip a read row, so marking read in the app also stops its email.
- `countVisibleToUser` is the "my workspaces" count: one grouped query over the user's workspace ids, applying the same visibility as `list` for that user.
- `userId = NULL` rows are broadcasts; a `userId` restricts the row to that actor, and with no actor in context only broadcasts return (`visibleToActor`, shared by the reads and `markRead`).
- The enqueue never fails `create`: no binding means no enqueue, a rejection annotates the wide event.
- Recipients go out in batches of at most 100 (the Queues `sendBatch` limit), one `resolveForUsers` read per batch. A failed batch does not drop the others. Each batch runs through `bestEffort`: a failure sets `notificationEmailEnqueue: 'failed'` and `notificationEmailEnqueueReason` (`recipients_unavailable`, `preferences_unavailable` or `queue_rejected`; the last failing batch wins). The totals land once at the end: `notificationEmailRecipients` counts recipients whose instant email was not enqueued, `notificationEmailEnqueued` the messages sent.

## Pitfalls

- `markRead` sits under `notification:read`, the actor consuming their own feed; a `notification:write` action would mean changing `@b2b-saas-starter/authz`. `create` is ungated, its callers being trusted producers.
- `readAt` is on the shared row, so marking a broadcast read marks it workspace-wide and drops it from every member's digest. Per-actor read state would require a join table; client-side changes cannot correct this.

## Boundaries

- No address or body on the queue message, no email sent from here; the worker re-reads preferences at send time.
- No `workspaceId` parameter on `notifyUser`; it is for account-level notices.

> TODO(intent): severity field, per-actor read state, producers for tokens, role changes, plan changes.

- `prepareRecipient` prepares a targeted row for a conditional producer batch. Workspace exports supply the winning object key and requester predicate.
- `prepareWorkspaceOwners` prepares conditional notification statements for a producer-owned D1 batch. The optional condition is a SQL predicate for the insert's `WHERE`. The producer adds `writes` to its batch and runs `publish` after the batch commits; `publish` only sends email. Workspace suspension uses it so a failed notification insert cannot leave an unannounced state change.
