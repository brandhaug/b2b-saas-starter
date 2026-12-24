import { Database } from '@b2b-saas-starter/db/service'
import { expect, layer } from '@effect/vitest'
import { sql } from 'drizzle-orm'
import { Effect, Schema } from 'effect'

import { LIVE_SUITE_TIMEOUT, TestDatabase } from '../testing/live-harness.ts'
import { tableFilterSql } from './table-filter-query.ts'
import {
  asciiFold,
  tableFilterMatches,
  tableFilterOperators,
  type TableFilterCondition
} from './table-filter.ts'

/**
 * A table filter runs in memory for the web app's tables and in D1 for the
 * audit and delivery views. A user sees one filter language, so both must keep
 * the same rows. Where they could part: absent and empty values, negation over
 * NULL, letters `lower()` leaves alone, ranges, and numbers stored as text.
 */

const stored = {
  text: [null, '', 'Alpha', 'alpha beta', 'ÅSE', '2026-05-01T00:00:00.000Z', '10%'],
  number: [null, 0, 9, 10, 200, -1.5]
}
const asked = {
  text: ['alpha', 'ALPHA', 'åse', '2026-05-01T00:00:00.000Z', '%'],
  number: ['9', '10', '-1.5', 'not a number']
}
const ranges = {
  text: { value: '2026-01-01', endValue: 'alpha' },
  number: { value: '0', endValue: '10' }
}

const decodeKept = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ kept: Schema.Literals([0, 1]) }))
)

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'table filters in memory and in D1',
  (it) => {
    for (const kind of ['text', 'number'] as const) {
      for (const operator of tableFilterOperators) {
        it.effect(`keep the same ${kind} rows for ${operator}`, () =>
          Effect.gen(function* () {
            const db = yield* Database
            const conditions: Array<TableFilterCondition> = asked[kind].map(
              (value) => ({ operator, value })
            )
            conditions.push({ operator, ...ranges[kind] })
            for (const condition of conditions) {
              const rows = yield* Effect.forEach(stored[kind], (value) =>
                db
                  .all(
                    sql`select ${tableFilterSql(condition, kind, sql`value`)} as kept from (select ${value} as value)`
                  )
                  .pipe(Effect.flatMap(decodeKept))
              )
              expect({
                condition,
                kept: rows.map(([row]) => row?.kept === 1)
              }).toEqual({
                condition,
                kept: stored[kind].map((value) =>
                  tableFilterMatches(condition, kind, value, asciiFold)
                )
              })
            }
          })
        )
      }
    }
  }
)
