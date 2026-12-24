import { type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { expect, it } from '@effect/vitest'
import { objectKeyFor, pendingWhere } from './workspace-export.internal.ts'

/** Type-level guards, as in `../branded-identities.test.ts`; the function never runs. */
function exportWorkspacePosition(workspaceId: WorkspaceId, exportId: string) {
  return [
    objectKeyFor(workspaceId, exportId),
    // @ts-expect-error The R2 prefix is the workspace, not the export.
    objectKeyFor(exportId, workspaceId),
    pendingWhere(exportId, workspaceId),
    // @ts-expect-error The pending-row filter scopes by workspace second.
    pendingWhere(workspaceId, exportId)
  ]
}

it('refuses an export id in the workspace position of export helpers', () => {
  expect(exportWorkspacePosition).toBeTypeOf('function')
})
