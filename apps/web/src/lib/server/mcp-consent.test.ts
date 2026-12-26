// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
// oxlint-disable-next-line import/no-unassigned-import -- Binds the seeded D1 the handlers read.
import '@/test/seeded-worker-env'
import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { actor } from '@/test/handler-session'

/**
 * The consent grant's own gate, over the seeded D1: the workspace the
 * browser picked has to be one the consenting user is a member of. A grant
 * that fell through that check would skip the suspension read below it and
 * hand the OAuth provider a consent scoped to a workspace the app never
 * authorized (ADR 0068). `usr_demo` is the seed owner of `wrk_starter`.
 */

const plugin = vi.hoisted(() => ({ calls: new Array<string>() }))

// The provider's three hops: the grant must not reach them for a workspace
// the gate refuses, which is what the recorded calls prove.
// oxlint-disable-next-line starter/no-vite-module-mocking -- The handler imports its Better Auth plugin adapter directly.
vi.mock('./plugin-call', () => ({
  sessionCall: async () => {
    plugin.calls.push('provider')
    return { url: 'https://client.example/callback?code=abc' }
  }
}))

import { grantOAuthConsentHandler } from './mcp-consent.effects'

const input = {
  workspaceId: WorkspaceId.make('wrk_starter'),
  oauthQuery: 'client_id=x&sig=abc'
}

beforeEach(() => {
  actor.userId = 'usr_demo'
  plugin.calls = []
})

describe('grantOAuthConsentHandler', () => {
  it('refuses a workspace the consenting user is not a member of', async () => {
    await expect(
      grantOAuthConsentHandler({
        ...input,
        workspaceId: WorkspaceId.make('wrk_not_mine')
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })

    expect(plugin.calls).toEqual([])
  })

  it('refuses a workspace the signed-in user has no membership row for', async () => {
    actor.userId = 'usr_stranger'

    await expect(grantOAuthConsentHandler(input)).rejects.toMatchObject({
      name: 'ForbiddenError'
    })

    expect(plugin.calls).toEqual([])
  })

  it('grants for a member of the picked workspace', async () => {
    const result = await grantOAuthConsentHandler(input)

    expect(result.url).toContain('code=abc')
    expect(plugin.calls.length).toBeGreaterThan(0)
  })
})
