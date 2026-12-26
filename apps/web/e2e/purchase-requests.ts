/* oxlint-disable effect/noNodeBuiltinImport -- Playwright reads its compiled server-function manifest and uses the installed router serializer. */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Page } from '@playwright/test'

import { toJSON } from 'seroval'

function purchaseFunctionId() {
  const directory = join(import.meta.dirname, '../dist-e2e/server/assets')
  // The bundler can inline the server-function registry into another chunk.
  for (const name of readdirSync(directory)) {
    if (!name.endsWith('.js')) {
      continue
    }
    const chunk = readFileSync(join(directory, name), 'utf8')
    const match = chunk.match(
      /"([a-f0-9]+)":\{functionName:[`'"]continuePurchaseServerFn_createServerFn_handler[`'"]/
    )
    if (match?.[1]) {
      return match[1]
    }
  }
  assert.fail('Purchase continuation must exist in the compiled server manifest')
}

// No auth, capability, or provider response is intercepted.
export async function submitPurchase(
  page: Page,
  workspaceSlug: string,
  planId = 'team'
) {
  return page.request.post(`/_serverFn/${purchaseFunctionId()}`, {
    headers: {
      'x-tsr-serverFn': 'true',
      'content-type': 'application/json',
      origin: new URL(page.url()).origin
    },
    data: toJSON({ data: { workspaceSlug, planId, interval: 'month' } })
  })
}
