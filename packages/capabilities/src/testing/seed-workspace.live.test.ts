import { SsoConnections } from '../governance/workspace-sso-connections.ts'
import { Effect, Option } from 'effect'
import { expect, layer } from '@effect/vitest'
import { AuditEventLog } from '../governance/audit-event-log.ts'
import { NotificationFeed } from '../notifications/notification-feed.ts'
import { NotificationPreferences } from '../notifications/notification-preferences.ts'
import {
  ApiTokenRegistry,
  SEED_API_TOKEN,
  SEED_READONLY_API_TOKEN
} from '../developer-platform/api-token-registry.ts'
import { WorkspaceMembership } from '../governance/workspace-membership.ts'
import { demoMemberIdentity, demoUserIdentity, seedMembers } from '../seed-identity.ts'
import {
  seedAuditEvents,
  seedNotifications,
  seedSsoConnections
} from '../seed-fixture.ts'
import {
  liveWorkspaceContext,
  WorkspaceCaller,
  WorkspaceContext
} from '../workspace-context.ts'
import { LIVE_SUITE_TIMEOUT } from './live-harness.ts'
import { seedWorkspaceCapabilities } from './seed-workspace.ts'

// How the seeded database could be wrong: a statement D1 refuses, a member who
// cannot open the workspace, a documented token that does not verify, or
// system-level audit rows leaking into the workspace trail.
layer(seedWorkspaceCapabilities(), { timeout: LIVE_SUITE_TIMEOUT })(
  'Seed Workspace on D1',
  (it) => {
    it.effect('every fixture member resolves the workspace with their role', () =>
      Effect.forEach(seedMembers, (member) =>
        Effect.gen(function* () {
          const context = yield* WorkspaceContext
          expect(context.actor?.role).toBe(member.role)
          const membership = yield* WorkspaceMembership
          expect(yield* membership.listMembers).toHaveLength(seedMembers.length)
        }).pipe(
          Effect.provide(
            liveWorkspaceContext('starter-lab', WorkspaceCaller.user(member.id))
          )
        )
      )
    )

    it.effect('retains the example connection’s OIDC endpoints', () =>
      Effect.gen(function* () {
        const sso = yield* SsoConnections
        for (const connection of seedSsoConnections) {
          const result = yield* sso.describe({ providerId: connection.id })
          expect(Option.getOrNull(result)?.oidc).toEqual(connection.oidc)
        }
      }).pipe(
        Effect.provide(liveWorkspaceContext('starter-lab', WorkspaceCaller.system))
      )
    )
    it.effect('the documented tokens verify with their own scopes', () =>
      Effect.gen(function* () {
        const tokens = yield* ApiTokenRegistry
        expect((yield* tokens.verifyBearerToken(SEED_API_TOKEN)).scopes).toEqual([
          'read',
          'write',
          'admin'
        ])
        expect(
          (yield* tokens.verifyBearerToken(SEED_READONLY_API_TOKEN)).scopes
        ).toEqual(['read'])
      })
    )

    it.effect('the workspace trail holds only workspace events', () =>
      Effect.gen(function* () {
        const audit = yield* AuditEventLog
        const page = yield* audit.list()
        expect(page.items.map((event) => event.id).toSorted()).toEqual(
          seedAuditEvents
            .filter((event) => event.workspaceId !== undefined)
            .map((event) => event.id)
            .toSorted()
        )
        const feed = yield* NotificationFeed
        expect(yield* feed.list).toHaveLength(seedNotifications.length)
      }).pipe(
        Effect.provide(liveWorkspaceContext('starter-lab', WorkspaceCaller.system))
      )
    )

    it.effect('the demo owner has a mix of channels and the member has defaults', () =>
      Effect.gen(function* () {
        const preferences = yield* NotificationPreferences
        expect(yield* preferences.resolve(demoUserIdentity.id, 'announcement')).toBe(
          'off'
        )
        expect(
          yield* preferences.resolve(demoUserIdentity.id, 'api_token.created')
        ).toBe('digest')
        expect(yield* preferences.resolve(demoMemberIdentity.id, 'announcement')).toBe(
          'digest'
        )
      })
    )
  }
)
