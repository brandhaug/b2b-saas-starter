import { type UserId, type WorkspaceId } from '@b2b-saas-starter/db/ids'
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken
} from '@b2b-saas-starter/db/schema/oauth'
import { workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database, type RawD1 } from '@b2b-saas-starter/db/service'
import { DateTime, Effect, Layer } from 'effect'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'
import { type AnySQLiteColumn } from 'drizzle-orm/sqlite-core'

import { AuditEventLog, recordCompletedAudit } from '../governance/audit-event-log.ts'
import {
  recordSecurityEvidence,
  type SecurityEvidenceSink
} from '../governance/security-recovery-evidence.ts'
import { auditedMutations } from '../governance/audited-mutation.ts'
import { orUnavailable } from '@b2b-saas-starter/failure/capability'
import {
  consentGrantedAuditEvent,
  consentRevokedAuditEvent,
  McpClientConnections,
  type McpClientConnection,
  type McpClientSummary
} from './mcp-client-connections.ts'

const unavailable = orUnavailable('mcp-client-connections')

/** The client half of a connection. `clientId` comes from the consent row — NOT NULL there — so it never needs a fallback; only the joined client's display fields can be missing. */
function toClientSummary(
  clientId: string,
  row: typeof oauthClient.$inferSelect | null
): McpClientSummary {
  return {
    clientId,
    name: row?.name ?? null,
    uri: row?.uri ?? null
  }
}

/**
 * The tokens a consent minted: same client, same user, same workspace
 * reference. Revoking marks them rather than deleting, which is what the
 * provider's own revocation endpoint does and what its token lookups filter on.
 */
function consentTokenWhere(
  table: {
    readonly clientId: AnySQLiteColumn
    readonly userId: AnySQLiteColumn
    readonly referenceId: AnySQLiteColumn
    readonly revoked: AnySQLiteColumn
  },
  consent: {
    readonly clientId: string
    readonly userId: UserId
    readonly referenceId: WorkspaceId | null
  }
) {
  const conditions = [
    eq(table.clientId, consent.clientId),
    eq(table.userId, consent.userId),
    isNull(table.revoked)
  ]
  if (consent.referenceId === null) {
    conditions.push(isNull(table.referenceId))
  } else {
    conditions.push(eq(table.referenceId, consent.referenceId))
  }
  return and(...conditions)
}

