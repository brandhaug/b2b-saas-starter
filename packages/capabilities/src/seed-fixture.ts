import {
  ApiTokenId,
  UserId,
  WebhookDeliveryId,
  WebhookEndpointId,
  WorkspaceId
} from '@b2b-saas-starter/db/ids'
import { type AuditActorTypeValue } from '@b2b-saas-starter/db/enums'
import { DateTime, Duration } from 'effect'
import {
  type ApiToken,
  SEED_API_TOKEN,
  SEED_READONLY_API_TOKEN
} from './developer-platform/api-token-registry.ts'
import {
  type McpClientConnection,
  type McpClientSummary
} from './developer-platform/mcp-client-connections.ts'
import {
  type AuditEventType,
  type AuditTargetType
} from './governance/audit-event-taxonomy.ts'
import { type AccountPreferences } from './governance/account-preferences.ts'
import { type Notification } from './notifications/notification-feed.ts'
import {
  type NotificationChannel,
  type NotificationKind
} from './notifications/notification-kinds.ts'
import {
  type Json,
  type WebhookDeliveryAttempt,
  type WebhookDeliveryStatus,
  WEBHOOK_USER_AGENT
} from './developer-platform/webhook-delivery-plan.ts'
import {
  type SsoConnection,
  type SsoConnectionDetail
} from './governance/workspace-sso-connections.ts'
import { type SystemUserAccount } from './governance/platform-user-admin.ts'
import { demoUserIdentity, seedMembers, seedWorkspaceRecord } from './seed-identity.ts'

/**
 * The Seed Workspace's rows, as data. `seed-statements.ts` turns them into the
 * SQL that local development, previews, E2E and the test harness all load, so
 * every one of them reads the same workspace through the same D1 adapters. The
 * identity and roster live in `seed-identity.ts`, which browser code may import.
 */

export const seedSystemUsers: ReadonlyArray<SystemUserAccount> = [
  ...seedMembers.map((member) => ({
    id: member.id,
    name: member.name,
    email: member.email,
    systemRole: member.systemRole,
    banned: false
  })),
  // An account with no membership anywhere, so `/admin` lists a user who
  // belongs to no workspace.
  {
    id: UserId.make('usr_outsider'),
    name: 'No Workspaces',
    email: 'outsider@example.com',
    systemRole: 'user',
    banned: false
  }
]

/** Account preferences are part of the account fixture, so auth email tests
 * exercise a saved Bokmål recipient while the demo login remains English by
 * default. */
export const seedAccountPreferences: ReadonlyArray<
  AccountPreferences & { readonly userId: UserId }
> = seedSystemUsers.map((account) => {
  if (account.id === 'usr_martin') {
    return {
      userId: account.id,
      locale: 'nb',
      timeZone: 'Europe/Oslo'
    }
  }
  return {
    userId: account.id,
    locale: null,
    timeZone: null
  }
})

/** Creation and update time of every fixture account, in epoch seconds. */
export const seedAccountCreatedAt = 1_778_918_400

export const seedApiTokens: ReadonlyArray<ApiToken> = [
  {
    id: ApiTokenId.make('tok_docs'),
    name: 'Local admin token',
    prefix: SEED_API_TOKEN.slice(0, 17),
    scopes: ['read', 'write', 'admin'],
    expiresAt: null,
    replacedByTokenId: null,
    lastUsedAt: '2026-05-15T16:44:00.000Z',
    createdAt: '2026-05-12T11:15:00.000Z'
  },
  {
    id: ApiTokenId.make('tok_mcp'),
    name: 'MCP local client',
    prefix: SEED_READONLY_API_TOKEN.slice(0, 17),
    scopes: ['read'],
    expiresAt: null,
    replacedByTokenId: null,
    lastUsedAt: null,
    createdAt: '2026-05-14T08:20:00.000Z'
  }
]

/** Resolve fixture credentials by identity: list ordering must not change authority. */
export function seedApiTokenValue(token: ApiToken): string {
  if (token.id === 'tok_docs') {
    return SEED_API_TOKEN
  }
  if (token.id === 'tok_mcp') {
    return SEED_READONLY_API_TOKEN
  }
  return `${token.prefix}_token`
}

