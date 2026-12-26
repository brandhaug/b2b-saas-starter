import {
  WorkspaceId,
  ApiTokenId,
  WebhookDeliveryId,
  WebhookEndpointId
} from '@b2b-saas-starter/db/ids'
import { webhookCompletionCases } from './webhook-attempt-completion.contract.ts'
import { type NotificationFeed } from '../notifications/notification-feed.ts'
import { webhookAttemptHistoryCases } from './webhook-attempt-history.contract.ts'
import { Effect } from 'effect'
import { type AuditActorTypeValue } from '@b2b-saas-starter/db/enums'
import { expect } from '@effect/vitest'
import { failureTag } from '../internal/failure-tag.ts'
import { type InvalidApiTokenInput } from '../errors.ts'
import { type PlanLimitExceeded } from '../billing/errors.ts'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { type InvalidWebhookUrl } from './webhook-url.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import { ApiTokenRegistry } from './api-token-registry.ts'
import {
  WEBHOOK_TEST_EVENT_TYPE,
  type WebhookDispatchRejected,
  type WebhookEndpointNotFound,
  WebhookEndpoints
} from './webhook-endpoints.ts'
import { AuditEventLog } from '../governance/audit-event-log.ts'
import { walkKeysetPages } from '../internal/keyset-cursor.ts'
import { WEBHOOK_FAILURE_AUTO_DISABLE_AT } from './webhook-delivery-plan.ts'
import {
  WebhookDeliveries,
  type WebhookDeliveryNotFound
} from './webhook-deliveries.ts'
import { WebhookDeliveryAdmin } from './webhook-delivery-admin.ts'
import { WebhookDispatch } from './webhook-dispatch.ts'

/**
 * The developer-platform mutation contract: the behavior cases
 * `webhook-endpoints.live.test.ts` runs on D1.
 *
 * Matching the interface types is not enough. An adapter whose delivery or
 * audit surface does nothing still type-checks, so the cases assert the
 * recorded evidence of each mutation.
 */

/** The HTTP status a ladder-contract climb records for its attempt status. */
function climbResponseStatus(status: 'failed' | 'delivered'): number {
  if (status === 'failed') {
    return 500
  }
  return 200
}

export type DeveloperPlatformContractCase = {
  readonly name: string
  readonly assert: Effect.Effect<
    void,
    | CapabilityUnavailable
    | InvalidWebhookUrl
    | PlanLimitExceeded
    | InvalidApiTokenInput
    | WebhookEndpointNotFound
    | WebhookDeliveryNotFound
    | WebhookDispatchRejected,
    | ApiTokenRegistry
    | WebhookEndpoints
    | WebhookDeliveries
    | WebhookDeliveryAdmin
    | WebhookDispatch
    | AuditEventLog
    | WorkspaceContext
    | NotificationFeed
  >
}

