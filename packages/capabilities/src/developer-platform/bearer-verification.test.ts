import { apiTokens } from '@b2b-saas-starter/db/schema/developer-platform'
import { auditEvents } from '@b2b-saas-starter/db/schema/governance'
import { Database } from '@b2b-saas-starter/db/service'
import { describe, expect, it, layer } from '@effect/vitest'
import { DateTime, Effect } from 'effect'

import { LIVE_SUITE_TIMEOUT } from '../testing/live-harness.ts'
import { seedWorkspaceCapabilities } from '../testing/seed-workspace.ts'
import {
  ApiTokenRegistry,
  LAST_USED_WRITE_INTERVAL_MS,
  shouldBumpLastUsedAt
} from './api-token-registry.ts'

describe('last-used write throttling', () => {
  const nowMillis = Date.parse('2026-05-16T09:00:00.000Z')

  /** ISO timestamp `offsetMs` before the fixed `nowMillis` reference. */
  function isoBefore(offsetMs: number): string {
    return DateTime.formatIso(DateTime.makeUnsafe(nowMillis - offsetMs))
  }

  it('bumps lastUsedAt for never-used and stale tokens', () => {
    expect(shouldBumpLastUsedAt(null, nowMillis)).toBe(true)
    expect(shouldBumpLastUsedAt('not-a-timestamp', nowMillis)).toBe(true)
    expect(
      shouldBumpLastUsedAt(isoBefore(LAST_USED_WRITE_INTERVAL_MS), nowMillis)
    ).toBe(true)
  })

  it('skips the bump when lastUsedAt is fresher than the interval', () => {
    expect(shouldBumpLastUsedAt(isoBefore(0), nowMillis)).toBe(false)
    expect(
      shouldBumpLastUsedAt(isoBefore(LAST_USED_WRITE_INTERVAL_MS - 1000), nowMillis)
    ).toBe(false)
  })
})

layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'refused bearer tokens',
  // oxlint-disable-next-line no-shadow -- the Effect layer supplies its own fixture-bound test API
  (it) => {
    it.effect('leave every token and the audit trail as they were', () =>
      Effect.gen(function* () {
        const db = yield* Database
        const stored = Effect.all({
          tokens: db.select().from(apiTokens).orderBy(apiTokens.id),
          audit: db.$count(auditEvents)
        })
        const before = yield* stored
        const registry = yield* ApiTokenRegistry
        expect(
          yield* registry.verifyBearerToken('bsk_live_unknown').pipe(Effect.flip)
        ).toMatchObject({ _tag: 'AuthorizationDenied', reason: 'invalid_token' })
        expect(before.tokens.length).toBeGreaterThan(0)
        expect(yield* stored).toEqual(before)
      })
    )
  }
)
