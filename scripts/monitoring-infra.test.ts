import assert from 'node:assert/strict'
import { test } from 'vite-plus/test'
import { it } from '@effect/vitest'
import * as Effect from 'effect/Effect'
import { checkMonitoringPolicyOwnership } from '../infra/monitoring-ownership.ts'
import {
  validateMonitoring,
  monitoringQueueTargets,
  type MonitoringConfig
} from '../infra/monitoring-settings.ts'

function configured(): Extract<MonitoringConfig, { enabled: true }> {
  return {
    enabled: true,
    accountId: 'a'.repeat(32),
    stage: 'prod',
    activate: false,
    destinations: { webhooks: [{ id: 'authorized-destination' }] },
    sqlAlerts: [
      {
        key: 'snapshot-freshness',
        service: 'background',
        query: 'SELECT verified_value AS value FROM verified.dataset',
        trigger: { type: 'threshold', operator: '>', value: 0, window: '2m' },
        every: '1m',
        verification: {
          record: 'private:monitoring/snapshot',
          dataset: 'verified.dataset',
          missingData: 'independent-watchdog',
          watchdog: 'private:watchdog/snapshot',
          recovery: 'Fresh valid snapshot with zero overdue work'
        }
      }
    ]
  }
}

test('disabled monitoring needs no account, destinations or credentials', () => {
  assert.doesNotThrow(() => validateMonitoring({ enabled: false }))
})

test('monitoring rejects non-production ownership before provisioning', () => {
  const config = configured()
  assert.throws(() => validateMonitoring({ ...config, stage: 'staging' }), /prod/)
})

const policy = {
  id: 'existing',
  name: 'b2b-saas-starter/prod/background/freshness',
  alertType: 'custom_analytics'
} as const
const desiredPolicy = {
  logicalId: 'sql-background-freshness',
  name: policy.name,
  resourceType: 'Cloudflare.Alerting.CustomAlert',
  alertType: 'custom_analytics'
}
const savedPolicy = {
  resourceType: desiredPolicy.resourceType,
  attr: { policyId: policy.id, accountId: 'a'.repeat(32) }
}

it.effect('cold same-name policy collision fails instead of silently adopting', () =>
  Effect.gen(function* () {
    assert.match(
      (yield* Effect.flip(
        checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
          list: Effect.succeed([policy]),
          saved: () => Effect.undefined
        })
      )).message,
      /unowned/
    )
  })
)

it.effect(
  'saved ownership and exact explicit adoption permit the intended policy',
  () =>
    Effect.gen(function* () {
      yield* checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
        list: Effect.succeed([policy]),
        saved: () => Effect.succeed(savedPolicy)
      })
      yield* checkMonitoringPolicyOwnership(
        'a'.repeat(32),
        [{ ...desiredPolicy, adoptPolicyId: policy.id }],
        {
          list: Effect.succeed([policy]),
          saved: () => Effect.undefined
        }
      )
    })
)

it.effect('duplicates fail even when one matching ID is saved', () =>
  Effect.gen(function* () {
    assert.match(
      (yield* Effect.flip(
        checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
          list: Effect.succeed([policy, { ...policy, id: 'duplicate' }]),
          saved: () => Effect.succeed(savedPolicy)
        })
      )).message,
      /duplicate/
    )
  })
)

it.effect(
  'permission failure is propagated rather than interpreted as no existing policy',
  () =>
    Effect.gen(function* () {
      const denied = new Error('Forbidden policy inventory')
      assert.match(
        (yield* Effect.flip(
          checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
            list: Effect.fail(denied),
            saved: () => Effect.undefined
          })
        )).message,
        /Forbidden policy inventory/
      )
    })
)

it.effect('wrong-account state and mismatched explicit adoption IDs fail closed', () =>
  Effect.gen(function* () {
    assert.match(
      (yield* Effect.flip(
        checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
          list: Effect.succeed([policy]),
          saved: () =>
            Effect.succeed({
              ...savedPolicy,
              attr: { ...savedPolicy.attr, accountId: 'b'.repeat(32) }
            })
        })
      )).message,
      /account/
    )
    assert.match(
      (yield* Effect.flip(
        checkMonitoringPolicyOwnership(
          'a'.repeat(32),
          [{ ...desiredPolicy, adoptPolicyId: 'other' }],
          {
            list: Effect.succeed([policy]),
            saved: () => Effect.undefined
          }
        )
      )).message,
      /adoption/
    )
  })
)

it.effect(
  'an empty inventory permits creation but cannot satisfy explicit adoption',
  () =>
    Effect.gen(function* () {
      yield* checkMonitoringPolicyOwnership('a'.repeat(32), [desiredPolicy], {
        list: Effect.succeed([]),
        saved: () => Effect.undefined
      })
      assert.match(
        (yield* Effect.flip(
          checkMonitoringPolicyOwnership(
            'a'.repeat(32),
            [{ ...desiredPolicy, adoptPolicyId: policy.id }],
            {
              list: Effect.succeed([]),
              saved: () => Effect.undefined
            }
          )
        )).message,
        /adoption/
      )
    })
)

test('queue monitoring includes the export queue only when that optional feature is deployed', () => {
  const queues = {
    webhookQueue: '1'.repeat(32),
    webhookDeadLetterQueue: '2'.repeat(32),
    billingQueue: '3'.repeat(32),
    billingDeadLetterQueue: '4'.repeat(32),
    notificationEmailQueue: '5'.repeat(32),
    emailEventsQueue: '6'.repeat(32)
  }
  assert.equal(monitoringQueueTargets('prod', queues).length, 6)
  assert.equal(
    monitoringQueueTargets('prod', { ...queues, workspaceExportQueue: '7'.repeat(32) })
      .length,
    7
  )
})

test('prepared rules can remain disabled with explicit verified query evidence', () => {
  assert.doesNotThrow(() => validateMonitoring(configured()))
})

test('missing destinations and duplicate logical rule IDs fail before provisioning', () => {
  const config = configured()
  assert.throws(
    () => validateMonitoring({ ...config, destinations: {} }),
    /destination/
  )
  assert.throws(
    () =>
      validateMonitoring({
        ...config,
        sqlAlerts: [...config.sqlAlerts, ...config.sqlAlerts]
      }),
    /unique/
  )
})

test('no-data coverage cannot be claimed without an independent watchdog reference', () => {
  const config = configured()
  const sqlAlerts = config.sqlAlerts.map((rule) => ({
    ...rule,
    verification: { ...rule.verification, watchdog: '' }
  }))
  assert.throws(() => validateMonitoring({ ...config, sqlAlerts }), /watchdog/)
})

test('invalid SQL shape and unsupported recurrence bounds fail locally', () => {
  const config = configured()
  assert.throws(
    () =>
      validateMonitoring({
        ...config,
        sqlAlerts: config.sqlAlerts.map((rule) => ({
          ...rule,
          query: `${rule.query};`
        }))
      }),
    /semicolon/
  )
  assert.throws(
    () =>
      validateMonitoring({
        ...config,
        issues: { afterOccurrences: 1, afterInactivitySeconds: 60 }
      }),
    /inactivity/
  )
})