/**
 * The one MCP Client the fixture knows: a Client ID Metadata Document client
 * (its `clientId` is the HTTPS URL of that document), the shape every
 * interactive MCP client registers with (ADR 0068).
 */
const seedMcpClient: McpClientSummary = {
  clientId: 'https://mcp-client.example.com/oauth/client-metadata.json',
  name: 'Example MCP client',
  uri: 'https://mcp-client.example.com'
}

export const seedMcpClients: ReadonlyArray<McpClientSummary> = [seedMcpClient]

/**
 * The demo owner's standing consent to that client for the seed workspace —
 * what the account page's "Connected MCP clients" list shows in local dev.
 */
export const seedMcpClientConnections: ReadonlyArray<McpClientConnection> = [
  {
    id: 'con_example_mcp',
    resources: ['http://localhost:8787/mcp'],
    client: seedMcpClient,
    workspace: {
      id: seedWorkspaceRecord.id,
      slug: seedWorkspaceRecord.slug,
      name: seedWorkspaceRecord.name
    },
    scopes: ['openid', 'offline_access', 'mcp:read'],
    grantedAt: '2026-05-15T10:00:00.000Z'
  }
]

export const seedWebhookEndpoints: ReadonlyArray<{
  readonly id: WebhookEndpointId
  readonly url: string
  readonly enabled: boolean
  readonly events: ReadonlyArray<string>
}> = [
  {
    id: WebhookEndpointId.make('wh_release'),
    url: 'https://example.com/webhooks/starter',
    enabled: true,
    events: ['api_token.created']
  },
  {
    id: WebhookEndpointId.make('wh_billing'),
    url: 'https://billing.example.com/hooks/starter',
    enabled: false,
    events: ['webhook_endpoint.created']
  }
]

/**
 * The request header block the background worker posts with every delivery —
 * the same shape `apps/background` records onto the row, with the capability's
 * own `WEBHOOK_USER_AGENT`. Fixture helper so the seeded history reads like
 * the real thing.
 */
function seedDeliveryRequestHeaders(deliveryId: WebhookDeliveryId) {
  return {
    'content-type': 'application/json',
    'user-agent': WEBHOOK_USER_AGENT,
    'webhook-id': deliveryId,
    'webhook-timestamp': '1779501690',
    'webhook-signature': 'v1,fx9hFAmfEFgE6yiLjzfNkPFg70ScsuSWDiWh/XAZCZg='
  }
}

/**
 * The operator tooling's fixture history: one delivered attempt, one
 * retryable failure (with its payload and response evidence recorded), and
 * the two terminal outcomes — so the deliveries drawer, the attempt
 * timeline, the replay button, and `/admin`'s failed-delivery list all have
 * a real story to show in the Seed Workspace, on the landing demo and in
 * tests. The endpoint's projected success rate derives from these rows.
 */
