import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken
} from '@b2b-saas-starter/db/schema/oauth'
import { Database } from '@b2b-saas-starter/db/service'
import { LiveMcpClientConnections } from './mcp-client-connections.live.ts'
import { Effect, Layer } from 'effect'
import { eq, inArray } from 'drizzle-orm'
import { describe, expect, layer } from '@effect/vitest'

import { AuditEventLog } from '../governance/audit-event-log.ts'
import { mcpClientConnectionsContractCases } from './mcp-client-connections.contract.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'
import { McpClientConnections } from './mcp-client-connections.ts'

// oxlint-disable-next-line effect/noGlobals -- fixture literal, not runtime time
const grantedAt = new Date('2026-08-20T10:00:00.000Z')
// oxlint-disable-next-line effect/noGlobals -- fixture literal, not runtime time
const farFuture = new Date('2027-01-01T00:00:00.000Z')

const CLIENT_ID = 'https://mcp-client.live.test/oauth/client-metadata.json'
/** A client whose registration was disabled after its consent was granted. */
const DISABLED_CLIENT_ID = 'https://retired.live.test/oauth/client-metadata.json'
/** The contract's grant has been re-consented twice; its binding must say so. */
const CONTRACT_GRANT_VERSION = 2

const insertClients = Effect.gen(function* () {
  const db = yield* Database
  yield* db
    .insert(oauthClient)
    .values([
      {
        id: 'oac_live',
        clientId: CLIENT_ID,
        name: 'Live MCP client',
        uri: 'https://mcp-client.live.test',
        redirectUris: ['http://127.0.0.1:33418/callback']
      },
      {
        id: 'oac_live_disabled',
        clientId: DISABLED_CLIENT_ID,
        name: 'Retired MCP client',
        uri: 'https://retired.live.test',
        redirectUris: ['http://127.0.0.1:33418/callback'],
        disabled: true
      }
    ])
    .onConflictDoNothing()
})

const insertContractGrantRows = Effect.gen(function* () {
  const db = yield* Database
  yield* insertClients
  yield* db
    .insert(oauthConsent)
    .values([
      {
        id: 'con_live_contract',
        clientId: CLIENT_ID,
        userId: UserId.make('usr_joiner'),
        referenceId: WorkspaceId.make('wrk_live'),
        scopes: ['mcp:read', 'offline_access'],
        grantVersion: CONTRACT_GRANT_VERSION,
        createdAt: grantedAt,
        updatedAt: grantedAt
      },
      // A consent as real as the one above, on a client that has since been
      // disabled: `getGrant` must stop honouring it.
      {
        id: 'con_live_disabled_client',
        clientId: DISABLED_CLIENT_ID,
        userId: UserId.make('usr_joiner'),
        referenceId: WorkspaceId.make('wrk_live'),
        scopes: ['mcp:read'],
        createdAt: grantedAt,
        updatedAt: grantedAt
      }
    ])
    .onConflictDoNothing()
})