export function LiveMcpClientConnections(
  securityEvidence?: SecurityEvidenceSink
): Layer.Layer<McpClientConnections, never, Database | RawD1 | AuditEventLog> {
  return Layer.effect(McpClientConnections)(
    Effect.gen(function* () {
      const db = yield* Database
      const audit = yield* AuditEventLog
      // The shared mutate+audit combinator (governance/audited-mutation.ts):
      // one D1 batch, with audit gated by the winning mutation.
      const auditedMutation = yield* auditedMutations({
        prepareAuditRecord: audit.prepareRecord,
        unavailable
      })

      return {
        getGrant: Effect.fn('McpClientConnections.getGrant')(function* (input) {
          const [grant] = yield* unavailable(
            db
              .select({
                id: oauthConsent.id,
                version: oauthConsent.grantVersion,
                scopes: oauthConsent.scopes,
                resources: oauthConsent.resources
              })
              .from(oauthConsent)
              .innerJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
              .where(
                and(
                  eq(oauthConsent.userId, input.userId),
                  eq(oauthConsent.clientId, input.clientId),
                  eq(oauthConsent.referenceId, input.workspaceId),
                  eq(oauthClient.disabled, false)
                )
              )
              .limit(1)
          )
          if (
            !grant ||
            (input.resource !== undefined && !grant.resources?.includes(input.resource))
          ) {
            return null
          }
          return { binding: `${grant.id}:${grant.version}`, scopes: grant.scopes }
        }),
        describeClient: (clientId) =>
          unavailable(
            db
              .select()
              .from(oauthClient)
              .where(eq(oauthClient.clientId, clientId))
              .limit(1)
          ).pipe(
            Effect.map((rows) => {
              const row = rows[0]
              if (row === undefined) {
                return null
              }
              return toClientSummary(row.clientId, row)
            })
          ),
        listForUser: (userId) =>
          unavailable(
            db
              .select({
                consent: oauthConsent,
                client: oauthClient,
                workspace: workspaces
              })
              .from(oauthConsent)
              .leftJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
              .leftJoin(workspaces, eq(oauthConsent.referenceId, workspaces.id))
              .where(eq(oauthConsent.userId, userId))
              .orderBy(desc(oauthConsent.createdAt))
          ).pipe(
            Effect.map((rows) =>
              rows.map((row): McpClientConnection => {
                let workspace: McpClientConnection['workspace'] = null
                if (row.workspace !== null) {
                  workspace = {
                    id: row.workspace.id,
                    slug: row.workspace.slug,
                    name: row.workspace.name
                  }
                }
                const connection: McpClientConnection = {
                  id: row.consent.id,
                  client: toClientSummary(row.consent.clientId, row.client),
                  workspace,
                  scopes: row.consent.scopes,
                  grantedAt: row.consent.createdAt.toISOString()
                }
                if (row.consent.resources !== null) {
                  Object.assign(connection, { resources: row.consent.resources })
                }
                return connection
              })
            )
          ),
        recordGrant: (input) =>
          recordCompletedAudit(
            audit,
            consentGrantedAuditEvent(input),
            'mcp_client_connections.grant'
          ),
        revoke: Effect.fn('McpClientConnections.revoke')(function* (input) {
          // Re-consent updates the grant in place. A lost claim must read
          // the current scopes before trying again. A deleted grant is absent.
          for (let attempt = 0; attempt < 3; attempt++) {
            // A consent can outlive its workspace. A dangling reference
            // would violate the audit FK and roll back the revocation.
            const rows = yield* unavailable(
              db
                .select({ consent: oauthConsent, workspaceId: workspaces.id })
                .from(oauthConsent)
                .leftJoin(workspaces, eq(oauthConsent.referenceId, workspaces.id))
                .where(
                  and(
                    eq(oauthConsent.id, input.connectionId),
                    eq(oauthConsent.userId, input.userId)
                  )
                )
                .limit(1)
            )
            const row = rows[0]
            if (row === undefined) {
              return false
            }
            const { consent, workspaceId } = row
            const revokedAt = DateTime.toDate(yield* DateTime.now)
            // The pre-check matched on this exact user, so the token revocations
            // key off `input.userId` rather than the (typed-nullable) column.
            const tokenScope = {
              clientId: consent.clientId,
              userId: input.userId,
              referenceId: consent.referenceId
            }
            const version = and(
              eq(oauthConsent.id, consent.id),
              eq(oauthConsent.userId, input.userId),
              eq(oauthConsent.grantVersion, consent.grantVersion)
            )
            const revoked = yield* auditedMutation({
              matched: Effect.succeed(true),
              auditEvent: consentRevokedAuditEvent({
                userId: input.userId,
                clientId: consent.clientId,
                scopes: consent.scopes,
                workspaceId
              }),
              transition: {
                writeIndex: 2,
                condition: sql`changes() > 0`,
                alongside: []
              },
              write: () => {
                const consentExists = sql`exists (select 1 from ${oauthConsent} where ${version})`
                return [
                  db
                    .update(oauthRefreshToken)
                    .set({ revoked: revokedAt })
                    .where(
                      and(
                        consentTokenWhere(oauthRefreshToken, tokenScope),
                        consentExists
                      )
                    ),
                  db
                    .update(oauthAccessToken)
                    .set({ revoked: revokedAt })
                    .where(
                      and(
                        consentTokenWhere(oauthAccessToken, tokenScope),
                        consentExists
                      )
                    ),
                  db.delete(oauthConsent).where(version)
                ]
              }
            })
            if (revoked) {
              yield* recordSecurityEvidence(
                {
                  kind: 'oauth_grant_revoked',
                  subjectId: consent.id,
                  workspaceId: consent.referenceId ?? undefined
                },
                securityEvidence
              )
              return true
            }
          }
          return yield* unavailable(Effect.fail('Concurrent consent changes'))
        })
      }
    })
  )
}