export const seedDeliveries: ReadonlyArray<{
  readonly id: WebhookDeliveryId
  readonly endpointId: WebhookEndpointId
  readonly eventType: string
  readonly status: WebhookDeliveryStatus
  readonly attempts: number
  readonly lastAttemptAt: string
  readonly nextAttemptAt?: string
  readonly responseStatus: number
  readonly payload: Json
  readonly requestHeaders: Record<string, string>
  readonly responseBody: string
}> = [
  {
    id: WebhookDeliveryId.make('whd_seed_delivered_1'),
    endpointId: WebhookEndpointId.make('wh_release'),
    eventType: 'api_token.created',
    status: 'delivered',
    attempts: 2,
    lastAttemptAt: '2026-05-16T07:02:00.000Z',
    responseStatus: 200,
    payload: { tokenId: 'tok_mcp', name: 'MCP local client' },
    requestHeaders: seedDeliveryRequestHeaders(
      WebhookDeliveryId.make('whd_seed_delivered_1')
    ),
    responseBody: ''
  },
  {
    id: WebhookDeliveryId.make('whd_seed_failed'),
    endpointId: WebhookEndpointId.make('wh_release'),
    eventType: 'api_token.created',
    status: 'failed',
    attempts: 2,
    lastAttemptAt: '2026-05-16T08:41:30.000Z',
    responseStatus: 500,
    nextAttemptAt: '2026-05-16T08:42:00.000Z',
    payload: { tokenId: 'tok_docs', name: 'Docs automation' },
    requestHeaders: seedDeliveryRequestHeaders(
      WebhookDeliveryId.make('whd_seed_failed')
    ),
    responseBody: 'upstream connect error'
  },
  {
    // The dead-letter rung on the enabled endpoint: the receiver gave up
    // after six attempts, matching the fixture notification's story. This is
    // the row `/admin` can replay.
    id: WebhookDeliveryId.make('whd_seed_dead_lettered'),
    endpointId: WebhookEndpointId.make('wh_release'),
    eventType: 'api_token.created',
    status: 'dead_lettered',
    attempts: 6,
    lastAttemptAt: '2026-05-16T09:12:00.000Z',
    responseStatus: 503,
    payload: { tokenId: 'tok_docs', name: 'Docs automation' },
    requestHeaders: seedDeliveryRequestHeaders(
      WebhookDeliveryId.make('whd_seed_dead_lettered')
    ),
    responseBody: 'service unavailable'
  },
  {
    // The permanent rung on the disabled endpoint: the receiver answered
    // 410 once and the endpoint has since been turned off, so `/admin`'s
    // replay affordance refuses with the reason — the state an operator
    // must resolve in the workspace before this row can move again.
    id: WebhookDeliveryId.make('whd_seed_perm_failed'),
    endpointId: WebhookEndpointId.make('wh_billing'),
    eventType: 'webhook_endpoint.created',
    status: 'failed_permanent',
    attempts: 1,
    lastAttemptAt: '2026-05-16T08:55:00.000Z',
    responseStatus: 410,
    payload: { url: 'https://billing.example.com/hooks/starter' },
    requestHeaders: seedDeliveryRequestHeaders(
      WebhookDeliveryId.make('whd_seed_perm_failed')
    ),
    responseBody: 'gone'
  }
]

/** One coherent retry history per fixture delivery. */
export const seedDeliveryAttempts: ReadonlyArray<WebhookDeliveryAttempt> =
  seedDeliveries.flatMap((delivery) => {
    const history: Array<WebhookDeliveryAttempt> = Array.from(
      { length: delivery.attempts },
      (_, index) => {
        const attempts = index + 1
        const final = attempts === delivery.attempts
        let status = 'failed'
        let responseStatus: number | null = 503
        let responseBody: string | null = 'service unavailable'
        let durationMs = 180
        if (final) {
          if (delivery.status !== 'dead_lettered') {
            status = delivery.status
          }
          responseStatus = delivery.responseStatus
          responseBody = delivery.responseBody
        }
        let failureReason: string | null = `http_${responseStatus}`
        if (status === 'delivered') {
          durationMs = 42
          failureReason = null
        }
        return {
          id: `${delivery.id}_http_${attempts}`,
          deliveryId: delivery.id,
          attempts,
          phase: 'http',
          status,
          attemptedAt: DateTime.formatIso(
            DateTime.subtractDuration(
              DateTime.makeUnsafe(delivery.lastAttemptAt),
              Duration.seconds((delivery.attempts - attempts) * 30)
            )
          ),
          durationMs,
          failureReason,
          responseStatus,
          requestHeaders: delivery.requestHeaders,
          responseBody
        }
      }
    )
    if (delivery.status === 'dead_lettered') {
      history.push({
        id: `${delivery.id}_terminal`,
        deliveryId: delivery.id,
        attempts: delivery.attempts,
        phase: 'terminal',
        status: 'dead_lettered',
        attemptedAt: delivery.lastAttemptAt,
        durationMs: null,
        failureReason: 'retries_exhausted',
        responseStatus: null,
        requestHeaders: null,
        responseBody: null
      })
    }
    return history
  })