/** The rows the OAuth provider would have written during an authorization. */
const insertConsentRows = Effect.gen(function* () {
  const db = yield* Database
  yield* insertClients
  yield* db.insert(oauthConsent).values([
    {
      id: 'con_live_owner',
      clientId: CLIENT_ID,
      userId: UserId.make('usr_owner'),
      referenceId: WorkspaceId.make('wrk_live'),
      scopes: ['mcp:read', 'offline_access'],
      createdAt: grantedAt,
      updatedAt: grantedAt
    },
    // Another user's consent to the same client: revoke must never reach it.
    {
      id: 'con_live_outsider',
      clientId: CLIENT_ID,
      userId: UserId.make('usr_outsider'),
      referenceId: WorkspaceId.make('wrk_other'),
      scopes: ['mcp:read'],
      createdAt: grantedAt,
      updatedAt: grantedAt
    }
  ])
  yield* db.insert(oauthRefreshToken).values([
    {
      id: 'ort_live_owner',
      token: 'rt_owner',
      clientId: CLIENT_ID,
      userId: UserId.make('usr_owner'),
      referenceId: WorkspaceId.make('wrk_live'),
      scopes: ['mcp:read', 'offline_access'],
      expiresAt: farFuture
    },
    {
      id: 'ort_live_outsider',
      token: 'rt_outsider',
      clientId: CLIENT_ID,
      userId: UserId.make('usr_outsider'),
      referenceId: WorkspaceId.make('wrk_other'),
      scopes: ['mcp:read'],
      expiresAt: farFuture
    }
  ])
  yield* db.insert(oauthAccessToken).values({
    id: 'oat_live_owner',
    token: 'at_owner',
    clientId: CLIENT_ID,
    userId: UserId.make('usr_owner'),
    referenceId: WorkspaceId.make('wrk_live'),
    refreshId: 'ort_live_owner',
    scopes: ['mcp:read', 'offline_access'],
    expiresAt: farFuture
  })
})

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live mcp client connections',
  (it) => {
    describe('list, describe, revoke', () => {
      it.effect(
        "lists a user's consents with the client and workspace resolved, and revokes one with its tokens",
        () =>
          Effect.gen(function* () {
            yield* insertConsentRows

            const described = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(McpClientConnections, (connections) =>
                connections.describeClient(CLIENT_ID)
              )
            )
            expect(described).toEqual({
              clientId: CLIENT_ID,
              name: 'Live MCP client',
              uri: 'https://mcp-client.live.test'
            })

            const listed = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(McpClientConnections, (connections) =>
                connections.listForUser(UserId.make('usr_owner'))
              )
            )
            expect(listed).toEqual([
              {
                id: 'con_live_owner',
                client: {
                  clientId: CLIENT_ID,
                  name: 'Live MCP client',
                  uri: 'https://mcp-client.live.test'
                },
                workspace: { id: 'wrk_live', slug: 'live-lab', name: 'Live Lab' },
                scopes: ['mcp:read', 'offline_access'],
                grantedAt: grantedAt.toISOString()
              }
            ])

            // Another user's id for this consent matches nothing.
            const foreign = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(McpClientConnections, (connections) =>
                connections.revoke({
                  userId: UserId.make('usr_outsider'),
                  connectionId: 'con_live_owner'
                })
              )
            )
            expect(foreign).toBe(false)

            const revoked = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(McpClientConnections, (connections) =>
                connections.revoke({
                  userId: UserId.make('usr_owner'),
                  connectionId: 'con_live_owner'
                })
              )
            )
            expect(revoked).toBe(true)

            const db = yield* Database
            const consents = yield* db
              .select()
              .from(oauthConsent)
              .where(inArray(oauthConsent.id, ['con_live_owner', 'con_live_outsider']))
            expect(consents.map((row) => row.id)).toEqual(['con_live_outsider'])
            const refreshTokens = yield* db.select().from(oauthRefreshToken)
            expect(
              refreshTokens.find((row) => row.id === 'ort_live_owner')?.revoked
            ).toBeInstanceOf(Date)
            // The other user's token is untouched.
            expect(
              refreshTokens.find((row) => row.id === 'ort_live_outsider')?.revoked
            ).toBeNull()
            const accessTokens = yield* db
              .select()
              .from(oauthAccessToken)
              .where(eq(oauthAccessToken.id, 'oat_live_owner'))
            expect(accessTokens[0]?.revoked).toBeInstanceOf(Date)

            const events = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(AuditEventLog, (log) => log.list())
            )
            const revokedEvent = events.items.find(
              (event) => event.eventType === 'mcp_client.consent_revoked'
            )
            expect(revokedEvent?.targetType).toBe('mcp_client')
            expect(revokedEvent?.targetId).toBe(CLIENT_ID)
            expect(revokedEvent?.actor).toBe('Owner One')

            // Revoking again finds nothing: no phantom audit row.
            const again = yield* inWorkspace(
              'live-lab',
              Effect.flatMap(McpClientConnections, (connections) =>
                connections.revoke({
                  userId: UserId.make('usr_owner'),
                  connectionId: 'con_live_owner'
                })
              )
            )
            expect(again).toBe(false)
          })
      )

      it.effect(
        'revokes the current grant when the user re-consents after the revoke lookup',
        () =>
          inWorkspace(
            'live-lab',
            Effect.gen(function* () {
              yield* insertClients
              const db = yield* Database
              const audit = yield* AuditEventLog
              const connectionId = 'con_race'
              const userId = UserId.make('usr_owner')
              const grant = {
                clientId: CLIENT_ID,
                userId,
                referenceId: WorkspaceId.make('wrk_other'),
                scopes: ['mcp:read']
              }
              yield* db.insert(oauthConsent).values({
                ...grant,
                id: connectionId,
                createdAt: grantedAt,
                updatedAt: grantedAt
              })
              yield* db.insert(oauthRefreshToken).values({
                ...grant,
                id: 'rt_race',
                token: 'rt_race',
                expiresAt: farFuture
              })
              yield* db.insert(oauthAccessToken).values({
                ...grant,
                id: 'at_race',
                token: 'at_race',
                refreshId: 'rt_race',
                expiresAt: farFuture
              })
              const tokens = Effect.gen(function* () {
                const [refresh] = yield* db
                  .select()
                  .from(oauthRefreshToken)
                  .where(eq(oauthRefreshToken.id, 'rt_race'))
                const [access] = yield* db
                  .select()
                  .from(oauthAccessToken)
                  .where(eq(oauthAccessToken.id, 'at_race'))
                return [refresh?.revoked, access?.revoked]
              })
              let changed = false
              const competing = Layer.succeed(AuditEventLog, {
                ...audit,
                prepareRecord: (event, condition) =>
                  Effect.gen(function* () {
                    if (changed) {
                      expect(yield* tokens.pipe(Effect.orDie)).toEqual([null, null])
                    } else {
                      changed = true
                      yield* db
                        .update(oauthConsent)
                        .set({ scopes: ['mcp:read', 'mcp:write'] })
                        .where(eq(oauthConsent.id, connectionId))
                        .pipe(Effect.orDie)
                    }
                    return yield* audit.prepareRecord(event, condition)
                  })
              })
              const revoked = yield* Effect.flatMap(McpClientConnections, (service) =>
                service.revoke({ userId, connectionId })
              ).pipe(
                Effect.provide(
                  LiveMcpClientConnections().pipe(Layer.provide(competing))
                )
              )
              expect(revoked).toBe(true)
              expect(yield* tokens).toEqual([expect.any(Date), expect.any(Date)])
              expect(
                yield* db
                  .select()
                  .from(oauthConsent)
                  .where(eq(oauthConsent.id, connectionId))
              ).toEqual([])
              const events = yield* db
                .select()
                .from(auditEvents)
                .where(eq(auditEvents.workspaceId, grant.referenceId))
              expect(
                events.filter(
                  (event) => event.eventType === 'mcp_client.consent_revoked'
                )
              ).toMatchObject([
                { targetId: CLIENT_ID, metadata: { scopes: ['mcp:read', 'mcp:write'] } }
              ])
            })
          )
      )

      // The contract cases. The revoke-with-tokens flow above stays in this
      // file, since its rows are the provider's writes.
      const contractGrants = {
        active: {
          userId: UserId.make('usr_joiner'),
          clientId: CLIENT_ID,
          workspaceId: WorkspaceId.make('wrk_live'),
          binding: `con_live_contract:${String(CONTRACT_GRANT_VERSION)}`,
          scopes: ['mcp:read', 'offline_access']
        },
        disabledClient: {
          userId: UserId.make('usr_joiner'),
          clientId: DISABLED_CLIENT_ID,
          workspaceId: WorkspaceId.make('wrk_live')
        }
      }
      for (const contractCase of mcpClientConnectionsContractCases(contractGrants)) {
        it.effect(contractCase.name, () =>
          Effect.flatMap(insertContractGrantRows, () =>
            inWorkspace('live-lab', contractCase.assert)
          )
        )
      }

      it.effect('revokes the tokens of a consent that named no workspace', () =>
        Effect.gen(function* () {
          const db = yield* Database
          yield* insertClients
          yield* db.insert(oauthConsent).values({
            id: 'con_live_anonymous',
            clientId: CLIENT_ID,
            userId: UserId.make('usr_owner'),
            referenceId: null,
            scopes: ['mcp:read'],
            createdAt: grantedAt,
            updatedAt: grantedAt
          })
          yield* db.insert(oauthRefreshToken).values({
            id: 'ort_live_anonymous',
            token: 'rt_anonymous',
            clientId: CLIENT_ID,
            userId: UserId.make('usr_owner'),
            referenceId: null,
            scopes: ['mcp:read'],
            expiresAt: farFuture
          })

          const revoked = yield* inWorkspace(
            'live-lab',
            Effect.flatMap(McpClientConnections, (connections) =>
              connections.revoke({
                userId: UserId.make('usr_owner'),
                connectionId: 'con_live_anonymous'
              })
            )
          )
          expect(revoked).toBe(true)

          const refreshTokens = yield* db.select().from(oauthRefreshToken)
          expect(
            refreshTokens.find((row) => row.id === 'ort_live_anonymous')?.revoked
          ).toBeInstanceOf(Date)
        })
      )

      it.effect('revokes a consent whose workspace has since been deleted', () =>
        Effect.gen(function* () {
          const db = yield* Database
          // The consent's reference names a workspace that does not exist —
          // the state a workspace deletion leaves behind, since `referenceId`
          // is deliberately FK-free. The revoke must still succeed and the
          // audit row must carry no workspace: `audit_events.workspace_id`
          // cascades, so replaying the dead id here would fail the whole
          // batch and leave the consent permanently un-revocable.
          yield* insertClients
          yield* db.insert(oauthConsent).values({
            id: 'con_live_ghost',
            clientId: CLIENT_ID,
            userId: UserId.make('usr_owner'),
            referenceId: WorkspaceId.make('wrk_deleted'),
            scopes: ['mcp:read'],
            createdAt: grantedAt,
            updatedAt: grantedAt
          })

          const before = new Set(
            (yield* db.select({ id: auditEvents.id }).from(auditEvents)).map(
              (row) => row.id
            )
          )
          const revoked = yield* inWorkspace(
            'live-lab',
            Effect.flatMap(McpClientConnections, (connections) =>
              connections.revoke({
                userId: UserId.make('usr_owner'),
                connectionId: 'con_live_ghost'
              })
            )
          )
          expect(revoked).toBe(true)

          const consents = yield* db
            .select()
            .from(oauthConsent)
            .where(eq(oauthConsent.id, 'con_live_ghost'))
          expect(consents).toEqual([])
          const events = yield* db.select().from(auditEvents)
          const newEvents = events.filter(
            (event) =>
              !before.has(event.id) &&
              event.eventType === 'mcp_client.consent_revoked' &&
              event.workspaceId === null
          )
          expect(newEvents.map((event) => event.targetId)).toEqual([CLIENT_ID])
        })
      )
    })
  }
)