export function developerPlatformContractCases(): ReadonlyArray<DeveloperPlatformContractCase> {
  return [
    ...webhookAttemptHistoryCases(),
    ...webhookCompletionCases(),
    {
      name: 'the same token mutation records the invocation actor',
      assert: Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        const audit = yield* AuditEventLog
        const ctx = yield* WorkspaceContext
        const actors: ReadonlyArray<AuditActorTypeValue> = [
          'user',
          'api_token',
          'system'
        ]
        for (const actorType of actors) {
          let actor = ctx.actor
          if (actorType !== 'user') {
            actor = null
          }
          const created = yield* tokens
            .create({ name: `provenance-${actorType}`, scopes: ['read'] })
            .pipe(
              Effect.provideService(WorkspaceContext, {
                ...ctx,
                actor,
                actorType
              })
            )
          expect((yield* tokens.list).some((token) => token.id === created.id)).toBe(
            true
          )
          const events = yield* audit.list({ eventType: 'api_token.created' })
          expect(
            events.items.find((event) => event.targetId === created.id)?.actorType
          ).toBe(actorType)
          yield* tokens.revoke({ tokenId: created.id })
        }
      })
    },
    {
      name: 'created token lists back and disappears after revoke',
      assert: Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        const created = yield* tokens.create({
          name: 'contract',
          scopes: ['read']
        })
        expect((yield* tokens.list).some((t) => t.id === created.id)).toBe(true)

        expect(yield* tokens.revoke({ tokenId: created.id })).toBe(true)
        expect((yield* tokens.list).some((t) => t.id === created.id)).toBe(false)
      })
    },
    {
      name: 'revoking an already-revoked or unknown token resolves false',
      assert: Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        const created = yield* tokens.create({
          name: 'once',
          scopes: ['read']
        })
        yield* tokens.revoke({ tokenId: created.id })

        expect(yield* tokens.revoke({ tokenId: created.id })).toBe(false)
        expect(yield* tokens.revoke({ tokenId: ApiTokenId.make('tok_missing') })).toBe(
          false
        )
      })
    },
    {
      name: 'revoke records an api_token.revoked audit event readable through AuditEventLog',
      assert: Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        const log = yield* AuditEventLog
        const before = (yield* log.list({ eventType: 'api_token.revoked' })).items
          .length

        const created = yield* tokens.create({
          name: 'audited',
          scopes: ['read']
        })
        yield* tokens.revoke({ tokenId: created.id })

        const page = yield* log.list({ eventType: 'api_token.revoked' })
        expect(page.items).toHaveLength(before + 1)
        // Other cases in the suite revoke too, so scope to this token rather
        // than assuming the newest event is ours.
        expect(
          page.items.some(
            (event) => event.targetId === created.id && event.targetType === 'api_token'
          )
        ).toBe(true)
      })
    },
    {
      name: 'a created webhook endpoint lists back and resolves a dispatch target',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/contract-hook',
          events: ['demo.event']
        })

        const listed = yield* webhooks.list
        expect(listed.some((each) => each.id === endpoint.id)).toBe(true)

        const ctx = yield* WorkspaceContext
        const sent = yield* webhooks.sendTestEvent({ endpointId: endpoint.id })
        const target = yield* dispatch.getDispatchTarget(
          endpoint.id,
          ctx.workspace.id,
          sent.deliveryId
        )
        expect(target).toMatchObject({ id: endpoint.id, url: endpoint.url })
      })
    },
    {
      name: 'an endpoint disabled through update stops resolving dispatch targets',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const ctx = yield* WorkspaceContext
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/disable-hook',
          events: ['demo.event']
        })

        const sent = yield* webhooks.sendTestEvent({ endpointId: endpoint.id })
        yield* webhooks.update({ endpointId: endpoint.id, enabled: false })
        expect(
          yield* dispatch.getDispatchTarget(
            endpoint.id,
            ctx.workspace.id,
            sent.deliveryId
          )
        ).toBe(null)
      })
    },
    {
      name: 'recorded delivery attempts list newest first without audit events',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const deliveryLog = yield* WebhookDeliveries
        const log = yield* AuditEventLog
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/deliveries-hook',
          events: ['demo.event']
        })
        const auditsBefore = (yield* log.listGlobal).filter((event) =>
          event.eventType.startsWith('webhook.delivery')
        ).length

        const ctx = yield* WorkspaceContext
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_first'),
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          status: 'delivered',
          attempts: 1,
          responseStatus: 200,
          nextAttemptAt: null,
          payload: { tokenId: ApiTokenId.make('tok_first') }
        })
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_second'),
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          status: 'failed',
          attempts: 2,
          responseStatus: 500,
          nextAttemptAt: null,
          payload: { tokenId: ApiTokenId.make('tok_second') }
        })

        const deliveries = yield* deliveryLog.listDeliveries({
          endpointId: endpoint.id
        })
        // Newest first is a total order: `lastAttemptAt` desc with the row id as
        // the tie-break, so even two rows recorded in the same instant
        // (TestClock freezes time) sequence deterministically.
        expect(deliveries.map((row) => row.id)).toEqual([
          WebhookDeliveryId.make('whd_contract_second'),
          WebhookDeliveryId.make('whd_contract_first')
        ])
        // Retryable attempts stay out of the governance log.
        const auditsAfter = (yield* log.listGlobal).filter((event) =>
          event.eventType.startsWith('webhook.delivery')
        ).length
        expect(auditsAfter).toBe(auditsBefore)
      })
    },
    {
      name: 'a dead-lettered terminal attempt batches its webhook.delivery_dead_lettered audit event',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const deliveryLog = yield* WebhookDeliveries
        const log = yield* AuditEventLog
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/dead-letter-hook',
          events: ['demo.event']
        })
        const ctx = yield* WorkspaceContext

        const sent = yield* webhooks.sendTestEvent({ endpointId: endpoint.id })
        const { deliveryId } = yield* dispatch.recordTerminalDeliveryAttempt({
          deliveryId: sent.deliveryId,
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          attempts: 5,
          status: 'dead_lettered',
          payload: { tokenId: ApiTokenId.make('tok_dlq') }
        })

        const events = yield* log.list({
          eventType: 'webhook.delivery_dead_lettered'
        })
        // The delivery-attempt suites dead-letter their own endpoints too, so
        // scope to this one instead of assuming the newest event is ours.

        expect(
          events.items.find((event) => event.targetId === endpoint.id)?.actorType
        ).toBe('system')

        const rows = yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })
        expect(rows.some((row) => row.id === deliveryId)).toBe(true)
      })
    },
    {
      name: 'recorded failures climb the endpoint streak and a delivered attempt resets it',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const ctx = yield* WorkspaceContext
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/ladder-hook',
          events: ['demo.event']
        })

        // Each recorded failure climbs; the returned streak is what the
        // queue consumer reacts to (ADR 0062 addendum's failure ladder).
        function attempt(status: 'failed' | 'delivered', index: number) {
          return dispatch.recordDeliveryAttempt({
            id: WebhookDeliveryId.make(`whd_contract_ladder_${index}`),
            endpointId: endpoint.id,
            workspaceId: ctx.workspace.id,
            eventType: 'demo.event',
            status,
            attempts: 1,
            responseStatus: climbResponseStatus(status),
            nextAttemptAt: null,
            payload: { rung: index }
          })
        }

        expect((yield* attempt('failed', 1)).consecutiveFailures).toBe(1)
        expect((yield* attempt('failed', 2)).consecutiveFailures).toBe(2)
        expect((yield* attempt('failed', 3)).consecutiveFailures).toBe(3)
        // One delivered attempt resets the streak to zero — and the next
        // failure starts a fresh climb from there.
        expect((yield* attempt('delivered', 4)).consecutiveFailures).toBe(0)
        expect((yield* attempt('failed', 5)).consecutiveFailures).toBe(1)
        // A climb alone never disables: the dispatch target still resolves.
        expect(
          yield* dispatch.getDispatchTarget(
            endpoint.id,
            ctx.workspace.id,
            WebhookDeliveryId.make('whd_contract_ladder_5')
          )
        ).not.toBeNull()
      })
    },
    {
      name: 'the disable rung auto-disables the endpoint, audits it, and update re-enables',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const log = yield* AuditEventLog
        const ctx = yield* WorkspaceContext
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/disable-rung-hook',
          events: ['demo.event']
        })

        // Climb to the threshold exactly as the queue consumer would: nineteen
        // retryable failures, then the twentieth — a terminal failure — whose
        // returned streak is what trips the rung the consumer reacts to.
        let streak = 0
        for (let index = 1; index < WEBHOOK_FAILURE_AUTO_DISABLE_AT; index++) {
          streak = (yield* dispatch.recordDeliveryAttempt({
            id: WebhookDeliveryId.make(`whd_contract_disable_${index}`),
            endpointId: endpoint.id,
            workspaceId: ctx.workspace.id,
            eventType: 'demo.event',
            status: 'failed',
            attempts: 1,
            responseStatus: 500,
            nextAttemptAt: null,
            payload: { rung: index }
          })).consecutiveFailures
        }
        expect(streak).toBe(WEBHOOK_FAILURE_AUTO_DISABLE_AT - 1)
        const sent = yield* webhooks.sendTestEvent({ endpointId: endpoint.id })
        const twentieth = yield* dispatch.recordTerminalDeliveryAttempt({
          deliveryId: sent.deliveryId,
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          attempts: 1,
          status: 'failed_permanent',
          payload: { rung: WEBHOOK_FAILURE_AUTO_DISABLE_AT }
        })
        expect(twentieth.consecutiveFailures).toBe(WEBHOOK_FAILURE_AUTO_DISABLE_AT)

        // Disabled: no dispatch target, and the governance log says why.
        expect(
          yield* dispatch.getDispatchTarget(
            endpoint.id,
            ctx.workspace.id,
            sent.deliveryId
          )
        ).toBeNull()
        const events = yield* log.list({
          eventType: 'webhook_endpoint.auto_disabled'
        })
        expect(events.items.some((event) => event.targetId === endpoint.id)).toBe(true)
        expect(
          events.items.find((event) => event.targetId === endpoint.id)?.actorType
        ).toBe('system')

        // A duplicate terminal observation creates no phantom audit.
        yield* dispatch.recordTerminalDeliveryAttempt({
          deliveryId: sent.deliveryId,
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          attempts: 2,
          status: 'failed_permanent',
          payload: { rung: WEBHOOK_FAILURE_AUTO_DISABLE_AT }
        })
        const rerun = yield* log.list({
          eventType: 'webhook_endpoint.auto_disabled'
        })
        expect(
          rerun.items.filter((event) => event.targetId === endpoint.id)
        ).toHaveLength(1)

        // The one way back is the operator's own path.
        const reEnabled = yield* webhooks.update({
          endpointId: endpoint.id,
          enabled: true
        })
        expect(reEnabled.enabled).toBe(true)
        expect(
          yield* dispatch.getDispatchTarget(
            endpoint.id,
            ctx.workspace.id,
            sent.deliveryId
          )
        ).not.toBeNull()
      })
    },
    {
      name: 'update writes only the provided fields and 404s a foreign endpoint',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/update-hook',
          events: ['demo.event']
        })

        const audit = yield* AuditEventLog
        expect(yield* webhooks.update({ endpointId: endpoint.id })).toEqual(endpoint)
        for (const endpointId of [
          WebhookEndpointId.make('wh_live'),
          WebhookEndpointId.make('wh_missing')
        ]) {
          expect(failureTag(yield* Effect.exit(webhooks.update({ endpointId })))).toBe(
            'WebhookEndpointNotFound'
          )
        }
        expect(
          failureTag(
            yield* Effect.exit(
              webhooks.update({
                endpointId: WebhookEndpointId.make('wh_live'),
                enabled: false
              })
            )
          )
        ).toBe('WebhookEndpointNotFound')
        expect(
          (yield* audit.list({ eventType: 'webhook_endpoint.updated' })).items.filter(
            (event) => event.targetId === endpoint.id
          )
        ).toHaveLength(0)
        const updated = yield* webhooks.update({
          endpointId: endpoint.id,
          events: ['demo.event', 'demo.other'],
          enabled: false
        })
        expect(updated.url).toBe('https://example.com/update-hook')
        expect(updated.enabled).toBe(false)
        expect(updated.events).toEqual(['demo.event', 'demo.other'])

        // A disabled endpoint can be re-enabled through update — the one way
        // back from `disable`.
        const reEnabled = yield* webhooks.update({
          endpointId: endpoint.id,
          enabled: true
        })
        expect(reEnabled.enabled).toBe(true)

        const outcome = yield* Effect.exit(
          webhooks.update({
            endpointId: WebhookEndpointId.make('wh_missing'),
            enabled: false
          })
        )
        expect(failureTag(outcome)).toBe('WebhookEndpointNotFound')

        // An updated URL re-validates against the SSRF guard.
        const invalid = yield* Effect.exit(
          webhooks.update({ endpointId: endpoint.id, url: 'http://localhost/hook' })
        )
        expect(failureTag(invalid)).toBe('InvalidWebhookUrl')
      })
    },
    {
      name: 'delete removes the endpoint, its deliveries, and its dispatch target',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const deliveryLog = yield* WebhookDeliveries
        const ctx = yield* WorkspaceContext
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/delete-hook',
          events: ['demo.event']
        })
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_delete'),
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          status: 'delivered',
          attempts: 1,
          responseStatus: 200,
          payload: { tokenId: ApiTokenId.make('tok_delete') }
        })

        yield* webhooks.delete({ endpointId: endpoint.id })
        expect((yield* webhooks.list).some((each) => each.id === endpoint.id)).toBe(
          false
        )
        // The delivery rows cascaded with the endpoint row.
        expect(
          yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })
        ).toHaveLength(0)
        expect(
          yield* dispatch.getDispatchTarget(
            endpoint.id,
            ctx.workspace.id,
            WebhookDeliveryId.make('whd_contract_delete')
          )
        ).toBe(null)
        // Deleting a second time matches nothing — the same 404 as update.
        const deleted = yield* Effect.exit(webhooks.delete({ endpointId: endpoint.id }))
        expect(failureTag(deleted)).toBe('WebhookEndpointNotFound')
      })
    },
    {
      name: 'terminal deliveries list globally, newest first, with endpoint and workspace',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const deliveryAdmin = yield* WebhookDeliveryAdmin
        const ctx = yield* WorkspaceContext
        const { endpoint: healthy } = yield* webhooks.create({
          url: 'https://example.com/global-deliveries-hook',
          events: ['demo.event']
        })
        const { endpoint: turnedOff } = yield* webhooks.create({
          url: 'https://example.com/global-disabled-hook',
          events: ['demo.event']
        })
        yield* webhooks.update({ endpointId: turnedOff.id, enabled: false })

        // Fixed ids make the order of timestamp ties assertable.
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_global_za'),
          endpointId: turnedOff.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          attempts: 1,
          status: 'failed_permanent',
          responseStatus: 410,
          nextAttemptAt: null,
          payload: { rung: 'za' }
        })
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_global_zb'),
          endpointId: healthy.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          attempts: 5,
          status: 'dead_lettered',
          responseStatus: 503,
          nextAttemptAt: null,
          payload: { rung: 'zb' }
        })
        // A delivered row is not terminal — the global read must not serve it.
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_global_ok'),
          endpointId: healthy.id,
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          status: 'delivered',
          attempts: 1,
          responseStatus: 200,
          nextAttemptAt: null,
          payload: { rung: 'ok' }
        })

        const walk = yield* walkKeysetPages(
          (input) => deliveryAdmin.listGlobalDeliveries(input),
          { limit: 1 }
        )
        expect(walk.exhausted).toBe(true)
        const ids = walk.items.map((row) => row.id)
        // Both terminal rows exactly once, newest of the two first. Other
        // cases terminal-deliver their own endpoints into this workspace, so
        // the assertions stay relative — never positional.
        const newest = ids.indexOf(WebhookDeliveryId.make('whd_contract_global_zb'))
        const older = ids.indexOf(WebhookDeliveryId.make('whd_contract_global_za'))
        expect(newest).not.toBe(-1)
        expect(older).not.toBe(-1)
        expect(newest).toBeLessThan(older)
        expect(
          ids.filter((id) => id === WebhookDeliveryId.make('whd_contract_global_zb'))
        ).toHaveLength(1)
        expect(ids).not.toContain(WebhookDeliveryId.make('whd_contract_global_ok'))

        // The rows carry the columns the admin replay decision reads: the
        // endpoint's URL and enabled state, and the owning workspace.
        expect(walk.items[newest]).toMatchObject({
          endpointId: healthy.id,
          endpointUrl: 'https://example.com/global-deliveries-hook',
          endpointEnabled: true,
          status: 'dead_lettered',
          attempts: 5,
          workspace: ctx.workspace
        })
        expect(walk.items[older]).toMatchObject({
          endpointUrl: 'https://example.com/global-disabled-hook',
          endpointEnabled: false,
          status: 'failed_permanent'
        })
      })
    },
    {
      name: 'replay creates a pending copy with attempts reset and a replayedFrom link',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const dispatch = yield* WebhookDispatch
        const deliveryLog = yield* WebhookDeliveries
        const log = yield* AuditEventLog
        const ctx = yield* WorkspaceContext
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/replay-hook',
          events: ['demo.event']
        })
        yield* dispatch.recordDeliveryAttempt({
          id: WebhookDeliveryId.make('whd_contract_failed'),
          endpointId: endpoint.id,
          // Terminal statuses batch an audit event scoped to this workspace,
          // so the real id is required (the FK is real on D1).
          workspaceId: ctx.workspace.id,
          eventType: 'demo.event',
          status: 'dead_lettered',
          attempts: 6,
          responseStatus: 503,
          payload: { tokenId: ApiTokenId.make('tok_replay') }
        })
        const auditsBefore = (yield* log.listGlobal).filter(
          (event) => event.eventType === 'webhook.delivery_replayed'
        ).length

        const replayed = yield* deliveryLog.replayDelivery({
          deliveryId: WebhookDeliveryId.make('whd_contract_failed')
        })

        const rows = yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })
        const copy = rows.find((row) => row.id === replayed.deliveryId)
        expect(copy).toMatchObject({
          status: 'pending',
          attempts: 0,
          replayedFrom: WebhookDeliveryId.make('whd_contract_failed'),
          eventType: 'demo.event',
          responseStatus: null
        })
        expect(copy?.payload).toEqual({ tokenId: ApiTokenId.make('tok_replay') })
        // The source row is untouched — replay adds history, it never rewrites it.
        const source = rows.find(
          (row) => row.id === WebhookDeliveryId.make('whd_contract_failed')
        )
        expect(source).toMatchObject({ status: 'dead_lettered', attempts: 6 })
        // The replay audited itself.
        const auditsAfter = (yield* log.listGlobal).filter(
          (event) => event.eventType === 'webhook.delivery_replayed'
        ).length
        expect(auditsAfter).toBe(auditsBefore + 1)

        const stable = yield* deliveryLog.replayDelivery({
          deliveryId: WebhookDeliveryId.make('whd_contract_failed'),
          replayDeliveryId: WebhookDeliveryId.make('whr_contract_replay'),
          expectedEndpointUrl: endpoint.url,
          expectedStatus: 'dead_lettered'
        })
        const stableAgain = yield* deliveryLog.replayDelivery({
          deliveryId: WebhookDeliveryId.make('whd_contract_failed'),
          replayDeliveryId: WebhookDeliveryId.make('whr_contract_replay'),
          expectedEndpointUrl: endpoint.url,
          expectedStatus: 'dead_lettered'
        })
        expect(stableAgain.deliveryId).toBe(stable.deliveryId)
        expect(
          (yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })).filter(
            (row) => row.id === stable.deliveryId
          )
        ).toHaveLength(1)
        const conflictingApproval = yield* deliveryLog
          .replayDelivery({
            deliveryId: WebhookDeliveryId.make('whd_contract_failed'),
            replayDeliveryId: WebhookDeliveryId.make('whr_contract_replay')
          })
          .pipe(Effect.match({ onFailure: (error) => error, onSuccess: () => null }))
        expect(conflictingApproval).toMatchObject({
          _tag: 'WebhookDispatchRejected',
          reason: 'replay identity does not match the approved delivery'
        })
        const inspected = yield* deliveryLog.inspectDelivery({
          deliveryId: WebhookDeliveryId.make('whd_contract_failed')
        })
        expect(inspected.delivery.id).toBe(
          WebhookDeliveryId.make('whd_contract_failed')
        )
        expect(inspected.endpoint.url).toBe(endpoint.url)

        const drifted = yield* deliveryLog
          .replayDelivery({
            deliveryId: WebhookDeliveryId.make('whd_contract_failed'),
            expectedEndpointUrl: 'https://example.com/previous-destination',
            expectedStatus: 'failed_permanent'
          })
          .pipe(Effect.match({ onFailure: (error) => error, onSuccess: () => null }))
        expect(drifted).toMatchObject({
          _tag: 'WebhookDispatchRejected',
          reason: 'endpoint changed since investigation'
        })

        const foreign = {
          ...ctx,
          workspace: { ...ctx.workspace, id: WorkspaceId.make('wrk_live') }
        }
        const foreignSource = { deliveryId: inspected.delivery.id }
        expect(
          failureTag(
            yield* Effect.exit(
              deliveryLog
                .replayDelivery(foreignSource)
                .pipe(Effect.provideService(WorkspaceContext, foreign))
            )
          )
        ).toBe('WebhookDeliveryNotFound')
        expect(
          failureTag(
            yield* Effect.exit(
              deliveryLog
                .inspectDelivery(foreignSource)
                .pipe(Effect.provideService(WorkspaceContext, foreign))
            )
          )
        ).toBe('WebhookDeliveryNotFound')
        expect(
          failureTag(
            yield* Effect.exit(
              deliveryLog.replayDelivery({ deliveryId: replayed.deliveryId })
            )
          )
        ).toBe('WebhookDispatchRejected')
        const delivered = yield* dispatch.recordDeliveryAttempt({
          id: replayed.deliveryId,
          endpointId: endpoint.id,
          workspaceId: ctx.workspace.id,
          status: 'delivered',
          attempts: 1,
          responseStatus: 200,
          eventType: 'demo.event',
          payload: copy?.payload ?? {}
        })
        expect(delivered.status).toBe('delivered')
        const deliveredOutcome = yield* Effect.exit(
          deliveryLog.replayDelivery({ deliveryId: replayed.deliveryId })
        )
        expect(failureTag(deliveredOutcome)).toBe('WebhookDispatchRejected')
        const missingOutcome = yield* Effect.exit(
          deliveryLog.replayDelivery({
            deliveryId: WebhookDeliveryId.make('whd_missing')
          })
        )
        expect(failureTag(missingOutcome)).toBe('WebhookDeliveryNotFound')
      })
    },
    {
      name: 'sendTestEvent queues a pending webhook.test_event to one endpoint',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        const deliveryLog = yield* WebhookDeliveries
        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/test-hook',
          events: ['demo.event']
        })

        const sent = yield* webhooks.sendTestEvent({ endpointId: endpoint.id })

        const rows = yield* deliveryLog.listDeliveries({ endpointId: endpoint.id })
        const row = rows.find((candidate) => candidate.id === sent.deliveryId)
        expect(row).toMatchObject({
          status: 'pending',
          attempts: 0,
          eventType: WEBHOOK_TEST_EVENT_TYPE
        })

        // Unknown endpoint 404s; a disabled one refuses the dispatch.
        const missing = yield* Effect.exit(
          webhooks.sendTestEvent({ endpointId: WebhookEndpointId.make('wh_missing') })
        )
        expect(failureTag(missing)).toBe('WebhookEndpointNotFound')
        yield* webhooks.update({ endpointId: endpoint.id, enabled: false })
        const disabled = yield* Effect.exit(
          webhooks.sendTestEvent({ endpointId: endpoint.id })
        )
        expect(failureTag(disabled)).toBe('WebhookDispatchRejected')
      })
    },
    {
      // Runs last in the list on purpose: it creates rows, and the walk
      // assertions are order-independent but the later coverage suites are not.
      name: 'token pages walk exactly once and an insert never disturbs the emitted prefix',
      assert: Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        for (const name of ['paging-one', 'paging-two']) {
          yield* tokens.create({ name, scopes: ['read'] })
        }
        function walk() {
          return walkKeysetPages((input) => tokens.listPage(input), { limit: 1 })
        }
        // The walk runs to exhaustion — a truncated walk would fail the
        // coverage assertions below against the whole-collection read.
        const firstWalk = yield* walk()
        expect(firstWalk.exhausted).toBe(true)
        const first = firstWalk.items.map((token) => token.id)
        // Every active token exactly once — the walk agrees with the
        // whole-collection read as a set (row order may differ when rows
        // share a createdAt instant; the tie is broken by id, not position).
        expect(first.toSorted()).toEqual(
          (yield* tokens.list).map((token) => token.id).toSorted()
        )

        const page = yield* tokens.listPage({ limit: 1 })
        expect(page.nextCursor).toBeTypeOf('string')
        const created = yield* tokens.create({
          name: 'paging-stability',
          scopes: ['read']
        })
        const tail = yield* walkKeysetPages(
          (input) =>
            tokens.listPage({
              ...input,
              cursor: input.cursor ?? page.nextCursor ?? undefined
            }),
          { limit: 1 }
        )
        expect(tail.exhausted).toBe(true)
        expect(
          [...page.items, ...tail.items].flatMap((token) => {
            if (token.id === created.id) {
              return []
            }
            return [token.id]
          })
        ).toEqual(first)
        const second = (yield* walk()).items.map((token) => token.id)
        // The inserted token appears exactly once, every previously emitted
        // row keeps its position relative to the others, and nothing the
        // first walk already served was dropped or duplicated.
        const firstSet = new Set(first)
        expect(second.filter((id) => id === created.id)).toEqual([created.id])
        expect(second.filter((id) => !firstSet.has(id))).toEqual([created.id])
        expect(second.filter((id) => firstSet.has(id))).toEqual(first)
      })
    },
    {
      name: 'webhook pages walk forward on id and an insert never duplicates a row',
      assert: Effect.gen(function* () {
        const webhooks = yield* WebhookEndpoints
        function walk() {
          return walkKeysetPages((input) => webhooks.listPage(input), { limit: 1 })
        }
        const first = (yield* walk()).items.map((endpoint) => endpoint.id)
        // Forward order on `id ASC` — the wire shape carries no timestamp,
        // so the id is the one stable order a page can resume.
        expect(first).toEqual(first.toSorted())

        const { endpoint } = yield* webhooks.create({
          url: 'https://example.com/paging-hook',
          events: ['demo.event']
        })
        const second = (yield* walk()).items.map((row) => row.id)
        // No duplicates, nothing lost: every pre-insert row survives the
        // second walk exactly once, and the new endpoint lands somewhere
        // valid in the id order — before or after the cursor alike.
        const firstSet = new Set(first)
        expect(second.filter((id) => id === endpoint.id)).toEqual([endpoint.id])
        expect(second.filter((id) => !firstSet.has(id))).toEqual([endpoint.id])
        expect(second.filter((id) => firstSet.has(id))).toEqual(first)
        expect(second).toEqual(second.toSorted())
      })
    }
  ]
}
