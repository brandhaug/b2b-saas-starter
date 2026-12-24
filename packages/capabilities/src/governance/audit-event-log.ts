import { type UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { type JsonObject } from '@b2b-saas-starter/db/schema/json'
import { type AuditActorTypeValue } from '@b2b-saas-starter/db/enums'
import { type SQL } from 'drizzle-orm'
import { type BatchStatement } from '@b2b-saas-starter/db/service'
import { Context, Effect, References, Schema } from 'effect'
import { currentTraceId } from '@b2b-saas-starter/logger'

import { type AuditEventMetadata } from './audit-event-metadata.ts'

import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type Page } from '../internal/keyset-cursor.ts'
import { type AuditEventType, type AuditTargetType } from './audit-event-taxonomy.ts'
import {
  WorkspaceContext,
  type WorkspaceContextInterface
} from '../workspace-context.ts'
import { captureMonitoringSignal } from '@b2b-saas-starter/logger/providers'
import { type AuditView } from './audit-event-view.ts'
export { AuditView, AuditViewField, defaultAuditView } from './audit-event-view.ts'
export type { AuditViewFilter, AuditViewSort } from './audit-event-view.ts'

export const AuditEvent = Schema.Struct({
  id: Schema.String,
  eventType: Schema.String,
  targetType: Schema.String,
  targetId: Schema.NullOr(Schema.String),
  actor: Schema.String,
  // Lenient like `eventType`: the read never breaks on a row the taxonomy
  // has not met, and the UI's label map prettifies the unknown.
  actorType: Schema.String,
  createdAt: Schema.String
})
export type AuditEvent = typeof AuditEvent.Type

export type AuditEventDetail = AuditEvent & {
  readonly actorUserId: UserId | null
  readonly metadata: AuditEventMetadata
}

/** Optional server-side filters and paging for the per-workspace read. */
export type ListAuditEventsInput = {
  /** Only events whose `actorUserId` matches. */
  readonly actorUserId?: UserId
  /** Only events of this event type (exact match). */
  readonly eventType?: string
  /** ISO timestamp lower bound, inclusive. */
  readonly since?: string
  /** ISO timestamp upper bound, inclusive. */
  readonly until?: string
  /**
   * Opaque keyset cursor from a previous page's `nextCursor`. An
   * undecodable cursor addresses no position and yields an empty page.
   * `| undefined` mirrors `ListPageInput` so the REST/MCP page input can be
   * passed through unchanged.
   */
  readonly cursor?: string | undefined
  /**
   * Page size, clamped to the shared list ceiling (200). Absent means the
   * audit page's own default below — the web app's audit trail keeps its
   * documented page size while the REST contract's `limit` reaches here
   * verbatim.
   */
  readonly limit?: number | undefined
  readonly view?: AuditView | undefined
}

/**
 * The per-workspace page size the audit read serves when the caller names
 * none: exactly 100 events, keyed on `(createdAt DESC, id DESC)`. The web
 * app's audit page rides this default; a caller-supplied `limit` (the REST
 * contract's query parameter) may narrow it but never exceeds the shared
 * list ceiling — see `internal/keyset-cursor.ts`.
 */
export const AUDIT_EVENT_PAGE_SIZE = 100

/** The attribution columns every workspace-scoped audit row carries. */
export type AuditAttribution = {
  readonly workspaceId: WorkspaceId
  readonly actorUserId: UserId | null
  readonly actorType: AuditActorTypeValue
}

/**
 * Derives an audit row's attribution from the request context: its workspace,
 * the resolved user (if any) and the caller's provenance. A new attribution
 * column changes this function, not every audited write.
 */
export function workspaceAuditAttribution(
  ctx: WorkspaceContextInterface
): AuditAttribution {
  return {
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.actor?.userId ?? null,
    actorType: ctx.actorType
  }
}

export type RecordAuditEventInput = {
  readonly workspaceId?: WorkspaceId | null
  readonly actorUserId?: UserId | null
  /**
   * Who the actor was: a session user, the platform, or a bearer API token.
   * Required invocation provenance, independent of the event's taxonomy.
   */
  readonly actorType: AuditActorTypeValue
  /**
   * From the taxonomy module — the write boundary is where the vocabulary is
   * enforced. The read path stays a lenient `Schema.String`.
   */
  readonly eventType: AuditEventType
  readonly targetType: AuditTargetType
  readonly targetId?: string | null
  /**
   * Per-event-type detail (token name + scopes, webhook url + events, delivery
   * attempts). Heterogeneous by design, but JSON — it is stored verbatim in the
   * `audit_events.metadata` JSON column.
   */
  readonly metadata?: JsonObject
}

