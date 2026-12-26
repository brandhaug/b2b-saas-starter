// oxlint-disable effect/noThrowStatement, effect/noNewError, effect/noGlobals, anti-slop/no-unknown-parameters, anti-slop/no-unsafe-dictionary-type -- developer-time SQL generation from fixed fixture literals: a bad row must abort the seed, drizzle's timestamp mode requires Date instances, and column values are typed by the Drizzle table at each call
import { Effect, Option, Schema } from 'effect'
import { getColumns, getTableName, type Table } from 'drizzle-orm'
import { account, user } from '@b2b-saas-starter/db/schema/auth'
import {
  apiTokens,
  webhookDeliveries,
  webhookDeliveryAttempts,
  webhookEndpoints
} from '@b2b-saas-starter/db/schema/developer-platform'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import {
  notificationPreferences,
  notifications
} from '@b2b-saas-starter/db/schema/notifications'
import { oauthClient, oauthConsent } from '@b2b-saas-starter/db/schema/oauth'
import {
  workspaceMembers,
  workspaceSsoConnections,
  workspaces
} from '@b2b-saas-starter/db/schema/workspaces'
import { workspaceSubscriptions } from '@b2b-saas-starter/db/schema/billing'
import { hashSha256, randomWebhookSecret } from './crypto.ts'
import {
  seedAccountCreatedAt,
  seedAccountPreferences,
  seedApiTokens,
  seedApiTokenValue,
  seedAuditEvents,
  seedDeliveries,
  seedDeliveryAttempts,
  seedMcpClientConnections,
  seedMcpClients,
  seedNotificationPreferences,
  seedNotifications,
  seedSsoConnections,
  seedSystemUsers,
  seedWebhookEndpoints
} from './seed-fixture.ts'
import {
  demoMemberIdentity,
  demoUserIdentity,
  seedMembers,
  seedWorkspaceRecord
} from './seed-identity.ts'

// mapToDriverValue only yields string | number | null for this schema; parse
// for that rather than probing, so anything else fails loudly here instead of
// silently serializing as '[object Object]'.
const decodeDriverNumber = Schema.decodeUnknownOption(Schema.Finite)
const decodeDriverString = Schema.decodeUnknownOption(Schema.String)

function quote(value: unknown): string {
  if (value === null) {
    return 'NULL'
  }
  const asNumber = decodeDriverNumber(value)
  if (Option.isSome(asNumber)) {
    return String(asNumber.value)
  }
  const asString = decodeDriverString(value)
  if (Option.isNone(asString)) {
    // JSON rather than `String(value)`: an object would stringify to
    // '[object Object]' and the message would name nothing useful.
    throw new TypeError(`unsupported driver value: ${JSON.stringify(value)}`)
  }
  return `'${asString.value.replaceAll("'", "''")}'`
}

// Insert statements are derived from the Drizzle schema: rows are keyed by the
// table's TS property names (a typo is a compile error), the SQL table and
// column names come from `getTableName`/`getColumns`, and values pass
// through each column's `mapToDriverValue` (JSON stringify, boolean → 0/1) —
// so a schema rename breaks the seed loudly at compile time instead of
// drifting silently against `packages/db`.
function insert<T extends Table>(
  table: T,
  row: { readonly [K in keyof T['_']['columns']]?: unknown }
): string {
  const columns = getColumns(table)
  const entries: Array<[string, string]> = Object.entries(row).map(([key, value]) => {
    const column = columns[key]
    if (column === undefined) {
      throw new Error(`seed: unknown column ${key} for table ${getTableName(table)}`)
    }
    if (value === null || value === undefined) {
      return [column.name, quote(null)]
    }
    return [column.name, quote(column.mapToDriverValue(value))]
  })
  return `INSERT OR REPLACE INTO ${getTableName(table)} (${entries.map(([name]) => name).join(', ')}) VALUES (${entries.map(([, value]) => value).join(', ')});`
}

const now = '2026-05-16T09:00:00.000Z'
const accountPreferencesById = new Map(
  seedAccountPreferences.map((preference) => [preference.userId, preference])
)

/**
 * Membership rows now carry a surrogate id (the organization plugin addresses
 * members by it). The seed runs `INSERT OR REPLACE`, so the id has to be
 * derived, not random, or a re-seed would stack duplicate rows.
 */
function membershipId(userId: string): string {
  return `mem_${userId}`
}

