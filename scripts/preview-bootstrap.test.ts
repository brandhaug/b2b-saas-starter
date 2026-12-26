// Failure cases: previews granted production-account access; wildcard account;
// absent preview config accidentally enabling jobs; runtime-provider grants leaking.
import { strict as assert } from 'node:assert'
import { it } from '@effect/vitest'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import { previewBootstrapConfig } from './lib/preview-bootstrap.ts'

const productionAccount = 'a'.repeat(32)
const previewAccount = 'b'.repeat(32)

function readPreview(environment: Record<string, string>) {
  return previewBootstrapConfig(productionAccount).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord(environment)
    )
  )
}

it.effect('an unconfigured preview account leaves previews disabled', () =>
  Effect.gen(function* () {
    assert.equal(yield* readPreview({}), null)
    assert.equal(yield* readPreview({ BOOTSTRAP_PREVIEW_ACCOUNT_ID: '' }), null)
  })
)

it.effect('preview credentials cannot target production or wildcard accounts', () =>
  Effect.gen(function* () {
    for (const accountId of [productionAccount, '*', 'b'.repeat(31)]) {
      yield* Effect.flip(readPreview({ BOOTSTRAP_PREVIEW_ACCOUNT_ID: accountId }))
    }
  })
)

it.effect(
  'preview policy includes only infrastructure APIs in the separate account',
  () =>
    Effect.gen(function* () {
      const preview = yield* readPreview({
        BOOTSTRAP_PREVIEW_ACCOUNT_ID: previewAccount
      })
      assert.deepEqual(preview, {
        accountId: previewAccount,
        policies: [
          {
            effect: 'allow',
            permissionGroups: [
              'Workers Scripts Write',
              'D1 Write',
              'Secrets Store Write'
            ],
            resources: { [`com.cloudflare.api.account.${previewAccount}`]: '*' }
          }
        ]
      })
    })
)
