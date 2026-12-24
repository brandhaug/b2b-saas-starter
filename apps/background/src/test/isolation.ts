import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { Effect } from 'effect'

/** Two owned workspaces, for tests that queue one's work beside the other's. */
export function twoWorkspaces(name: string) {
  return Effect.gen(function* () {
    const db = yield* Database
    const a = {
      id: WorkspaceId.make(`wrk_${name}_a`),
      slug: `${name}-a`,
      userId: UserId.make('usr_owner')
    }
    const b = {
      id: WorkspaceId.make(`wrk_${name}_b`),
      slug: `${name}-b`,
      userId: UserId.make('usr_outsider')
    }
    for (const workspace of [a, b]) {
      yield* db.insert(workspaces).values({
        id: workspace.id,
        slug: workspace.slug,
        name: workspace.slug,
        planId: 'team'
      })
      yield* db.insert(workspaceMembers).values({
        id: `mem_${workspace.id}`,
        workspaceId: workspace.id,
        userId: workspace.userId,
        role: 'owner'
      })
    }
    return { a, b }
  })
}

export function envelope(body: unknown, attempts = 1) {
  return { id: 'queue-isolation', body, attempts }
}

export function queued<T>(messages: ReadonlyArray<T>, index = 0): T {
  const message = messages[index]
  if (message === undefined) {
    throw new Error('expected a producer to enqueue work')
  }
  return message
}