function workspaceRows(): ReadonlyArray<string> {
  return [
    insert(workspaces, {
      id: seedWorkspaceRecord.id,
      slug: seedWorkspaceRecord.slug,
      name: seedWorkspaceRecord.name,
      planId: seedWorkspaceRecord.planId,
      // Plugin-owned table: epoch integers, so the value has to be a Date.
      // `now` stays an ISO string for the starter's own text columns.
      createdAt: new Date(now),
      updatedAt: new Date(now)
    })
  ]
}

/** One `user` row per fixture account, membership or not: `/admin` lists them all. */
function userRows(): ReadonlyArray<string> {
  return seedSystemUsers.map((identity) => {
    const preferences = accountPreferencesById.get(identity.id)
    return insert(user, {
      id: identity.id,
      email: identity.email,
      name: identity.name,
      role: identity.systemRole,
      banned: identity.banned,
      emailVerified: true,
      locale: preferences?.locale ?? null,
      timeZone: preferences?.timeZone ?? null,
      createdAt: seedAccountCreatedAt,
      updatedAt: seedAccountCreatedAt
    })
  })
}

/** The membership half: only the accounts the fixture puts in the workspace. */
function membershipRows(): ReadonlyArray<string> {
  return seedMembers.map((member) =>
    insert(workspaceMembers, {
      id: membershipId(member.id),
      workspaceId: seedWorkspaceRecord.id,
      userId: member.id,
      role: member.role,
      createdAt: new Date(now)
    })
  )
}

/**
 * The two fixture identities that get a local sign-in: the demo owner (a system
 * admin, so `/admin` is reachable) and the plain `member` whose role-gated UI
 * differs from an owner's. Their user and membership rows come from
 * `userRows`/`membershipRows` like everyone else's — only the credential is
 * here. Both share the demo password: the point is to make both roles
 * reachable by hand, not to model two secrets.
 *
 * The account ids are fixed rather than derived, because the seed runs
 * `INSERT OR REPLACE` and a changed id would stack a second credential row.
 */
const credentialAccounts: ReadonlyArray<{
  readonly accountRowId: string
  readonly userId: string
}> = [
  { accountRowId: 'acc_demo_credential', userId: demoUserIdentity.id },
  { accountRowId: 'acc_member_credential', userId: demoMemberIdentity.id }
]

function credentialRows(demoPasswordHash: string): ReadonlyArray<string> {
  return credentialAccounts.map((credential) =>
    insert(account, {
      id: credential.accountRowId,
      accountId: credential.userId,
      providerId: 'credential',
      // better-auth 1.7 keys credential accounts on this synthetic issuer.
      issuer: 'local:credential',
      userId: credential.userId,
      password: demoPasswordHash,
      createdAt: seedAccountCreatedAt,
      updatedAt: seedAccountCreatedAt
    })
  )
}

/**
 * A linked social provider for the demo owner, so `/account` shows the
 * linked-providers surface on the seeded reference app: one provider row next
 * to the credential row, unlinkable because another sign-in method remains.
 * The account id names no real GitHub subject — signing in *as* it is not
 * possible, it is fixture state for the account page exactly like the seed
 * webhook endpoints are fixture state for the settings page.
 */
const linkedProviderAccounts: ReadonlyArray<{
  readonly accountRowId: string
  readonly userId: string
  readonly providerId: 'github' | 'google'
  readonly accountId: string
  readonly issuer: string
}> = [
  {
    accountRowId: 'acc_demo_github',
    userId: demoUserIdentity.id,
    providerId: 'github',
    accountId: '99000001',
    // GitHub exposes no OIDC issuer; better-auth keys its accounts on this
    // synthetic namespace (same value the live flow writes).
    issuer: 'local:oauth:github'
  }
]

function linkedProviderRows(): ReadonlyArray<string> {
  return linkedProviderAccounts.map((linked) =>
    insert(account, {
      id: linked.accountRowId,
      accountId: linked.accountId,
      providerId: linked.providerId,
      issuer: linked.issuer,
      userId: linked.userId,
      createdAt: seedAccountCreatedAt,
      updatedAt: seedAccountCreatedAt
    })
  )
}

