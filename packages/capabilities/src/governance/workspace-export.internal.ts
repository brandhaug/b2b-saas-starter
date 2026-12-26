import { type WorkspaceId } from '@b2b-saas-starter/db/ids'
import { workspaceExports } from '@b2b-saas-starter/db/schema/governance'
import { randomHex } from '@b2b-saas-starter/failure/crypto'
import { and, eq } from 'drizzle-orm'
import { initialWorkspaceExportStatus } from './workspace-export.ts'

/** Each attempt uploads independently. Only the winning key becomes downloadable. */
export function objectKeyFor(workspaceId: WorkspaceId, exportId: string): string {
  return `workspaces/${workspaceId}/${exportId}/${randomHex(16)}.json.gz`
}

/** The pending row a queue message names, scoped to its workspace. */
export function pendingWhere(exportId: string, workspaceId: WorkspaceId) {
  return and(
    eq(workspaceExports.id, exportId),
    eq(workspaceExports.workspaceId, workspaceId),
    eq(workspaceExports.status, initialWorkspaceExportStatus)
  )
}
