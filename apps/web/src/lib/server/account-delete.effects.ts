import {
  AccountLifecycle,
  type AccountDeletionPlan
} from '@b2b-saas-starter/capabilities/governance/account-lifecycle'
import { Effect } from 'effect'
import { needsStrongAuthentication, toSystemRole } from '@b2b-saas-starter/authz/client'
import {
  StrongAuthentication,
  StrongAuthenticationRequired
} from '@b2b-saas-starter/capabilities/governance/strong-authentication'

import { runCapabilities } from '../capabilities'
import { requireRequestSession } from './auth'
import { webAccountLifecycleBinding } from './account-binding'
import { type DeleteAccountInput } from './account'
import { makeSecurityEvidenceSink } from './security-evidence-sink'
import { requireRecentAuthentication } from './strong-authentication.effects'

// account.ts imports this handler dynamically to keep the Better Auth binding server-only.
export async function deleteAccountHandler(
  input: DeleteAccountInput
): Promise<AccountDeletionPlan> {
  const session = await requireRequestSession()
  await requireRecentAuthentication(session)
  return runCapabilities(
    Effect.gen(function* () {
      if (session.session.impersonatedBy) {
        return yield* new StrongAuthenticationRequired()
      }
      const lifecycle = yield* AccountLifecycle
      const plan = yield* lifecycle.planDeletion(session.user.id)
      // Account deletion spans every membership, including workspaces that are
      // not active in this browser session.
      if (
        needsStrongAuthentication({ systemRole: toSystemRole(session.user.role) }) ||
        plan.steps.some((step) =>
          needsStrongAuthentication({ workspaceRole: step.role })
        )
      ) {
        const authentication = yield* StrongAuthentication
        yield* authentication.require({
          userId: session.user.id,
          sessionId: session.session.id
        })
      }
      return yield* lifecycle.deleteAccount({
        userId: session.user.id,
        password: input.password
      })
    }),
    {
      accountLifecycleBinding: webAccountLifecycleBinding,
      securityEvidence: makeSecurityEvidenceSink()
    }
  )
}