export type AuditEventLogInterface = {
  readonly get: (
    id: string
  ) => Effect.Effect<AuditEventDetail | null, CapabilityUnavailable, WorkspaceContext>
  readonly list: (
    input?: ListAuditEventsInput
  ) => Effect.Effect<Page<AuditEvent>, CapabilityUnavailable, WorkspaceContext>
  /**
   * Every workspace's events, newest first on `(createdAt, id)` and capped at
   * {@link AUDIT_EVENT_PAGE_SIZE} rows: `/admin`'s unpaged cross-workspace
   * read.
   */
  readonly listGlobal: Effect.Effect<ReadonlyArray<AuditEvent>, CapabilityUnavailable>
  readonly record: (
    input: RecordAuditEventInput
  ) => Effect.Effect<void, CapabilityUnavailable>
  /**
   * Builds the audit insert statement (id + timestamp owned here) without
   * executing it, so mutating capabilities can run it atomically alongside
   * their own write via `batch` from `@b2b-saas-starter/db`. Effectful because
   * the id and `createdAt` are read from `Clock`, not from the ambient wall
   * clock — yield it, then pass the statement to `batch`.
   *
   * Fails `CapabilityUnavailable` rather than resolving a statement the batch
   * would happily commit: see {@link AUDIT_ACTOR_TYPE_INVALID}.
   */
  readonly prepareRecord: (
    input: RecordAuditEventInput,
    condition?: SQL
  ) => Effect.Effect<BatchStatement, CapabilityUnavailable>
}

/**
 * The Live insert refuses an actor type the taxonomy does not name.
 *
 * `audit_events.actor_type` has no CHECK constraint, and provenance is the
 * part of an audit row a reader trusts most: who did this. TypeScript keeps
 * every in-repo caller honest, but the insert is the last boundary before a
 * value becomes evidence, and an untyped caller (a decoded payload, a
 * `satisfies`-less object from a future consumer) must not be able to write
 * one. A refusal, not a defect: the mutation the audit row belongs to is
 * still to come, and the caller can see a 503 and retry.
 */
export const AUDIT_ACTOR_TYPE_INVALID = 'audit_actor_type_invalid'

export class AuditEventLog extends Context.Service<
  AuditEventLog,
  AuditEventLogInterface
>()('@b2b-saas-starter/capabilities/AuditEventLog') {}

/**
 * Records an event against the workspace in context, attributed to the actor
 * in context. The plugin-backed mutations (`WorkspaceMembership`,
 * `WorkspaceInvitations`, `WorkspaceLifecycle.rename`) all end the same way —
 * call the binding, read the row back, audit it — and this is that last step,
 * reading `workspaceId`, `actorUserId`, and the caller's actor type off
 * `WorkspaceContext` instead of having each call site restate them.
 *
 * The audit row is deliberately NOT atomic with the write it follows, and it
 * cannot be: D1 rejects an explicit BEGIN, and a plugin write that happens over
 * HTTP cannot join a `batch()`. A crash between the two leaves the mutation
 * without its audit row. Accepted and recorded (ADR 0051), not an oversight —
 * capabilities that write to D1 themselves use `auditedMutations`
 * (`audited-mutation.ts`), which commits both in one batch.
 */
export function recordInWorkspace(
  audit: AuditEventLogInterface,
  event: Omit<RecordAuditEventInput, 'workspaceId' | 'actorUserId' | 'actorType'>
): Effect.Effect<void, CapabilityUnavailable, WorkspaceContext> {
  return Effect.gen(function* () {
    const ctx = yield* WorkspaceContext
    yield* audit.record({
      ...event,
      ...workspaceAuditAttribution(ctx)
    })
  })
}

/**
 * Record evidence after a mutation whose authoritative write already finished.
 * Plugin and provider writes cannot join the D1 audit batch, so an audit outage
 * must remain visible without making a completed action look unsuccessful.
 */
export function recordCompletedAudit(
  audit: AuditEventLogInterface,
  input: RecordAuditEventInput,
  operation: string
): Effect.Effect<void, never> {
  return audit.record(input).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const annotations = yield* References.CurrentLogAnnotations
        const traceId = yield* currentTraceId
        yield* Effect.tryPromise({
          try: () =>
            captureMonitoringSignal(
              'audit_write_gap',
              {
                operation,
                capability: error.capability,
                reason: error.reason,
                eventType: input.eventType,
                targetId: input.targetId ?? undefined,
                subjectId: input.actorUserId ?? undefined,
                workspaceId: input.workspaceId ?? undefined
              },
              { ...annotations, traceId }
            ),
          catch: () => 'audit_gap_monitoring_unavailable'
        }).pipe(Effect.ignore)
      })
    )
  )
}

/**
 * Record evidence after a mutation whose authoritative write already finished.
 * Plugin and provider writes cannot join the D1 audit batch, so an audit outage
 * must remain visible without making a completed action look unsuccessful.
 */
export function recordCompletedMutationAudit(
  audit: AuditEventLogInterface,
  event: Omit<RecordAuditEventInput, 'workspaceId' | 'actorUserId' | 'actorType'>,
  operation: string
): Effect.Effect<void, never, WorkspaceContext> {
  return Effect.gen(function* () {
    const ctx = yield* WorkspaceContext
    yield* recordCompletedAudit(
      audit,
      {
        ...event,
        ...workspaceAuditAttribution(ctx)
      },
      operation
    )
  })
}
