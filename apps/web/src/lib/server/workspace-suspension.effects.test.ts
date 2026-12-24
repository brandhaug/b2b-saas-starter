// oxlint-disable-next-line import/no-unassigned-import -- Binds the seeded D1 the handlers read.
import '@/test/seeded-worker-env'
import { UserId } from '@b2b-saas-starter/db/ids'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'

import { seedWorkspaceRecord } from '@b2b-saas-starter/capabilities/seed-identity'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import {
  testWorkspaceContext,
  type Actor
} from '@b2b-saas-starter/capabilities/workspace-context'

import { provideCapabilities } from '../capabilities'
import {
  workspaceRecoveryPayload,
  workspaceSuspensionGate
} from './workspace-suspension.effects'

function actor(userId: UserId, role: Actor['role']): Actor {
  return { userId, role, systemRole: 'user', banned: false }
}

describe('workspace recovery projection', () => {
  it.effect('returns only recovery data and projects controls by permission', () =>
    Effect.gen(function* () {
      const suspension = yield* WorkspaceSuspensionService
      yield* suspension.transition({
        workspaceId: seedWorkspaceRecord.id,
        action: 'suspend',
        actor: { userId: UserId.make('usr_demo') },
        internalReason: 'private operator note',
        customerExplanation: 'Update the payment method or contact support.'
      })

      const owner = yield* workspaceRecoveryPayload.pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_demo'), 'owner')
          )
        )
      )
      const admin = yield* workspaceRecoveryPayload.pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_ops'), 'admin')
          )
        )
      )
      const member = yield* workspaceRecoveryPayload.pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_dev'), 'member')
          )
        )
      )

      expect(owner).toMatchObject({
        status: 'suspended',
        customerExplanation: 'Update the payment method or contact support.',
        canViewExplanation: true,
        canManageBilling: true
      })
      expect(owner.apiTokens).not.toBeNull()
      expect(owner.ssoConnections).not.toBeNull()
      expect(admin.customerExplanation).toBe(
        'Update the payment method or contact support.'
      )
      expect(admin.apiTokens).not.toBeNull()
      expect(admin.ssoConnections).toBeNull()
      expect(member).toMatchObject({
        status: 'suspended',
        customerExplanation: null,
        canViewExplanation: false,
        canManageBilling: false,
        billingConfigured: false,
        apiTokens: null,
        ssoConnections: null
      })
      expect(Object.keys(owner).toSorted()).toEqual([
        'apiTokens',
        'billingConfigured',
        'canManageBilling',
        'canViewExplanation',
        'changedAt',
        'customerExplanation',
        'ssoConnections',
        'status',
        'viewer',
        'workspaceId',
        'workspaceName'
      ])
      expect(JSON.stringify(owner)).not.toContain('private operator note')
    }).pipe(provideCapabilities)
  )
})

describe('workspace subtree gate', () => {
  it.effect('asks for verification from privileged roles only', () =>
    Effect.gen(function* () {
      // None of these sessions carries stored evidence, so this states who is
      // *asked* to verify, not who passes.
      const owner = yield* workspaceSuspensionGate('ses_owner').pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_demo'), 'owner')
          )
        )
      )
      const admin = yield* workspaceSuspensionGate('ses_admin').pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_ops'), 'admin')
          )
        )
      )
      const member = yield* workspaceSuspensionGate('ses_member').pipe(
        Effect.provide(
          testWorkspaceContext(
            seedWorkspaceRecord,
            actor(UserId.make('usr_dev'), 'member')
          )
        )
      )
      expect(owner.strongAuthenticationRequired).toBe(true)
      expect(admin.strongAuthenticationRequired).toBe(true)
      // A plain member holds nothing privileged, so nothing is asked of them.
      expect(member.strongAuthenticationRequired).toBe(false)
    }).pipe(provideCapabilities)
  )
})
