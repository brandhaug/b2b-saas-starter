import {
  ApiTokenId,
  WebhookDeliveryId,
  WebhookEndpointId,
  type WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { AuthorizationDenied } from '@b2b-saas-starter/authz/errors'
import { HealthResponse } from './health.ts'
import {
  ApiToken,
  type ApiTokenRegistry as ApiTokenRegistryService,
  CreatedApiTokenSchema,
  CreateApiTokenPayload,
  ReplaceApiTokenPayload,
  ReplacedApiTokenSchema
} from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { AuditEvent } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import {
  InvalidApiTokenInput,
  ApiTokenNotRotatable,
  WorkspaceSuspended,
  WorkspaceNotFound
} from '@b2b-saas-starter/capabilities/errors'
import { PlanLimitExceeded } from '@b2b-saas-starter/capabilities/billing/errors'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  CreateWebhookEndpointPayload,
  UpdateWebhookEndpointPayload,
  WebhookEndpoint,
  WebhookDispatchRejected,
  WebhookEndpointNotFound
} from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { WebhookDeliveryNotFound } from '@b2b-saas-starter/capabilities/developer-platform/webhook-deliveries'
import {
  WebhookDelivery,
  WebhookDeliveryAttempt
} from '@b2b-saas-starter/capabilities/developer-platform/webhook-delivery-plan'
import { InvalidWebhookUrl } from '@b2b-saas-starter/capabilities/developer-platform/webhook-url'
// #region feature:workspace-exports
import { WorkspaceExport } from '@b2b-saas-starter/capabilities/exports/workspace-export'
// #endregion feature:workspace-exports
import {
  Member,
  Workspace
} from '@b2b-saas-starter/capabilities/governance/workspace-identity'
import { Notification } from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import {
  AssistantPrompt,
  AssistantProvider,
  AssistantReply,
  AssistantUnavailable
} from '@b2b-saas-starter/ai'
import { type ApiTokenScope } from '@b2b-saas-starter/authz/client'
import { type RateLimiterInterface as GenericRateLimiterInterface } from '@b2b-saas-starter/rate-limit'
import { Context, Schema } from 'effect'
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
  OpenApi
} from 'effect/http-api'

import { AssistantConversationsApi } from './assistant-conversations.ts'

import {
  RateLimited,
  Unauthorized,
  // #region feature:workspace-exports
  WorkspaceExportNotDownloadable
  // #endregion feature:workspace-exports
} from './errors.ts'
import { publicProblem } from './problems.ts'

// The contract's error schemas and their HTTP encoding live in `./errors.ts`
// (subpath `@b2b-saas-starter/api/errors`) — not re-exported here, so the
// package root stays lean for the contract's consumers while the error
// surface stays one import away.

/**
 * The rate-limit buckets the contract's gated groups draw from, and the
 * `RateLimiter` service the `BearerAuth` middleware takes them from. Both live
 * here rather than in the worker because the contract is what declares the
 * gate: an endpoint is rate limited because its group carries `BearerAuth`.
 * The worker keeps the mechanism — bindings, fallback limits, the layer.
 */
export type RateLimitBucket = 'rest_read' | 'rest_write' | 'assistant' | 'mcp'

export class RateLimiter extends Context.Service<
  RateLimiter,
  GenericRateLimiterInterface<RateLimitBucket>
>()('@b2b-saas-starter/api/RateLimiter') {}

/** Authenticated groups and their abuse buckets; health alone is public. */
type GatedGroup =
  | 'workspace'
  | 'api-token-registry'
  | 'webhook-endpoints'
  // #region feature:workspace-exports
  | 'workspace-exports'
  // #endregion feature:workspace-exports
  | 'assistant'
  | 'assistant-conversations'
  | 'mcp'