export const seedAuditEvents: ReadonlyArray<{
  readonly id: string
  readonly actorType: AuditActorTypeValue
  readonly eventType: AuditEventType
  readonly targetType: AuditTargetType
  readonly targetId: string | null
  readonly actorUserId: UserId | null
  /** Absent on system-level events, which never appear in a workspace trail. */
  readonly workspaceId?: WorkspaceId
  readonly createdAt: string
}> = [
  {
    id: 'aud_admin',
    actorType: 'user',
    eventType: 'system_admin.user_role_changed',
    targetType: 'user',
    targetId: 'usr_dev',
    actorUserId: UserId.make('usr_martin'),
    createdAt: '2026-05-15T12:10:00.000Z'
  },
  // One completed impersonation (ADR 0054), so `/admin`'s trail and the
  // showcase show the start/stop pair against the same admin and target.
  {
    id: 'aud_impersonation_started',
    actorType: 'user',
    eventType: 'system_admin.impersonation_started',
    targetType: 'user',
    targetId: 'usr_dev',
    actorUserId: UserId.make('usr_martin'),
    createdAt: '2026-05-15T13:00:00.000Z'
  },
  {
    id: 'aud_impersonation_stopped',
    actorType: 'user',
    eventType: 'system_admin.impersonation_stopped',
    targetType: 'user',
    targetId: 'usr_dev',
    actorUserId: UserId.make('usr_martin'),
    createdAt: '2026-05-15T13:12:00.000Z'
  },
  // System-level like the two-factor changes it sits beside: a passkey add is
  // account security, not workspace activity, so it carries no workspace.
  {
    id: 'aud_passkey',
    actorType: 'user',
    eventType: 'auth.passkey_added',
    targetType: 'user',
    targetId: 'usr_demo',
    actorUserId: UserId.make('usr_demo'),
    createdAt: '2026-05-15T09:30:00.000Z'
  },
  {
    id: 'aud_token',
    actorType: 'user',
    eventType: 'api_token.created',
    targetType: 'api_token',
    targetId: 'tok_ops',
    actorUserId: UserId.make('usr_ops'),
    // Workspace-scoped events carry their workspace so the per-workspace
    // audit page has something to show.
    workspaceId: WorkspaceId.make('wrk_starter'),
    createdAt: '2026-05-14T08:20:00.000Z'
  },
  {
    id: 'aud_mcp_consent',
    actorType: 'user',
    eventType: 'mcp_client.consent_granted',
    targetType: 'mcp_client',
    targetId: 'https://mcp-client.example.com/oauth/client-metadata.json',
    actorUserId: UserId.make('usr_demo'),
    workspaceId: WorkspaceId.make('wrk_starter'),
    createdAt: '2026-05-15T10:00:00.000Z'
  },
  {
    id: 'aud_export',
    actorType: 'system',
    eventType: 'workspace.export_completed',
    targetType: 'workspace_export',
    targetId: 'exp_seed_ready',
    actorUserId: null,
    workspaceId: WorkspaceId.make('wrk_starter'),
    createdAt: '2026-05-16T07:30:05.000Z'
  },
  {
    id: 'aud_magic_link',
    actorType: 'user',
    eventType: 'auth.sign_in',
    targetType: 'session',
    // A session the magic link opened; no fixture row exists for it.
    targetId: null,
    actorUserId: UserId.make('usr_demo'),
    // Stands for the magic-link Local Auth Path: the auth-catchall audit rows
    // write `method: 'magic-link'` into the event's metadata (which the wire
    // shape deliberately does not surface — same for every producer).
    createdAt: '2026-05-13T09:45:00.000Z'
  }
]

