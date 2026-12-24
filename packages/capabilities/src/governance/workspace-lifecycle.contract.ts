import { type UserId } from '@b2b-saas-starter/db/ids'
import { Effect } from 'effect'
import { type ContractExpect } from './contract-expect.ts'
import { type WorkspaceChangeRejected, type WorkspaceSuspended } from '../errors.ts'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { failureTag } from '../internal/failure-tag.ts'
import { WorkspaceContext } from '../workspace-context.ts'
import { AuditEventLog } from './audit-event-log.ts'
import { WorkspaceLifecycle } from './workspace-lifecycle.ts'

/**
 * The workspace-lifecycle contract: the behavior cases
 * `workspace-lifecycle.live.test.ts` runs on D1. They assert that a created
 * workspace is readable back, that renames land, that a taken slug is a
 * rejection rather than an unavailable, and that both writes are audited. Id
 * shapes and member rosters are the plugin's, so they are not asserted.
 */

export type LifecycleContractIds = {
  /** A user with no workspace of their own; each case creates one for them. */
  readonly creator: UserId
  /** The slug already taken when the suite starts. */
  readonly existingSlug: string
}

export type LifecycleContractCase = {
  readonly name: string
  readonly assert: Effect.Effect<
    void,
    CapabilityUnavailable | WorkspaceChangeRejected | WorkspaceSuspended,
    WorkspaceLifecycle | WorkspaceContext | AuditEventLog
  >
}

export function workspaceLifecycleContractCases(
  ids: LifecycleContractIds,
  expect: ContractExpect
): ReadonlyArray<LifecycleContractCase> {
  return [
    {
      name: 'creates a workspace and reads it back by its slug',
      assert: Effect.gen(function* () {
        const lifecycle = yield* WorkspaceLifecycle
        const slug = `${ids.existingSlug}-created`
        const workspace = yield* lifecycle.create({
          name: 'Created Lab',
          slug,
          userId: ids.creator
        })
        expect(workspace.slug).toBe(slug)
        expect(workspace.name).toBe('Created Lab')
      })
    },
    {
      name: 'refuses a slug that is already taken',
      assert: Effect.gen(function* () {
        const lifecycle = yield* WorkspaceLifecycle
        const outcome = yield* Effect.exit(
          lifecycle.create({
            name: 'Squatter',
            slug: ids.existingSlug,
            userId: ids.creator
          })
        )
        expect(failureTag(outcome)).toBe('WorkspaceChangeRejected')
      })
    },
    {
      name: 'renames the workspace in context',
      assert: Effect.gen(function* () {
        const lifecycle = yield* WorkspaceLifecycle
        const renamed = yield* lifecycle.rename({ name: 'Renamed Lab' })
        expect(renamed.name).toBe('Renamed Lab')
        // Everything else about the workspace survives the rename untouched.
        expect(renamed.slug).toContain('-lab')
      })
    },
    {
      // One audit case for the mutation family (delete is deliberately absent
      // below, as its note explains). Same delta-around-my-own-mutations shape
      // as the developer-platform contract's `api_token.revoked` case.
      name: 'creating and renaming a workspace records workspace audit events',
      assert: Effect.gen(function* () {
        const lifecycle = yield* WorkspaceLifecycle
        const log = yield* AuditEventLog
        const ctx = yield* WorkspaceContext
        function globalCountOf(eventType: string) {
          return Effect.map(
            log.listGlobal,
            (events) => events.filter((event) => event.eventType === eventType).length
          )
        }

        // `create` is identity-keyed, so its event is attributed to the
        // workspace being created — readable globally, not from this
        // context's per-workspace trail.
        const createdBefore = yield* globalCountOf('workspace.created')
        const created = yield* lifecycle.create({
          name: 'Audited Lab',
          slug: `${ids.existingSlug}-audited`,
          userId: ids.creator
        })
        const createdEvents = (yield* log.listGlobal).filter(
          (event) => event.eventType === 'workspace.created'
        )
        expect(createdEvents.length).toBe(createdBefore + 1)
        expect(
          createdEvents.find((event) => event.targetId === created.id)?.actorType
        ).toBe('user')
        expect(
          createdEvents.some(
            (event) => event.targetId === created.id && event.targetType === 'workspace'
          )
        ).toBe(true)

        // The rename acts on the workspace in context, so its event lands in
        // this context's own trail.
        const renamedBefore = yield* globalCountOf('workspace.renamed')
        yield* lifecycle.rename({ name: 'Audited Lab II' })
        const renamedPage = yield* log.list({ eventType: 'workspace.renamed' })
        expect(renamedPage.items.length).toBe(renamedBefore + 1)
        expect(
          renamedPage.items.find((event) => event.targetId === ctx.workspace.id)
            ?.actorType
        ).toBe(ctx.actorType)
        expect(
          renamedPage.items.some(
            (event) =>
              event.targetId === ctx.workspace.id && event.targetType === 'workspace'
          )
        ).toBe(true)
      })
    }
    // Deletion is deliberately absent from this list: `remove` acts on whatever
    // workspace the context resolves, so a case here would destroy the
    // workspace the other cases share. The suite covers it against its own
    // throwaway workspace.
  ]
}
