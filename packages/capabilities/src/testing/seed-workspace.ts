import { layerFromD1, type RawD1, type Database } from '@b2b-saas-starter/db/service'
import { provisionTestD1 } from '@b2b-saas-starter/db/testing'
import { Effect, Layer } from 'effect'

import {
  type CapabilityBindings,
  type CapabilityServices,
  makeLiveCapabilitiesLayer
} from '../layers.ts'
import { type StarterEnv } from '../runtime.ts'
import { seedWorkspaceStatements } from '../seed-statements.ts'
import { TestD1 } from './live-harness.ts'

/**
 * The Seed Workspace on a real local D1: every migration applied, then the
 * same SQL `scripts/seed.ts` loads in development. Suites that need a populated
 * workspace use this; suites that assert against their own rows use
 * `TestDatabase` from `live-harness.ts`.
 */

type TestBinding = NonNullable<StarterEnv['DB']>

/** A migrated, seeded D1 that is disposed with the surrounding scope. */
export const acquireSeedD1 = Effect.gen(function* () {
  const { d1 } = yield* Effect.acquireRelease(
    Effect.promise(() => provisionTestD1()),
    (testD1) => Effect.promise(() => testD1.dispose())
  )
  // No suite signs in with a password here, so the credential rows carry a
  // value no hash comparison can accept.
  const statements = yield* seedWorkspaceStatements('unusable-test-credential')
  const binding: TestBinding = d1
  yield* Effect.promise(() =>
    binding.batch(statements.map((statement) => binding.prepare(statement)))
  )
  return binding
})

export const SeedWorkspaceDatabase: Layer.Layer<TestD1 | Database | RawD1> =
  Layer.unwrap(
    Effect.map(acquireSeedD1, (d1) =>
      Layer.merge(layerFromD1(d1), Layer.succeed(TestD1)(d1))
    )
  )

/** Every capability over {@link SeedWorkspaceDatabase}, as an app composes them. */
export function seedWorkspaceCapabilities(
  bindings: CapabilityBindings = {}
): Layer.Layer<CapabilityServices | TestD1 | Database | RawD1> {
  return makeLiveCapabilitiesLayer(bindings).pipe(
    Layer.provideMerge(SeedWorkspaceDatabase)
  )
}