export const seedNotifications: ReadonlyArray<Notification> = [
  {
    id: 'not_export',
    kind: 'announcement',
    title: 'Workspace export ready',
    message: 'Your export of Starter Lab is ready to download from workspace settings.',
    createdAt: '2026-05-16T07:30:05.000Z',
    read: false
  },
  {
    id: 'not_email',
    kind: 'announcement',
    title: 'Cloudflare Email needs configuration',
    message: 'Set CLOUDFLARE_EMAIL_FROM before enabling real email delivery.',
    createdAt: '2026-05-16T08:10:00.000Z',
    read: false
  },
  {
    id: 'not_webhook',
    kind: 'webhook.delivery_failed',
    title: 'Webhook delivery gave up',
    message:
      'https://example.com/webhooks/starter rejected api_token.created after six attempts.',
    event: {
      type: 'webhook.dead_letter',
      endpointUrl: 'https://example.com/webhooks/starter',
      eventType: 'api_token.created',
      attempts: 6
    },
    createdAt: '2026-05-16T07:30:00.000Z',
    read: false
  },
  {
    id: 'not_token',
    kind: 'api_token.created',
    title: 'API token created',
    message: 'Ops Lead minted "MCP local client" with read and write scopes.',
    event: {
      type: 'api_token.created',
      actorName: 'Ops Lead',
      tokenName: 'MCP local client',
      scopes: 'read and write'
    },
    createdAt: '2026-05-16T06:00:00.000Z',
    read: true
  },
  {
    id: 'not_token_call',
    kind: 'announcement',
    title: 'API token created',
    message: 'MCP local client can now call the workspace API.',
    createdAt: '2026-05-14T08:20:00.000Z',
    read: true
  },
  {
    id: 'not_billing',
    kind: 'billing.plan_changed',
    title: 'Plan changed to Team',
    message: 'The workspace now serves the Team plan limits.',
    event: { type: 'billing.plan_changed', planName: 'Team' },
    createdAt: '2026-05-13T10:05:00.000Z',
    read: true
  },
  {
    id: 'not_rotation',
    kind: 'announcement',
    title: 'Signing secret rotated',
    message: 'Rotate the verifier before the grace window closes.',
    createdAt: '2026-05-12T09:30:00.000Z',
    read: false
  },
  {
    id: 'not_invite',
    kind: 'workspace_member.joined',
    title: 'Invitation accepted',
    message: 'Product Engineer joined Starter Lab as a member.',
    event: {
      type: 'workspace_member.joined',
      memberName: 'Product Engineer',
      workspaceName: 'Starter Lab',
      role: 'member'
    },
    createdAt: '2026-05-11T14:45:00.000Z',
    read: true
  }
]

/**
 * One **disabled** example SSO connection, so the settings UI shows a
 * populated state in the demo. Disabled is the load-bearing part: the row
 * exists, but `resolveRouting` ignores it, so no sign-in is ever intercepted
 * (ADR 0069's routing rule). The domain matches none of the fixture member
 * addresses either — belt and braces for a demo row that is never enabled.
 */
export const seedSsoConnections: ReadonlyArray<
  SsoConnection & { readonly oidc: NonNullable<SsoConnectionDetail['oidc']> }
> = [
  {
    id: 'sso_example_oidc',
    protocol: 'oidc',
    domain: 'acme-corp.example',
    issuer: 'https://login.acme-corp.example',
    enabled: false,
    requireSso: false,
    defaultWorkspaceRole: 'member',
    clientIdLastFour: '7f2a',
    createdAt: '2026-05-15T09:30:00.000Z',
    oidc: {
      authorizationEndpoint: 'https://login.acme-corp.example/authorize',
      tokenEndpoint: 'https://login.acme-corp.example/token',
      jwksEndpoint: 'https://login.acme-corp.example/jwks',
      userInfoEndpoint: 'https://login.acme-corp.example/userinfo'
    }
  }
]

/**
 * The demo owner's explicit choices, one per channel, so the `/account`
 * preferences section shows a mix on first load: a security kind moved to the
 * digest, a digest kind moved to instant, and announcements turned off. Every
 * other kind stays on its default. The D1 seed writes exactly these rows.
 */
export const seedNotificationPreferences: ReadonlyArray<{
  readonly userId: UserId
  readonly kind: NotificationKind
  readonly channel: NotificationChannel
}> = [
  { userId: demoUserIdentity.id, kind: 'api_token.created', channel: 'digest' },
  { userId: demoUserIdentity.id, kind: 'webhook.delivery_failed', channel: 'instant' },
  { userId: demoUserIdentity.id, kind: 'announcement', channel: 'off' }
]
