import { eligibleTokenWhere } from './resource-admission.ts'
import {
  apiTokens,
  webhookEndpoints
} from '@b2b-saas-starter/db/schema/developer-platform'
import { workspaceResourceSelections } from '@b2b-saas-starter/db/schema/billing'
import { batch, Database, RawD1 } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, Layer, Schema } from 'effect'
import { and, eq, sql } from 'drizzle-orm'
import { Billing } from './billing.ts'
import {
  AuditEventLog,
  workspaceAuditAttribution
} from '../governance/audit-event-log.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import { orUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  EMPTY_RESOURCE_SELECTION,
  ResourceSelection,
  resourceEntitlement
} from './plan-catalog.ts'
import {
  normalizeSelection,
  validateSelection,
  resourceIds
} from './resource-selection-policy.ts'
import { ResourceEntitlements } from './resource-entitlements.ts'

const decodeSelection = Schema.decodeUnknownEffect(ResourceSelection)
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)))
const unavailable = orUnavailable('resource-entitlements')
const readSelection = Effect.fn('ResourceSelections.read')(function* (
  workspaceId: WorkspaceId
) {
  const db = yield* Database
  const rows = yield* unavailable(
    db
      .select()
      .from(workspaceResourceSelections)
      .where(eq(workspaceResourceSelections.workspaceId, workspaceId))
      .limit(1)
  )
  return yield* unavailable(decodeSelection(rows[0] ?? EMPTY_RESOURCE_SELECTION))
})

/** Prepared in the selection owner, committed with the token claim and its audit. */
export const prepareTokenSelectionRotation = Effect.fn(
  'ResourceSelections.prepareTokenRotation'
)(function* (
  workspaceId: WorkspaceId,
  fromId: ApiTokenId,
  toId: ApiTokenId,
  now: string
) {
  const db = yield* Database
  return db
    .update(workspaceResourceSelections)
    .set({
      apiTokenIds: sql`(select json_group_array(case when value = ${fromId} then ${toId} else value end) from json_each(${workspaceResourceSelections.apiTokenIds}))`,
      updatedAt: now
    })
    .where(eq(workspaceResourceSelections.workspaceId, workspaceId))
})

export const LiveResourceEntitlements: Layer.Layer<
  ResourceEntitlements,
  never,
  Database | RawD1 | Billing | AuditEventLog
