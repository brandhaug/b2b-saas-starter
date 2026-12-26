// Test-only helper: provisions a real local D1 (workerd via wrangler's
// getPlatformProxy) with every committed migration applied, so tests can
// exercise the Live layers against actual D1 semantics instead of a fake
// binding. Exported as the package's `./testing` subpath; never import this
// from application code.
//
// provisionTestD1 returns a Promise for plain Vitest lifecycle hooks.
// Fixtures that already own a D1 binding can run applyTestMigrations
// directly in their Effect.
// oxlint-disable effect/noNodeBuiltinImport -- wrangler needs a filesystem config path
import { join } from 'node:path'
import { Effect } from 'effect'
import { type D1Database } from '@cloudflare/workers-types'
import { getPlatformProxy } from 'wrangler'
import { listMigrations } from './migrations-fs.ts'

const packageDir = join(import.meta.dirname, '..')

export type TestD1 = {
  readonly d1: D1Database
  readonly dispose: () => Promise<void>
}

/**
 * Splits a drizzle-kit migration file into executable statements.
 * drizzle-kit separates statements with `--> statement-breakpoint` markers.
 */
function splitStatements(sql: string): ReadonlyArray<string> {
  // Assumes drizzle-kit's breakpoint marker never appears inside a SQL literal.
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
}

export const applyTestMigrations = Effect.fn('TestD1.applyMigrations')(function* (
  d1: D1Database
) {
  // This disposable D1 is always empty. Keep migration order and Drizzle's
  // statement boundaries while crossing the workerd proxy only once.
  const statements = listMigrations().flatMap(({ sql }) =>
    splitStatements(sql).map((statement) => d1.prepare(statement))
  )
  yield* Effect.promise(() => d1.batch(statements))
})

const provisionTestD1Effect = Effect.gen(function* () {
  const proxy = yield* Effect.promise(() =>
    getPlatformProxy<{ DB: D1Database }>({
      configPath: join(packageDir, 'wrangler.jsonc'),
      persist: false
    })
  )
  yield* applyTestMigrations(proxy.env.DB).pipe(
    Effect.onError(() => Effect.promise(() => proxy.dispose()))
  )
  return {
    d1: proxy.env.DB,
    dispose: () => proxy.dispose()
  }
})

/**
 * Boots an isolated, non-persisted local D1 and applies all migrations.
 * Callers own the lifecycle: run once per suite (getPlatformProxy starts a
 * workerd process, ~seconds) and always `await dispose()` in afterAll.
 */
export function provisionTestD1(): Promise<TestD1> {
  return Effect.runPromise(provisionTestD1Effect)
}