const GROUP_BUCKETS = {
  workspace: 'rest_read',
  'api-token-registry': 'rest_write',
  'webhook-endpoints': 'rest_write',
  // #region feature:workspace-exports
  'workspace-exports': 'rest_write',
  // #endregion feature:workspace-exports
  assistant: 'assistant',
  'assistant-conversations': 'assistant',
  mcp: 'mcp'
} satisfies Record<GatedGroup, RateLimitBucket>

// A Map because the lookup key is a group identifier read off the served
// contract at request time: a group with no row is the case to report, and
// `Map#get` says so without an index signature claiming every string is one.
const BUCKET_BY_GROUP: ReadonlyMap<string, RateLimitBucket> = new Map(
  Object.entries(GROUP_BUCKETS)
)

/**
 * The bucket a group's endpoints draw from, or `undefined` for a group that
 * names none. `apps/api`'s contract test asserts every group carrying
 * either authentication middleware has a row here, so a new gated group cannot ship unlimited.
 */
export function rateLimitBucketFor(
  groupIdentifier: string
): RateLimitBucket | undefined {
  return BUCKET_BY_GROUP.get(groupIdentifier)
}

/**
 * The verified API token behind the request: who it is, which workspace it
 * belongs to, and what it may ask for. Provided by the `BearerAuth` middleware
 * and consumed by handlers, which decide permissions from it — never by
 * re-reading the `Authorization` header.
 */
export type ApiPrincipalValue = {
  readonly id: string
  readonly workspaceId: WorkspaceId
  readonly workspaceSlug: string
  readonly scopes: ReadonlyArray<ApiTokenScope>
}

export class ApiPrincipal extends Context.Service<ApiPrincipal, ApiPrincipalValue>()(
  '@b2b-saas-starter/api/ApiPrincipal'
) {}

/**
 * The one gate every non-public endpoint rides on, declared on the contract
 * rather than hand-composed in each handler: `Authorization: Bearer <token>`
 * is decoded by `HttpApiSecurity.bearer` (so the served OpenAPI carries a
 * `securitySchemes` entry and every gated operation is marked secured), the
 * group's rate-limit bucket is drawn, the token is verified, and the resulting
 * `ApiPrincipal` is provided to the handler.
 *
 * Authorization stays in the handlers: the middleware proves *who* the caller
 * is, `requirePermission` decides *what* they may do. See `apps/api`.
 */
export class BearerAuth extends HttpApiMiddleware.Service<
  BearerAuth,
  {
    provides: ApiPrincipal
    requires: ApiTokenRegistryService | RateLimiter
  }
>()('@b2b-saas-starter/api/BearerAuth', {
  security: { bearer: HttpApiSecurity.bearer },
  error: [
    publicProblem(Unauthorized),
    publicProblem(RateLimited),
    publicProblem(CapabilityUnavailable)
  ]
}) {}

// HttpApi reads these tuple element types to build each endpoint's error union.
// Every member is a failure some handler actually constructs: an error no
// handler can answer with is a documented status no client will ever see.
const WORKSPACE_ERRORS = [
  publicProblem(WorkspaceNotFound),
  publicProblem(Unauthorized),
  publicProblem(AuthorizationDenied),
  publicProblem(WorkspaceSuspended),
  publicProblem(RateLimited),
  publicProblem(CapabilityUnavailable)
] as const

const PROTECTED_ERRORS = [
  publicProblem(Unauthorized),
  publicProblem(AuthorizationDenied),
  publicProblem(WorkspaceSuspended),
  publicProblem(RateLimited),
  publicProblem(CapabilityUnavailable)
] as const

export const SlugParams = Schema.Struct({ slug: Schema.String })
const EndpointParams = Schema.Struct({
  slug: Schema.String,
  endpointId: WebhookEndpointId
})
const DeliveryParams = Schema.Struct({
  slug: Schema.String,
  deliveryId: WebhookDeliveryId
})

