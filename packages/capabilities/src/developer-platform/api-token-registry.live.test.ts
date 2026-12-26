import { UserId } from '@b2b-saas-starter/db/ids'
import { Deferred, DateTime, Effect, Exit, Layer, Redacted } from 'effect'
import { Database, RawD1 } from '@b2b-saas-starter/db/service'
import { apiTokens } from '@b2b-saas-starter/db/schema/developer-platform'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { eq } from 'drizzle-orm'
import { failureTag } from '../internal/failure-tag.ts'
import { describe, expect, layer } from '@effect/vitest'

import { AuditEventLog } from '../governance/audit-event-log.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase,
  TestD1
} from '../testing/live-harness.ts'
import { apiTokenRegistryContractCases } from './api-token-registry.contract.ts'
import { ApiTokenRegistry } from './api-token-registry.ts'
import { LiveApiTokenRegistry } from './api-token-registry.live.ts'
import {
  type SecurityEvidenceRecord,
  type SecurityEvidenceSink
} from '../governance/security-recovery-evidence.ts'

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live api token registry',
  (it) => {
    for (const contractCase of apiTokenRegistryContractCases()) {
      it.effect(contractCase.name, () =>
        inWorkspace('dev-contract-lab', contractCase.assert, {
          userId: UserId.make('usr_owner')
        })
      )
    }
    for (const failure of [
      {
        name: 'replacement insert',
        table: 'api_tokens',
        condition: "NEW.name = 'rollback-insert'",
        tokenName: 'rollback-insert'
      },
      {
        name: 'audit insert',
        table: 'audit_events',
        condition: "NEW.event_type = 'api_token.replaced'",
        tokenName: 'rollback-audit'
      }
    ]) {
      it.effect(
        `rolls back retirement and replacement when the ${failure.name} fails`,
        () =>
          Effect.gen(function* () {
            const d1 = yield* TestD1
            const db = yield* Database
            const created = yield* inWorkspace(
              'dev-contract-lab',
              Effect.gen(function* () {
                const registry = yield* ApiTokenRegistry
                return yield* registry.create({
                  name: failure.tokenName,
                  scopes: ['read']
                })
              })
            )
            const beforeTokens = yield* db.select().from(apiTokens)
            const beforeAudit = yield* db.select().from(auditEvents)
            yield* Effect.acquireUseRelease(
              Effect.promise(() =>
                d1
                  .prepare(
                    `CREATE TRIGGER reject_token_replacement BEFORE INSERT ON ${failure.table} WHEN ${failure.condition} BEGIN SELECT RAISE(ABORT, 'forced replacement failure'); END`
                  )
                  .run()
              ),
              () =>
                Effect.gen(function* () {
                  const result = yield* Effect.exit(
                    inWorkspace(
                      'dev-contract-lab',
                      Effect.gen(function* () {
                        const registry = yield* ApiTokenRegistry
                        return yield* registry.replace({
                          tokenId: created.id,
                          scopes: ['read'],
                          overlapSeconds: 0
                        })
                      })
                    )
                  )
                  expect(failureTag(result)).toBe('CapabilityUnavailable')
                  expect(yield* db.select().from(apiTokens)).toEqual(beforeTokens)
                  expect(yield* db.select().from(auditEvents)).toEqual(beforeAudit)
                }),
              () =>
                Effect.promise(() =>
                  d1.prepare('DROP TRIGGER reject_token_replacement').run()
                )
            )
            yield* inWorkspace(
              'dev-contract-lab',
              Effect.gen(function* () {
                const registry = yield* ApiTokenRegistry
                yield* registry.verifyBearerToken(Redacted.value(created.token))
                const retry = yield* registry.replace({
                  tokenId: created.id,
                  scopes: ['read'],
                  overlapSeconds: 0
                })
                yield* registry.verifyBearerToken(Redacted.value(retry.token))
              })
            )
          })
      )
    }
    for (const state of ['healthy', 'unavailable']) {
      it.effect(`revokes once before sending evidence to a ${state} sink`, () =>
        Effect.gen(function* () {
          const d1 = yield* TestD1
          const records: Array<SecurityEvidenceRecord> = []
          const observed: Array<string | null> = []
          const gaps: Array<string> = []
          const sink: SecurityEvidenceSink = {
            append: (record) =>
              d1
                .prepare('SELECT revoked_at FROM api_tokens WHERE id=?')
                .bind(record.subjectId)
                .first<string>('revoked_at')
                .then((revokedAt) => {
                  records.push(record)
                  observed.push(revokedAt)
                  if (state === 'unavailable') {
                    throw new Error('sink unavailable')
                  }
                  return
                }),
            reportGap: (gap) => {
              gaps.push(gap.subjectId)
              return Promise.resolve()
            }
          }
          yield* inWorkspace(
            'dev-contract-lab',
            Effect.gen(function* () {
              const registry = yield* ApiTokenRegistry
              const created = yield* registry.create({
                name: 'recovery evidence',
                scopes: ['read']
              })
              expect(yield* registry.revoke({ tokenId: created.id })).toBe(true)
              expect(yield* registry.revoke({ tokenId: created.id })).toBe(false)
              expect(observed).toEqual([expect.any(String)])
              if (state === 'healthy') {
                expect(gaps).toEqual([])
              } else {
                expect(gaps).toEqual([created.id])
              }
              expect(records).toMatchObject([
                {
                  kind: 'api_token_revoked',
                  subjectId: created.id,
                  workspaceId: 'wrk_dev_contract'
                }
              ])
            }).pipe(Effect.provide(Layer.fresh(LiveApiTokenRegistry(sink))))
          )
        })
      )
    }
    it.effect(
      'a revoke after the source read prevents the replacement batch from committing',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          const d1 = yield* RawD1
          return yield* inWorkspace(
            'dev-contract-lab',
            Effect.gen(function* () {
              const registry = yield* ApiTokenRegistry
              const audit = yield* AuditEventLog
              const original = yield* registry.create({
                name: 'revoke race',
                scopes: ['read']
              })
              const beforeTokens = yield* db.select().from(apiTokens)
              const beforeAudit = yield* db.select().from(auditEvents)
              const revokedAt = DateTime.formatIso(yield* DateTime.now)
              // Audit preparation runs after replacement reads the source, before its
              // atomic batch. Commit a competing revoke at that precise boundary.
              const racingAudit = Layer.succeed(
                AuditEventLog,
                AuditEventLog.of({
                  ...audit,
                  prepareRecord: (input, condition) =>
                    Effect.gen(function* () {
                      yield* db
                        .update(apiTokens)
                        .set({ revokedAt })
                        .where(eq(apiTokens.id, original.id))
                        .pipe(Effect.orDie)
                      return yield* audit.prepareRecord(input, condition)
                    })
                })
              )
              const result = yield* Effect.exit(
                Effect.gen(function* () {
                  const racingRegistry = yield* ApiTokenRegistry
                  return yield* racingRegistry.replace({
                    tokenId: original.id,
                    scopes: ['read'],
                    overlapSeconds: 0
                  })
                }).pipe(
                  Effect.provide(
                    Layer.fresh(LiveApiTokenRegistry()).pipe(Layer.provide(racingAudit))
                  ),
                  Effect.provideService(Database, db),
                  Effect.provideService(RawD1, d1)
                )
              )
              expect(failureTag(result)).toBe('CapabilityUnavailable')
              for (const row of beforeTokens) {
                if (row.id === original.id) {
                  row.revokedAt = revokedAt
                }
              }
              expect(yield* db.select().from(apiTokens)).toEqual(beforeTokens)
              expect(yield* db.select().from(auditEvents)).toEqual(beforeAudit)
              expect(
                failureTag(
                  yield* Effect.exit(
                    registry.verifyBearerToken(Redacted.value(original.token))
                  )
                )
              ).toBe('AuthorizationDenied')
            })
          )
        })
    )
    it.effect(
      'racing replacements commit exactly one child and its linked audit evidence',
      () =>
        Effect.gen(function* () {
          const db = yield* Database
          yield* inWorkspace(
            'dev-contract-lab',
            Effect.gen(function* () {
              const registry = yield* ApiTokenRegistry
              const original = yield* registry.create({
                name: 'racing rotation',
                scopes: ['read', 'write']
              })
              const audit = yield* AuditEventLog
              const ready = yield* Deferred.make<undefined>()
              let prepared = 0
              const racingAudit = Layer.succeed(AuditEventLog, {
                ...audit,
                prepareRecord: (input, condition) =>
                  Effect.gen(function* () {
                    prepared += 1
                    if (prepared === 2) {
                      yield* Deferred.succeed(ready, undefined)
                    }
                    yield* Deferred.await(ready)
                    return yield* audit.prepareRecord(input, condition)
                  })
              })
              const outcomes = yield* Effect.gen(function* () {
                const competing = yield* ApiTokenRegistry
                const replace = competing
                  .replace({
                    tokenId: original.id,
                    scopes: ['read'],
                    overlapSeconds: 60
                  })
                  .pipe(Effect.exit)
                return yield* Effect.all([replace, replace], {
                  concurrency: 'unbounded'
                })
              }).pipe(
                Effect.provide(LiveApiTokenRegistry().pipe(Layer.provide(racingAudit)))
              )
              expect(
                outcomes.filter(Exit.isFailure).map((outcome) => failureTag(outcome))
              ).toEqual(['CapabilityUnavailable'])
              const winners = outcomes.filter(Exit.isSuccess)
              expect(winners).toHaveLength(1)
              const winner = winners[0]
              expect(winner).toBeDefined()
              if (!winner) {
                return
              }
              const rows = yield* db
                .select()
                .from(apiTokens)
                .where(eq(apiTokens.name, original.name))
              expect(rows).toHaveLength(2)
              expect(
                rows.find((row) => row.id === original.id)?.replacedByTokenId
              ).toBe(winner.value.id)
              expect(
                rows.every(
                  (row) => row.tokenHash !== Redacted.value(winner.value.token)
                )
              ).toBe(true)
              const events = yield* db
                .select()
                .from(auditEvents)
                .where(eq(auditEvents.targetId, winner.value.id))
              expect(events).toHaveLength(1)
              expect(events[0]).toMatchObject({
                eventType: 'api_token.replaced',
                metadata: {
                  previousTokenId: original.id,
                  replacementTokenId: winner.value.id
                }
              })
              yield* registry.verifyBearerToken(Redacted.value(winner.value.token))
            })
          )
        })
    )
    it.effect('authenticates even when the last-use write is unavailable', () =>
      inWorkspace(
        'dev-contract-lab',
        Effect.gen(function* () {
          const d1 = yield* RawD1
          const registry = yield* ApiTokenRegistry
          const created = yield* registry.create({ name: 'last use', scopes: ['read'] })
          yield* Effect.acquireUseRelease(
            Effect.promise(() =>
              d1
                .prepare(
                  "CREATE TRIGGER block_last_use BEFORE UPDATE OF last_used_at ON api_tokens BEGIN SELECT RAISE(ABORT,'write refused'); END"
                )
                .run()
            ),
            () =>
              Effect.gen(function* () {
                expect(
                  (yield* registry.verifyBearerToken(Redacted.value(created.token))).id
                ).toBe(created.id)
                expect(
                  (yield* registry.list).find((token) => token.id === created.id)
                    ?.lastUsedAt
                ).toBeNull()
              }),
            () => Effect.promise(() => d1.prepare('DROP TRIGGER block_last_use').run())
          )
        })
      )
    )
    describe('live api token lifecycle', () => {
      it.effect('creates, verifies, lists, revokes, and audits a token', () =>
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const registry = yield* ApiTokenRegistry
            const audit = yield* AuditEventLog
            const created = yield* registry.create({
              name: 'Live test token',
              scopes: ['read', 'write']
            })
            const plaintext = Redacted.value(created.token)
            expect(plaintext.startsWith('bsk_live_')).toBe(true)
            expect(created.prefix).toBe(plaintext.slice(0, 17))

            const verified = yield* registry.verifyBearerToken(plaintext)
            expect(verified.workspaceSlug).toBe('live-lab')
            // Verification reports the token's own scopes and stops there. It no
            // longer judges them: `admin` is absent from this list, and saying so
            // is the whole of its answer.
            expect(verified.scopes).toEqual(['read', 'write'])

            const listed = yield* registry.list
            const listedToken = listed.find((token) => token.id === created.id)
            expect(listedToken?.prefix).toBe(created.prefix)
            // The raw token is returned once at creation and never listed.
            const listedValues = listed.flatMap((token) => Object.values(token).flat())
            expect(listedValues).not.toContain(plaintext)

            const revoked = yield* registry.revoke({ tokenId: created.id })
            expect(revoked).toBe(true)

            const afterRevoke = yield* registry
              .verifyBearerToken(plaintext)
              .pipe(Effect.flip)
            expect(afterRevoke.reason).toBe('invalid_token')

            // Both mutations committed their audit rows atomically alongside the write.
            const events = (yield* audit.list()).items
            const types = events.map((event) => event.eventType)
            expect(types).toContain('api_token.created')
            expect(types).toContain('api_token.revoked')
            expect(
              events.find((event) => event.eventType === 'api_token.created')?.actor
            ).toBe('Owner One')
          }),
          { userId: UserId.make('usr_owner') }
        )
      )
    })
  }
)
