// Failure cases: wildcard account scope; malformed repository; typo enabling an
// optional grant; unrelated/admin grants; exports widening the account scope;
// RUM listing denied when Account Settings Write lacks an explicit Read grant.
import { strict as assert } from 'node:assert'
import { it } from '@effect/vitest'
import * as ConfigProvider from 'effect/ConfigProvider'
import * as Effect from 'effect/Effect'
import { deploymentTokenConfig } from './lib/deployment-token-policy.ts'

const accountId = 'a'.repeat(32)
const environment = {
  CLOUDFLARE_ACCOUNT_ID: accountId,
  BOOTSTRAP_GITHUB_REPOSITORY: 'example/starter'
}

function readConfig(overrides: Record<string, string> = {}) {
  return deploymentTokenConfig.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord({ ...environment, ...overrides })
    )
  )
}

it.effect('default deployment policy is restricted to the required account APIs', () =>
  Effect.gen(function* () {
    const config = yield* readConfig()
    assert.deepEqual(config.policies, [
      {
        effect: 'allow',
        permissionGroups: [
          'Workers Scripts Write',
          'D1 Write',
          'Secrets Store Write',
          'Account Settings Write',
          'Account Settings Read'
        ],
        resources: { [`com.cloudflare.api.account.${accountId}`]: '*' }
      }
    ])
    assert.equal(config.owner, 'example')
    assert.equal(config.repository, 'starter')
    assert.equal(config.workspaceExportsEnabled, false)
  })
)

it.effect('exports adds only R2 administration in the same account', () =>
  Effect.gen(function* () {
    const disabled = yield* readConfig({ WORKSPACE_EXPORTS_ENABLED: 'false' })
    const enabled = yield* readConfig({ WORKSPACE_EXPORTS_ENABLED: 'true' })
    assert.equal(disabled.workspaceExportsEnabled, false)
    assert.equal(enabled.workspaceExportsEnabled, true)
    assert.deepEqual(enabled.policies, [
      {
        ...disabled.policies[0],
        permissionGroups: [
          ...disabled.policies[0]!.permissionGroups,
          'Workers R2 Storage Write'
        ]
      }
    ])
  })
)

it.effect(
  'invalid account scopes and repository destinations fail before provisioning',
  () =>
    Effect.gen(function* () {
      for (const value of [
        '',
        '*',
        'a'.repeat(31),
        'g'.repeat(32),
        `${accountId}.zone.*`
      ]) {
        yield* Effect.flip(readConfig({ CLOUDFLARE_ACCOUNT_ID: value }))
      }
      for (const value of ['', 'owner', 'owner/repo/extra', '*/repo', 'owner/..']) {
        yield* Effect.flip(readConfig({ BOOTSTRAP_GITHUB_REPOSITORY: value }))
      }
      yield* Effect.flip(readConfig({ WORKSPACE_EXPORTS_ENABLED: 'yes' }))
    })
)
