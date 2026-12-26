import { UserId } from '@b2b-saas-starter/db/ids'
import { Database } from '@b2b-saas-starter/db/service'
import { WorkspaceExports } from './governance/workspace-export.ts'
import { SsoConnections } from './governance/workspace-sso-connections.ts'
import { NotificationFeed } from './notifications/notification-feed.ts'
import { Effect, Option, Redacted } from 'effect'
import { describe, expect, layer } from '@effect/vitest'

import { WorkspaceInvitations } from './governance/workspace-invitations.ts'
import { WorkspaceMembership } from './governance/workspace-membership.ts'
import { selectCapabilitiesLayer, selectWorkspaceLayer } from './runtime.ts'
import { WorkspaceCaller } from './workspace-context.ts'
import {
  fakeInvitationBinding,
  fakeSsoBinding,
  LIVE_SUITE_TIMEOUT,
  TestD1,
  TestDatabase
} from './testing/live-harness.ts'

// An app hands its plugin bindings to these selectors per call, so selecting a
// layer never loads the Better Auth server instance. Every other live suite is
// handed a layer already built — these cases exercise the selection an app
// actually makes, and so are the only cases that prove a binding put on
// `StarterEnv` reaches the capability at all.
layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live layer selection from StarterEnv',
  (it) => {
    describe('live layer selection from StarterEnv', () => {
      it.effect(
        'preserves typed bindings and prefers worker overrides per field in both selectors',
        () =>
          Effect.gen(function* () {
            const DB = yield* TestD1
            const calls: Array<string> = []
            function queue(name: string) {
              return {
                sendBatch: () => {
                  calls.push(name)
                  return Promise.resolve()
                }
              }
            }
            const options = {
              DB,
              notificationEmailQueue: queue('typed'),
              workspaceExports: {
                queue: { send: () => Promise.resolve() },
                bucket: {
                  put: () => Promise.resolve(),
                  get: () => Promise.resolve(null)
                }
              }
            }
            const publish = Effect.gen(function* () {
              const exports = yield* WorkspaceExports
              expect(yield* exports.availability).toEqual({ available: true })
              const feed = yield* NotificationFeed
              yield* feed.notifyUser({
                userId: UserId.make('usr_owner'),
                kind: 'api_token.created',
                title: 'Token',
                message: 'Created'
              })
            })
            yield* publish.pipe(Effect.provide(selectCapabilitiesLayer(options)))
            yield* publish.pipe(
              Effect.provide(
                selectWorkspaceLayer(options, 'live-lab', WorkspaceCaller.system)
              )
            )
            yield* publish.pipe(
              Effect.provide(
                selectWorkspaceLayer(
                  {
                    ...options,
                    NOTIFICATION_EMAIL_QUEUE: queue('worker'),
                    WORKSPACE_EXPORT_QUEUE: options.workspaceExports.queue
                  },
                  'live-lab',
                  WorkspaceCaller.system
                )
              )
            )
            expect(calls).toEqual(['typed', 'typed', 'worker'])
          })
      )
      it.effect('round trips discovered OIDC endpoints through the SSO binding', () =>
        Effect.gen(function* () {
          const DB = yield* TestD1
          const db = yield* Database
          const { binding } = fakeSsoBinding(db)
          const issuer = 'https://idp.oidc.test'
          const endpoints = {
            authorizationEndpoint: `${issuer}/authorize`,
            tokenEndpoint: `${issuer}/token`,
            jwksEndpoint: `${issuer}/jwks`,
            userInfoEndpoint: `${issuer}/userinfo`
          }
          yield* Effect.gen(function* () {
            const sso = yield* SsoConnections
            const connection = yield* sso.create({
              protocol: 'oidc',
              domain: 'oidc.test',
              issuer,
              clientId: 'oidc-client',
              clientSecret: Redacted.make('oidc-secret'),
              endpoints,
              defaultWorkspaceRole: 'member'
            })
            const detail = yield* sso.describe({ providerId: connection.id })
            expect(Option.getOrNull(detail)?.oidc).toEqual(endpoints)
          }).pipe(
            Effect.provide(
              selectWorkspaceLayer(
                { DB, ssoBinding: binding },
                'live-lab',
                WorkspaceCaller.user(UserId.make('usr_owner'))
              )
            )
          )
        })
      )
      it.effect('carries the invitation binding into the workspace layer', () =>
        Effect.gen(function* () {
          const db = yield* Database
          const d1 = yield* TestD1
          const { binding, calls } = fakeInvitationBinding(db)

          const created = yield* Effect.provide(
            Effect.flatMap(WorkspaceInvitations, (invitations) =>
              invitations.create({
                email: 'selected@live-invite.test',
                role: 'member'
              })
            ),
            selectWorkspaceLayer(
              { DB: d1, invitationBinding: binding },
              'live-lab',
              WorkspaceCaller.user(UserId.make('usr_owner'))
            )
          )

          expect(created.email).toBe('selected@live-invite.test')
          // The workspace id comes from the slug the selector resolved, so this
          // also proves the live `WorkspaceContext` was the one selected.
          expect(calls).toEqual([
            {
              workspaceId: 'wrk_live',
              email: 'selected@live-invite.test',
              role: 'member'
            }
          ])
        })
      )

      it.effect('selects the live layer for an identity-keyed read', () =>
        Effect.gen(function* () {
          const d1 = yield* TestD1
          const memberships = yield* Effect.provide(
            Effect.flatMap(WorkspaceMembership, (membership) =>
              membership.listWorkspacesForUser(UserId.make('usr_owner'))
            ),
            selectCapabilitiesLayer({ DB: d1 })
          )

          expect(memberships.map((each) => each.workspace.slug)).toContain('live-lab')
        })
      )
    })
  }
)
