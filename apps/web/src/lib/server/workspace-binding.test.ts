import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { rejectionOf } from '@/test/binding-rejection'
import { describe, expect, it } from 'vite-plus/test'

import { webWorkspaceLifecycleBinding } from './workspace-binding'

/**
 * The adapter's one behaviour that does not need Better Auth: what it does
 * with no in-flight request to take session headers from. Mirrors
 * `invitation-binding.test.ts` — rename and delete are `requireHeaders: true`
 * on the plugin, so a call with no request must land on the "unreachable"
 * side of the classifier, never the "refused" side.
 */

describe('webWorkspaceLifecycleBinding with no request', () => {
  it('rejects rename as unavailable rather than refused', async () => {
    expect(
      await rejectionOf(() =>
        webWorkspaceLifecycleBinding.rename({
          workspaceId: WorkspaceId.make('wrk_1'),
          name: 'New Name'
        })
      )
    ).toEqual({
      tag: 'MissingRequestHeaders',
      failure: { refusedByWorkspace: false, reason: 'no_request_headers' }
    })
  })

  it('rejects remove as unavailable rather than refused', async () => {
    expect(
      await rejectionOf(() =>
        webWorkspaceLifecycleBinding.remove({ workspaceId: WorkspaceId.make('wrk_1') })
      )
    ).toEqual({
      tag: 'MissingRequestHeaders',
      failure: { refusedByWorkspace: false, reason: 'no_request_headers' }
    })
  })

  it('does not demand headers for create', async () => {
    // Without a request the call proceeds past the header check — it fails
    // later, on the missing local D1 binding (no database in the test
    // environment), never on MissingRequestHeaders.
    const outcome = await rejectionOf(() =>
      webWorkspaceLifecycleBinding.create({
        name: 'Headerless Labs',
        slug: 'headerless-labs',
        userId: UserId.make('usr_1')
      })
    )
    expect(outcome.tag).toBe('MissingD1Binding')
  })
})