> = Layer.effect(
  ResourceEntitlements,
  Effect.gen(function* () {
    const db = yield* Database
    const billing = yield* Billing
    const audit = yield* AuditEventLog
    const d1 = yield* RawD1
    const available = Effect.fn('ResourceSelections.available')(function* (
      workspaceId: WorkspaceId
    ) {
      const now = DateTime.formatIso(yield* DateTime.now)
      const [tokens, endpoints] = yield* Effect.all(
        [
          unavailable(
            db
              .select({ id: apiTokens.id })
              .from(apiTokens)
              .where(eligibleTokenWhere(workspaceId, now))
          ),
          unavailable(
            db
              .select({ id: webhookEndpoints.id })
              .from(webhookEndpoints)
              .where(
                and(
                  eq(webhookEndpoints.workspaceId, workspaceId),
                  eq(webhookEndpoints.enabled, true)
                )
              )
          )
        ],
        { concurrency: 2 }
      )
      return {
        apiTokenIds: tokens.map((row) => row.id),
        webhookEndpointIds: endpoints.map((row) => row.id)
      }
    })
    // Admission counts every stored endpoint, including disabled ones, so an
    // over-limit workspace sees the same ceiling the create refusal enforces.
    const storedWebhookIds = Effect.fn('ResourceSelections.storedWebhooks')(function* (
      workspaceId: WorkspaceId
    ) {
      const rows = yield* unavailable(
        db
          .select({ id: webhookEndpoints.id })
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.workspaceId, workspaceId))
      )
      return rows.map((row) => row.id)
    })
    const getSelectionForWorkspace = Effect.fn(
      'ResourceEntitlements.getSelectionForWorkspace'
    )(function* (workspaceId: WorkspaceId) {
      const [selection, inventory] = yield* Effect.all(
        [
          readSelection(workspaceId).pipe(Effect.provideService(Database, db)),
          available(workspaceId)
        ],
        { concurrency: 2 }
      )
      return normalizeSelection(selection, inventory)
    })
    const getSelection = Effect.gen(function* () {
      const ctx = yield* WorkspaceContext
      return yield* getSelectionForWorkspace(ctx.workspace.id)
    }).pipe(Effect.withSpan('ResourceEntitlements.getSelection'))
    const summarizeForWorkspace = Effect.fn(
      'ResourceEntitlements.summarizeForWorkspace'
    )(function* (workspaceId: WorkspaceId, resource: 'api_token' | 'webhook_endpoint') {
      const [inventory, selected, plan, storedWebhooks] = yield* Effect.all(
        [
          available(workspaceId),
          readSelection(workspaceId).pipe(Effect.provideService(Database, db)),
          billing.currentPlanForWorkspace(workspaceId),
          Effect.gen(function* () {
            if (resource === 'webhook_endpoint') {
              return yield* storedWebhookIds(workspaceId)
            }
          })
        ],
        { concurrency: 4 }
      )
      const eligibleIds = resourceIds(inventory, resource)
      return resourceEntitlement(
        plan,
        resource,
        eligibleIds,
        normalizeSelection(selected, inventory),
        storedWebhooks ?? eligibleIds
      )
    })
    const summarize = Effect.fn('ResourceEntitlements.summarize')(function* (input: {
      readonly resource: 'api_token' | 'webhook_endpoint'
    }) {
      const ctx = yield* WorkspaceContext
      return yield* summarizeForWorkspace(ctx.workspace.id, input.resource)
    })
    return ResourceEntitlements.of({
      getSelection,
      getSelectionForWorkspace,
      summarize,
      select: Effect.fn('ResourceEntitlements.select')(function* (input) {
        const ctx = yield* WorkspaceContext
        const [knownTokens, knownEndpoints] = yield* Effect.all(
          [
            unavailable(
              db
                .select({ id: apiTokens.id })
                .from(apiTokens)
                .where(eq(apiTokens.workspaceId, ctx.workspace.id))
            ),
            unavailable(
              db
                .select({ id: webhookEndpoints.id })
                .from(webhookEndpoints)
                .where(eq(webhookEndpoints.workspaceId, ctx.workspace.id))
            )
          ],
          { concurrency: 2 }
        )
        yield* validateSelection(input, {
          apiTokenIds: knownTokens.map((row) => row.id),
          webhookEndpointIds: knownEndpoints.map((row) => row.id)
        })
        const now = DateTime.formatIso(yield* DateTime.now)
        // Resolve selected parents to their current leaf at commit time, so an
        // interleaved rotation cannot restore a dead parent or undo another slot.
        // The leaf filter (`t.revoked_at is null and t.replaced_by_token_id is
        // null and (t.expires_at is null or t.expires_at > now)`) is the raw-SQL
        // mirror of `isActiveLeafToken` from
        // `@b2b-saas-starter/db/token-lifecycle`, which names this statement
        // among that predicate's mirrors; the alias-bound CTE cannot reuse the
        // drizzle helper, so the two must move together.
        const tokenIds = sql`(with recursive selected(id) as (select value from json_each(${encodeIds(input.apiTokenIds)}) union select t.replaced_by_token_id from api_tokens t join selected s on t.id = s.id where t.workspace_id = ${ctx.workspace.id} and t.replaced_by_token_id is not null) select json_group_array(id) from (select distinct t.id from api_tokens t join selected s on t.id = s.id where t.workspace_id = ${ctx.workspace.id} and t.revoked_at is null and t.replaced_by_token_id is null and (t.expires_at is null or t.expires_at > ${now})))`
        const endpointIds = sql`(select json_group_array(id) from webhook_endpoints where workspace_id = ${ctx.workspace.id} and enabled = 1 and id in (select value from json_each(${encodeIds(input.webhookEndpointIds)})))`
        const auditStatement = yield* audit.prepareRecord({
          ...workspaceAuditAttribution(ctx),
          eventType: 'billing.resource_selection_updated',
          targetType: 'workspace',
          targetId: ctx.workspace.id,
          metadata: {
            apiTokenIds: [...input.apiTokenIds],
            webhookEndpointIds: [...input.webhookEndpointIds]
          }
        })
        const selectionStatement = db
          .insert(workspaceResourceSelections)
          .values({
            workspaceId: ctx.workspace.id,
            apiTokenIds: tokenIds,
            webhookEndpointIds: endpointIds,
            updatedAt: now
          })
          .onConflictDoUpdate({
            target: workspaceResourceSelections.workspaceId,
            set: {
              apiTokenIds: tokenIds,
              webhookEndpointIds: endpointIds,
              updatedAt: now
            }
          })
        yield* unavailable(batch([selectionStatement, auditStatement])).pipe(
          Effect.provideService(RawD1, d1)
        )
        return yield* getSelectionForWorkspace(ctx.workspace.id)
      }),
      isActiveForWorkspace: Effect.fn('ResourceEntitlements.isActiveForWorkspace')(
        function* (input) {
          return (yield* summarizeForWorkspace(
            input.workspaceId,
            input.resource
          )).activeIds.includes(input.resourceId)
        }
      )
    })
  })
)
import { type ApiTokenId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
