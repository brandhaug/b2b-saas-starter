import { executeSql } from '@/test/seeded-worker-env'
import { actor } from '@/test/handler-session'
import { runWorkspaceCapabilities } from '../capabilities'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { demoUserIdentity } from '@b2b-saas-starter/capabilities/seed-identity'
import {
  loadWorkspaceSuspensionHandler,
  workspaceSuspensionGate
} from './workspace-suspension.effects'
import { loadWorkspaceDashboardHandler } from './workspace-dashboard.effects'

import { describe, expect, it, vi } from 'vite-plus/test'

import { runWebRequestScope } from '@/lib/observability'

// The memo slots hang off the ambient request, which Vitest does not provide;
// only the lookup is replaced, so the real scope and the real slots stay in
// play (the same seam `observability.test.ts` uses).
const ambient: { request: Request | undefined } = vi.hoisted(() => ({
  request: undefined
}))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Supply request state outside the TanStack server runtime.
vi.mock('@/lib/request-context', () => ({ currentRequest: () => ambient.request }))

describe('strong authentication evidence', () => {
  it('shares the subtree and dashboard read for one request and session only', async () => {
    await executeSql(
      "INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt, strongAuthAt, strongAuthMethod, strongAuthCredentialId) VALUES ('ses_usr_demo', 'tok_usr_demo', 'usr_demo', unixepoch()+3600, unixepoch(), unixepoch(), unixepoch(), 'totp', 'verified')"
    )
    await executeSql(
      "INSERT INTO two_factor (id,secret,backupCodes,userId,createdAt,updatedAt) VALUES ('verified','fixture','[]','usr_demo',unixepoch(),unixepoch())"
    )
    const input = { workspaceSlug: 'starter-lab' }
    const request = new Request('http://localhost/workspaces/starter-lab')
    ambient.request = request
    try {
      await runWebRequestScope({ request, handlerType: 'router' }, async () => {
        const gate = await loadWorkspaceSuspensionHandler(input)
        expect(gate.strongAuthenticationRequired).toBe(false)
        // A changed factor makes a second D1 read distinguishable from the gate's snapshot.
        await executeSql("DELETE FROM two_factor WHERE id='verified'")
        const page = await loadWorkspaceDashboardHandler(input)
        expect(page.viewer?.role).toBe('owner')
        const other = await runWorkspaceCapabilities(
          input.workspaceSlug,
          workspaceSuspensionGate('another_session'),
          WorkspaceCaller.user(demoUserIdentity.id)
        )
        expect(other.strongAuthenticationRequired).toBe(true)
        actor.userId = 'usr_ops'
        const admin = await loadWorkspaceSuspensionHandler(input)
        expect(admin.strongAuthenticationRequired).toBe(true)
        return new Response(null, { status: 204 })
      })
    } finally {
      actor.userId = 'usr_demo'
    }

    const next = new Request(request.url)
    ambient.request = next
    await runWebRequestScope({ request: next, handlerType: 'serverFn' }, async () => {
      await expect(loadWorkspaceDashboardHandler(input)).rejects.toMatchObject({
        code: 'strong_authentication_required'
      })
      return new Response(null, { status: 204 })
    })
  })
})