function tokenRows(tokenHashes: ReadonlyArray<string>): ReadonlyArray<string> {
  return seedApiTokens.map((token, index) =>
    insert(apiTokens, {
      id: token.id,
      workspaceId: seedWorkspaceRecord.id,
      name: token.name,
      tokenPrefix: token.prefix,
      tokenHash: tokenHashes[index],
      scopes: token.scopes,
      lastUsedAt: token.lastUsedAt,
      expiresAt: token.expiresAt,
      replacedByTokenId: token.replacedByTokenId,
      revokedAt: null,
      createdAt: token.createdAt,
      createdByUserId: seedMembers[1]?.id ?? null
    })
  )
}

function webhookRows(): ReadonlyArray<string> {
  return seedWebhookEndpoints.map((endpoint) =>
    insert(webhookEndpoints, {
      id: endpoint.id,
      workspaceId: seedWorkspaceRecord.id,
      url: endpoint.url,
      description: 'Seed workspace webhook endpoint',
      signingSecret: randomWebhookSecret(),
      enabled: endpoint.enabled,
      events: endpoint.events,
      createdAt: now
    })
  )
}

/**
 * The delivery history rows behind the operator tooling: the failed seed
 * delivery and its evidence columns, so the deliveries drawer shows real
 * history with a replay button.
 */
function webhookDeliveryRows(): ReadonlyArray<string> {
  return seedDeliveries.map((delivery) =>
    insert(webhookDeliveries, {
      id: delivery.id,
      endpointId: delivery.endpointId,
      eventType: delivery.eventType,
      status: delivery.status,
      attempts: delivery.attempts,
      lastAttemptAt: delivery.lastAttemptAt,
      nextAttemptAt: delivery.nextAttemptAt ?? null,
      responseStatus: delivery.responseStatus,
      payload: delivery.payload,
      requestHeaders: delivery.requestHeaders,
      responseBody: delivery.responseBody,
      replayedFrom: null
    })
  )
}

/** `actorUserId` and `targetId` reach D1 exactly as the fixture carries them. */
function auditRows(): ReadonlyArray<string> {
  return seedAuditEvents.map((event) =>
    insert(auditEvents, {
      id: event.id,
      workspaceId: event.workspaceId ?? null,
      actorUserId: event.actorUserId,
      actorType: event.actorType,
      eventType: event.eventType,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: { seeded: true },
      createdAt: event.createdAt
    })
  )
}

/**
 * The fixture MCP Client and the demo owner's consent to it (ADR 0055). Both
 * tables are the OAuth provider's: epoch-integer dates, camelCase columns. The
 * consent's `referenceId` is the workspace the consent page picked.
 */
function mcpClientRows(): ReadonlyArray<string> {
  return [
    ...seedMcpClients.map((client) =>
      insert(oauthClient, {
        id: `oac_${client.clientId.replaceAll(/[^a-z0-9]/gi, '_').slice(-40)}`,
        clientId: client.clientId,
        name: client.name,
        uri: client.uri,
        clientDiscoveryId: 'cimd',
        disabled: false,
        scopes: ['openid', 'profile', 'email', 'offline_access', 'mcp:read'],
        clientCredentialsScopes: [],
        redirectUris: ['http://127.0.0.1:33418/oauth/callback'],
        tokenEndpointAuthMethod: 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
        responseTypes: ['code'],
        requirePKCE: true,
        dpopBoundAccessTokens: false,
        createdAt: new Date(now),
        updatedAt: new Date(now)
      })
    ),
    ...seedMcpClientConnections.map((connection) =>
      insert(oauthConsent, {
        id: connection.id,
        clientId: connection.client.clientId,
        userId: demoUserIdentity.id,
        referenceId: connection.workspace?.id ?? null,
        resources: connection.resources ?? null,
        scopes: connection.scopes,
        createdAt: new Date(connection.grantedAt),
        updatedAt: new Date(connection.grantedAt)
      })
    )
  ]
}

function readAt(read: boolean): string | null {
  if (read) {
    return now
  }
  return null
}

/**
 * The example OIDC connection's config blob is JSON exactly as the plugin
 * stores it; `enabled: false` keeps its domain from routing sign-ins (ADR 0069).
 */
