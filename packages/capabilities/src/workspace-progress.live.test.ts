import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { user } from '@b2b-saas-starter/db/schema/auth'
import { workspaceMembers, workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { describe, expect, layer } from '@effect/vitest'
import { Effect, Redacted } from 'effect'

import { ApiTokenRegistry } from './developer-platform/api-token-registry.ts'
import { WebhookEndpoints } from './developer-platform/webhook-endpoints.ts'
import { WorkspaceOnboarding } from './governance/workspace-onboarding.ts'
import { type CapabilityBindings } from './layers.ts'
import { demoUserIdentity, seedWorkspaceRecord } from './seed-identity.ts'
import { inWorkspace, LIVE_SUITE_TIMEOUT } from './testing/live-harness.ts'
import { seedWorkspaceCapabilities } from './testing/seed-workspace.ts'
import { workspaceProgress } from './workspace-projections.ts'

/**
 * `workspaceProgress` stores nothing except the dismissal: each case writes the
 * rows a step derives from and asserts the step. The cases that need a clean
 * checklist get a workspace of their own.
 */

let cases = 0

const freshWorkspace = Effect.fn('WorkspaceProjectionsTest.freshWorkspace')(
  function* () {
    const db = yield* Database
    cases += 1
    const id = WorkspaceId.make(`wrk_progress_${cases}`)
    const slug = `progress-${cases}`
    const userId = UserId.make(`usr_progress_${cases}`)
    yield* db
      .insert(workspaces)
      .values({ id, slug, name: 'Progress', planId: seedWorkspaceRecord.planId })
    yield* db.insert(user).values({
      id: userId,
      name: 'Owner',
      email: `${userId}@progress.test`
    })
    yield* db
      .insert(workspaceMembers)
      .values({ id: `mem_${userId}`, workspaceId: id, userId, role: 'owner' })
    return { id, slug, userId }
  }
)

const billingBindings: CapabilityBindings = {
  billing: {
    secretKey: Redacted.make('sk_test_progress'),
    priceIds: { team: 'price_team' }
  }
}

const progress = Effect.gen(function* () {
  const tokens = yield* ApiTokenRegistry
  const endpoints = yield* WebhookEndpoints
  return yield* workspaceProgress({
    developerPlatform: {
      tokenCount: (yield* tokens.list).length,
      webhookCount: (yield* endpoints.list).length
    }
  })
})

function completedIds(steps: ReadonlyArray<{ id: string; complete: boolean }>) {
  const ids: Array<string> = []
  for (const step of steps) {
    if (step.complete) {
      ids.push(step.id)
    }
  }
  return ids
}

layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'workspace progress over D1',
  (it) => {
    describe('workspaceProgress', () => {
      it.effect('is empty for a fresh single-owner workspace without billing', () =>
        Effect.gen(function* () {
          const workspace = yield* freshWorkspace()
          const result = yield* inWorkspace(workspace.slug, progress, workspace)
          expect(result.steps.map((step) => step.id)).toEqual([
            'invite_member',
            'create_api_token',
            'add_webhook_endpoint',
            'enable_two_factor'
          ])
          expect(result.completedCount).toBe(0)
          expect(result.totalCount).toBe(4)
          expect(result.dismissedAt).toBeNull()
        })
      )

      it.effect('ticks each step from its own rows and reopens a revoked token', () =>
        Effect.gen(function* () {
          const db = yield* Database
          const workspace = yield* freshWorkspace()
          yield* inWorkspace(
            workspace.slug,
            Effect.gen(function* () {
              const tokens = yield* ApiTokenRegistry
              const token = yield* tokens.create({
                name: 'Progress token',
                scopes: ['read']
              })
              expect(completedIds((yield* progress).steps)).toEqual([
                'create_api_token'
              ])
              const endpoints = yield* WebhookEndpoints
              yield* endpoints.create({
                url: 'https://hooks.example.com/progress',
                events: ['api_token.created']
              })
              yield* db.insert(workspaceMembers).values({
                id: `mem_second_${workspace.id}`,
                workspaceId: workspace.id,
                userId: demoUserIdentity.id,
                role: 'member'
              })
              expect(completedIds((yield* progress).steps)).toEqual([
                'invite_member',
                'create_api_token',
                'add_webhook_endpoint'
              ])
              yield* tokens.revoke({ tokenId: token.id })
              expect(completedIds((yield* progress).steps)).toEqual([
                'invite_member',
                'add_webhook_endpoint'
              ])
            }),
            workspace
          )
        })
      )

      it.effect('ticks two-factor for the actor who has it, and for no one else', () =>
        Effect.gen(function* () {
          const db = yield* Database
          const workspace = yield* freshWorkspace()
          const second = UserId.make(`usr_two_factor_${workspace.id}`)
          yield* db.insert(user).values({
            id: second,
            name: 'Two factor',
            email: `${second}@progress.test`,
            twoFactorEnabled: true
          })
          yield* db.insert(workspaceMembers).values({
            id: `mem_${second}`,
            workspaceId: workspace.id,
            userId: second,
            role: 'member'
          })
          function read(actor?: { readonly userId: UserId }) {
            return inWorkspace(workspace.slug, progress, actor).pipe(
              Effect.map((result) => completedIds(result.steps))
            )
          }
          expect(yield* read({ userId: second })).toContain('enable_two_factor')
          expect(yield* read(workspace)).not.toContain('enable_two_factor')
          expect(yield* read()).not.toContain('enable_two_factor')
        })
      )

      it.effect('adds the plan step only when billing is configured', () =>
        Effect.gen(function* () {
          const workspace = yield* freshWorkspace()
          const result = yield* inWorkspace(
            workspace.slug,
            progress,
            workspace,
            billingBindings
          )
          expect(result.totalCount).toBe(5)
          expect(completedIds(result.steps)).toEqual(['choose_plan'])
        })
      )

      it.effect('omits developer-platform steps the caller may not read', () =>
        Effect.gen(function* () {
          const result = yield* inWorkspace(
            seedWorkspaceRecord.slug,
            workspaceProgress({ developerPlatform: null }),
            { userId: demoUserIdentity.id }
          )
          expect(result.steps.map((step) => step.id)).toEqual([
            'invite_member',
            'enable_two_factor'
          ])
        })
      )

      it.effect('reports a dismissal', () =>
        Effect.gen(function* () {
          const workspace = yield* freshWorkspace()
          const result = yield* inWorkspace(
            workspace.slug,
            Effect.gen(function* () {
              const onboarding = yield* WorkspaceOnboarding
              yield* onboarding.dismiss
              return yield* progress
            }),
            workspace
          )
          expect(result.dismissedAt).not.toBeNull()
        })
      )

      it.effect('shows the Seed Workspace one step short for the demo owner', () =>
        Effect.gen(function* () {
          const result = yield* inWorkspace(seedWorkspaceRecord.slug, progress, {
            userId: demoUserIdentity.id
          })
          expect(completedIds(result.steps)).toEqual([
            'invite_member',
            'create_api_token',
            'add_webhook_endpoint'
          ])
          expect(result.dismissedAt).toBeNull()
        })
      )
    })
  }
)
