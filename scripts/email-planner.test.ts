// Regression: replacing an upstream sender must replace both dependent identities;
// unresolved outputs must never be mistaken for stable fields on an update.
import { strict as assert } from 'node:assert'
import { test } from 'vite-plus/test'
import { CloudflareEnvironment } from '@alchemy.run/cloudflare'
import { fromApiToken } from '@distilled.cloud/cloudflare/Credentials'
import { SendingSubdomainProvider } from '@alchemy.run/cloudflare/Email'
import * as Plan from 'alchemy/Plan'
import { inMemoryState } from 'alchemy/State/InMemoryState'
import { Stage } from 'alchemy/Stage'
import { Effect, Layer, Redacted } from 'effect'
import { HttpClient } from 'effect/http'
import {
  EmailSendingPrivacyProvider,
  EmailSendingSubscriptionProvider
} from '../infra/email-sending.ts'

import { row, emailResources } from './email-fixture.ts'

const accountId = 'a'.repeat(32)
const zoneId = 'b'.repeat(32)
const queueId = 'c'.repeat(32)
const subdomainId = 'f'.repeat(32)
const oldSender = { zoneId, name: 'mail.example.com', previewEnabled: false }
const senderState = { enabled: true, previewEnabled: false }
const oldPrivacy = {
  accountId,
  zoneId,
  subdomainId,
  domain: oldSender.name,
  senderState
}
const oldSubscription = {
  accountId,
  zoneId,
  queueId,
  domain: oldSender.name,
  name: 'email-events'
}

async function planFor(name: string, previewEnabled = false) {
  const { sender, privacy, subscription } = emailResources(
    { zoneId, name, previewEnabled },
    oldSubscription
  )
  const state = inMemoryState({
    planner: {
      prod: {
        sender: row(sender, oldSender, { ...oldSender, subdomainId, enabled: true }),
        privacy: row(privacy, oldPrivacy, { ...oldPrivacy, previewEnabled: false }),
        subscription: row(subscription, oldSubscription, {
          ...oldSubscription,
          subscriptionId: 'd'.repeat(32),
          enabled: true,
          events: []
        })
      }
    }
  })
  const dependencies = Layer.mergeAll(
    fromApiToken({ apiToken: Redacted.make('test-token') }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() =>
        Effect.sync(() => {
          throw new Error('Planner test must not make HTTP requests')
        })
      )
    ),
    Layer.succeed(Stage, 'prod'),
    Layer.succeed(
      CloudflareEnvironment,
      Effect.succeed({
        type: 'apiToken',
        apiToken: Redacted.make('test-token'),
        accountId,
        source: { type: 'env' }
      })
    )
  )
  const senderProvider = SendingSubdomainProvider()
  const providers = Layer.mergeAll(
    senderProvider,
    EmailSendingPrivacyProvider,
    EmailSendingSubscriptionProvider
  ).pipe(Layer.provideMerge(dependencies))
  // oxlint-disable-next-line starter/no-run-promise-in-tests -- Bridges the pinned planner's scoped, in-memory Effect to Node assertions; no external HTTP or time is used.
  return Effect.runPromise(
    Plan.make({
      name: 'planner',
      stage: 'prod',
      resources: { sender, privacy, subscription },
      bindings: {},
      actions: {},
      output: {}
    }).pipe(Effect.provide(providers.pipe(Layer.provideMerge(state))), Effect.scoped)
  )
}

test('sender replacement propagates through privacy into the event subscription', async () => {
  const plan = await planFor('new.example.com')
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(plan.resources).map(([id, node]) => [id, node.action])
    ),
    {
      sender: 'replace',
      privacy: 'replace',
      subscription: 'replace'
    }
  )
  for (const id of ['privacy', 'subscription']) {
    const node = plan.resources[id]
    assert.equal(node?.action, 'replace')
    assert.equal(node.deleteFirst, true)
  }
})

test('unchanged sender identity does not cause perpetual replacement', async () => {
  const plan = await planFor(oldSender.name)
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(plan.resources).map(([id, node]) => [id, node.action])
    ),
    {
      sender: 'noop',
      privacy: 'noop',
      subscription: 'noop'
    }
  )
})

// Failure mode: mutable native status outputs must rerun verification, not replace
// the owned subscription or let its verifier skip an upstream update.
test('native sender setting updates rerun verification without replacing identities', async () => {
  const plan = await planFor(oldSender.name, true)
  assert.equal(plan.resources.sender?.action, 'update')
  assert.equal(plan.resources.privacy?.action, 'update')
  assert.equal(plan.resources.subscription?.action, 'noop')
})