function ssoConnectionRows(): ReadonlyArray<string> {
  return seedSsoConnections.map((connection) =>
    insert(workspaceSsoConnections, {
      id: `row_${connection.id}`,
      issuer: connection.issuer,
      oidcConfig: JSON.stringify({
        // A full example client id for the stored blob. The DTO only
        // ever carries the last four (the fixture's `7f2a`), so the
        // fixture cannot supply this — the value is for the local D1
        // row only.
        clientId: 'seed-client-7f2a',
        authorizationEndpoint: connection.oidc.authorizationEndpoint,
        tokenEndpoint: connection.oidc.tokenEndpoint,
        jwksEndpoint: connection.oidc.jwksEndpoint,
        userInfoEndpoint: connection.oidc.userInfoEndpoint ?? undefined
      }),
      samlConfig: null,
      userId: demoUserIdentity.id,
      providerId: connection.id,
      workspaceId: seedWorkspaceRecord.id,
      domain: connection.domain,
      enabled: connection.enabled,
      requireSso: connection.requireSso,
      defaultWorkspaceRole: connection.defaultWorkspaceRole,
      createdAt: new Date(connection.createdAt)
    })
  )
}

function notificationRows(): ReadonlyArray<string> {
  return seedNotifications.map((notification) =>
    insert(notifications, {
      id: notification.id,
      workspaceId: seedWorkspaceRecord.id,
      userId: null,
      kind: notification.kind,
      title: notification.title,
      message: notification.message,
      event: notification.event ?? null,
      readAt: readAt(notification.read),
      createdAt: notification.createdAt
    })
  )
}

/**
 * The Seed Workspace's simulated provider subscription: a customer, a seat
 * item, and the quantity its four members bill as on the per-seat Team plan.
 * Fixture values only — the workspace's Stripe state lives in
 * `workspace_subscriptions` and is written by provider events in production,
 * but the demo should render seat usage and (with Stripe configured) the
 * portal without anyone checking out first.
 */
function subscriptionRows(): ReadonlyArray<string> {
  return [
    insert(workspaceSubscriptions, {
      workspaceId: seedWorkspaceRecord.id,
      stripeCustomerId: 'cus_seed_starter_lab',
      stripeSubscriptionId: 'sub_seed_starter_lab',
      stripeSubscriptionItemId: 'si_seed_starter_lab',
      seatQuantity: seedMembers.length,
      // Billing reads the plan from this row, not from the workspace. The
      // column defaults describe a canceled Starter subscription.
      status: 'active',
      subscribedPlanId: seedWorkspaceRecord.planId,
      stripePriceId: 'price_seed_team',
      interval: 'month',
      currentPeriodStart: '2026-05-16T00:00:00.000Z',
      currentPeriodEnd: '2026-06-16T00:00:00.000Z',
      // Billing verifies a subscription only from a dated payment.
      lastPaymentAt: now,
      paymentVerified: true,
      updatedAt: now
    })
  ]
}

/**
 * One row per explicit choice. The id is derived from the
 * (user, kind) pair the unique index covers, so `INSERT OR REPLACE` re-seeds
 * in place instead of tripping the index.
 */
function notificationPreferenceRows(): ReadonlyArray<string> {
  return seedNotificationPreferences.map((preference) =>
    insert(notificationPreferences, {
      id: `npref_${preference.userId}_${preference.kind.replaceAll('.', '_')}`,
      userId: preference.userId,
      kind: preference.kind,
      channel: preference.channel,
      updatedAt: now
    })
  )
}

/**
 * The Seed Workspace as SQL, one statement per row. `scripts/seed.ts` runs it
 * against local and preview databases; the test harness runs it against its own
 * D1. The credential hash is the caller's, because this package never names
 * Better Auth.
 */
export const seedWorkspaceStatements = Effect.fn('SeedWorkspace.statements')(function* (
  credentialPasswordHash: string
) {
  const tokenHashes = yield* Effect.forEach(seedApiTokens, (token) =>
    // The registry's own hashing scheme.
    hashSha256(seedApiTokenValue(token))
  )
  return [
    ...workspaceRows(),
    ...userRows(),
    ...membershipRows(),
    ...credentialRows(credentialPasswordHash),
    ...linkedProviderRows(),
    ...tokenRows(tokenHashes),
    ...webhookRows(),
    ...ssoConnectionRows(),
    ...subscriptionRows(),
    ...webhookDeliveryRows(),
    ...seedDeliveryAttempts.map((attempt) => insert(webhookDeliveryAttempts, attempt)),
    ...mcpClientRows(),
    ...auditRows(),
    ...notificationRows(),
    ...notificationPreferenceRows()
  ]
})