/**
 * The query vocabulary every paged list endpoint shares (ADR 0057): an
 * optional opaque `cursor` and an optional `limit`. `limit` defaults to 50
 * and is capped at 200 by the capability layer — the contract accepts any
 * number and lets the clamp, not a 400, absorb out-of-range values.
 *
 * Known behavioral divergence from the MCP surface, documented on both
 * declarations: this Effect-v4 query codec treats an undecodable optional as
 * absent, so `?limit=abc` decodes the field away and the read serves the
 * default page — while the MCP tools' Effect `PAGED_TOOL_INPUT`
 * (apps/api/src/mcp-catalog.ts) rejects a `limit` that is not a JSON number with a
 * tool-call error. Same vocabulary, one edge case apart.
 */
export const ListPageQuery = Schema.Struct({
  cursor: Schema.optionalKey(Schema.String),
  // oxlint-disable-next-line effecttsgo/schema-number -- the contract accepts any number; the capability clamp absorbs NaN and Infinity
  limit: Schema.optionalKey(Schema.NumberFromString)
})
export type ListPageQuery = typeof ListPageQuery.Type

/** The success shape of every paged list endpoint: one bounded `Page`. */
function PageDto<Item extends Schema.Top>(item: Item) {
  return Schema.Struct({
    items: Schema.Array(item),
    nextCursor: Schema.NullOr(Schema.String)
  })
}

export const WorkspaceOverviewDto = Schema.Struct({
  workspace: Workspace,
  notifications: Schema.Array(Notification)
})
export type WorkspaceOverviewDto = typeof WorkspaceOverviewDto.Type

export const HealthApi = HttpApiGroup.make('health').add(
  HttpApiEndpoint.get('check', '/health', {
    success: HealthResponse
  })
)

