import { listWorkspacesForUser } from '@b2b-saas-starter/capabilities/workspace-projections'

import { runCapabilities } from '../capabilities'
import { type WorkspaceDirectory } from '../workspace-directory'
import { requireRequestSession } from './auth'

/** A user without memberships gets an empty directory. */
export async function loadWorkspaceDirectoryHandler(): Promise<WorkspaceDirectory> {
  const session = await requireRequestSession()
  return runCapabilities(listWorkspacesForUser(session.user.id))
}