export const WorkspaceApi = HttpApiGroup.make('workspace')
  .add(
    HttpApiEndpoint.get('overview', '/workspaces/:slug/overview', {
      params: SlugParams,
      success: WorkspaceOverviewDto,
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.get('members', '/workspaces/:slug/members', {
      params: SlugParams,
      query: ListPageQuery,
      success: PageDto(Member),
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.get('notifications', '/workspaces/:slug/notifications', {
      params: SlugParams,
      query: ListPageQuery,
      success: PageDto(Notification),
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.get('api-tokens', '/workspaces/:slug/api-tokens', {
      params: SlugParams,
      query: ListPageQuery,
      success: PageDto(ApiToken),
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.get('webhooks', '/workspaces/:slug/webhooks', {
      params: SlugParams,
      query: ListPageQuery,
      success: PageDto(WebhookEndpoint),
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.get(
      'webhook-deliveries',
      '/workspaces/:slug/webhooks/:endpointId/deliveries',
      {
        params: EndpointParams,
        success: Schema.Array(WebhookDelivery),
        error: WORKSPACE_ERRORS
      }
    )
  )
  .add(
    HttpApiEndpoint.get(
      'webhook-delivery-attempts',
      '/workspaces/:slug/webhooks/deliveries/:deliveryId/attempts',
      {
        params: DeliveryParams,
        success: Schema.Array(WebhookDeliveryAttempt),
        error: WORKSPACE_ERRORS
      }
    )
  )
  .add(
    HttpApiEndpoint.get('audit-events', '/workspaces/:slug/audit-events', {
      params: SlugParams,
      query: ListPageQuery,
      success: PageDto(AuditEvent),
      error: WORKSPACE_ERRORS
    })
  )
  // Applied last: endpoints added after `.middleware(...)` do not carry it.
  .middleware(BearerAuth)

const TokenIdParams = Schema.Struct({ slug: Schema.String, tokenId: ApiTokenId })
const RevokedResponse = Schema.Struct({ status: Schema.Literal('revoked') })

/** Contract response literals for the webhook operator surface. */
const DeletedResponse = Schema.Struct({ status: Schema.Literal('deleted') })
export type DeletedResponse = typeof DeletedResponse.Type
// Encodes to the same JSON string; the handler's value stays `Redacted` until
// the response body is encoded.
const RotatedWebhookSecret = Schema.Struct({
  signingSecret: Schema.RedactedFromValue(Schema.String)
})
export type RotatedWebhookSecret = typeof RotatedWebhookSecret.Type
export const QueuedDeliveryResponse = Schema.Struct({
  status: Schema.Literal('queued'),
  deliveryId: WebhookDeliveryId
})
export type QueuedDeliveryResponse = typeof QueuedDeliveryResponse.Type

export const ApiTokenApi = HttpApiGroup.make('api-token-registry')
  .add(
    HttpApiEndpoint.post('create', '/workspaces/:slug/api-tokens', {
      params: SlugParams,
      payload: CreateApiTokenPayload,
      success: CreatedApiTokenSchema.pipe(HttpApiSchema.status(201)),
      error: [
        publicProblem(InvalidApiTokenInput),
        publicProblem(PlanLimitExceeded),
        ...WORKSPACE_ERRORS
      ]
    })
  )
  .add(
    HttpApiEndpoint.post('replace', '/workspaces/:slug/api-tokens/:tokenId/replace', {
      params: TokenIdParams,
      payload: ReplaceApiTokenPayload,
      success: ReplacedApiTokenSchema.pipe(HttpApiSchema.status(201)),
      error: [
        publicProblem(InvalidApiTokenInput),
        publicProblem(ApiTokenNotRotatable),
        ...WORKSPACE_ERRORS
      ]
    })
  )
  .add(
    HttpApiEndpoint.delete('delete', '/workspaces/:slug/api-tokens/:tokenId', {
      params: TokenIdParams,
      success: RevokedResponse,
      error: WORKSPACE_ERRORS
    })
  )
  .middleware(BearerAuth)

export const WebhookApi = HttpApiGroup.make('webhook-endpoints')
  .add(
    HttpApiEndpoint.post('create', '/workspaces/:slug/webhooks', {
      params: SlugParams,
      payload: CreateWebhookEndpointPayload,
      success: WebhookEndpoint.pipe(HttpApiSchema.status(201)),
      error: [
        publicProblem(InvalidWebhookUrl),
        publicProblem(PlanLimitExceeded),
        ...WORKSPACE_ERRORS
      ]
    })
  )
  .add(
    HttpApiEndpoint.patch('update', '/workspaces/:slug/webhooks/:endpointId', {
      params: EndpointParams,
      payload: UpdateWebhookEndpointPayload,
      success: WebhookEndpoint,
      error: [
        publicProblem(InvalidWebhookUrl),
        publicProblem(WebhookEndpointNotFound),
        ...WORKSPACE_ERRORS
      ]
    })
  )
  .add(
    HttpApiEndpoint.delete('delete', '/workspaces/:slug/webhooks/:endpointId', {
      params: EndpointParams,
      success: DeletedResponse,
      error: [publicProblem(WebhookEndpointNotFound), ...WORKSPACE_ERRORS]
    })
  )
  .add(
    HttpApiEndpoint.post(
      'rotate-secret',
      '/workspaces/:slug/webhooks/:endpointId/rotate-secret',
      {
        params: EndpointParams,
        success: RotatedWebhookSecret,
        error: [publicProblem(WebhookEndpointNotFound), ...WORKSPACE_ERRORS]
      }
    )
  )
  .add(
    HttpApiEndpoint.post(
      'test-event',
      '/workspaces/:slug/webhooks/:endpointId/test-event',
      {
        params: EndpointParams,
        success: QueuedDeliveryResponse.pipe(HttpApiSchema.status(201)),
        error: [
          publicProblem(WebhookEndpointNotFound),
          publicProblem(WebhookDispatchRejected),
          ...WORKSPACE_ERRORS
        ]
      }
    )
  )
  .add(
    HttpApiEndpoint.post(
      'replay-delivery',
      '/workspaces/:slug/webhooks/deliveries/:deliveryId/replay',
      {
        params: DeliveryParams,
        success: QueuedDeliveryResponse.pipe(HttpApiSchema.status(201)),
        error: [
          publicProblem(WebhookDeliveryNotFound),
          publicProblem(WebhookDispatchRejected),
          ...WORKSPACE_ERRORS
        ]
      }
    )
  )
  .middleware(BearerAuth)

// #region feature:workspace-exports
const ExportIdParams = Schema.Struct({ slug: Schema.String, exportId: Schema.String })

/** A signed, time-limited download link for one ready export (ADR 0055). */
export const WorkspaceExportDownloadLinkDto = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.String
})
export type WorkspaceExportDownloadLinkDto = typeof WorkspaceExportDownloadLinkDto.Type

/**
 * Workspace data export (ADR 0055). Both operations name the owner-only
 * `workspaceExport` statements, so a `read` or `write` token is refused and
 * only an `admin`-scoped token — the owner set — reaches them. The download
 * itself is not a contract operation: `GET /exports/:exportId/download` is a
 * public signed route served beside the contract (see `apps/api`), the way
 * `POST /mcp` is.
 */
export const WorkspaceExportApi = HttpApiGroup.make('workspace-exports')
  .add(
    HttpApiEndpoint.post('request', '/workspaces/:slug/exports', {
      params: SlugParams,
      success: WorkspaceExport.pipe(HttpApiSchema.status(202)),
      error: WORKSPACE_ERRORS
    })
  )
  .add(
    HttpApiEndpoint.post(
      'download-link',
      '/workspaces/:slug/exports/:exportId/download-link',
      {
        params: ExportIdParams,
        success: WorkspaceExportDownloadLinkDto,
        error: [publicProblem(WorkspaceExportNotDownloadable), ...WORKSPACE_ERRORS]
      }
    )
  )
  .middleware(BearerAuth)
// #endregion feature:workspace-exports

export const AssistantApi = HttpApiGroup.make('assistant')
  .add(
    HttpApiEndpoint.post('answer', '/assistant/answer', {
      payload: AssistantPrompt,
      success: Schema.Struct({
        answer: AssistantReply.fields.answer,
        provider: AssistantProvider,
        modelId: AssistantReply.fields.modelId,
        usedTools: AssistantReply.fields.usedTools,
        assistantConfigured: Schema.Boolean
      }),
      error: [...PROTECTED_ERRORS, publicProblem(AssistantUnavailable)]
    })
  )
  .middleware(BearerAuth)

const McpToolDescriptor = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  inputSchema: Schema.Record(Schema.String, Schema.Unknown)
})

export const McpDiscovery = Schema.Struct({
  name: Schema.String,
  resources: Schema.Array(Schema.String),
  tools: Schema.Array(McpToolDescriptor)
})
export type McpDiscovery = typeof McpDiscovery.Type

export const McpApi = HttpApiGroup.make('mcp')
  .add(
    HttpApiEndpoint.get('discover', '/mcp/discovery', {
      success: McpDiscovery,
      error: PROTECTED_ERRORS
    })
  )
  .middleware(BearerAuth)

export const StarterApi = HttpApi.make('b2b-saas-starter')
  .add(HealthApi)
  .add(WorkspaceApi)
  .add(ApiTokenApi)
  .add(WebhookApi)
  // #region feature:workspace-exports
  .add(WorkspaceExportApi)
  // #endregion feature:workspace-exports
  .add(AssistantApi)
  .add(AssistantConversationsApi)
  .add(McpApi)
  .middleware(HttpApiMiddleware.ProblemDetails)
  .annotateMerge(
    OpenApi.annotations({
      title: 'B2B SaaS Starter API',
      version: '0.1.0',
      description:
        'Capability Interface surface for the starter. REST endpoints, MCP discovery (`GET /mcp/discovery`), and the assistant share the same capability layer. Workspace endpoints use API tokens. Private assistant conversations require member OAuth tokens issued for the assistant resource. `/health` is public.',
      servers: [{ url: '/', description: 'This worker' }]
    })
  )
