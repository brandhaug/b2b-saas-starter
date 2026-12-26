import { type UserDeleteHooks } from '@b2b-saas-starter/auth'
import { type Locale } from '@b2b-saas-starter/i18n/locale'
import {
  AccountLifecycle,
  deletionMetadata,
  type AccountDeletionPlan
} from '@b2b-saas-starter/capabilities/governance/account-lifecycle'
import { Effect } from 'effect'

import { reportWebFailure } from '../observability'
import { runCapabilities } from '../capabilities'

/** Runs an account-lifecycle effect with the web app's binding. */
export type AccountLifecycleRunner = <A, E>(
  effect: Effect.Effect<A, E, AccountLifecycle>,
  request?: Request
) => Promise<A>

type AccountDeletedEmailInput = {
  readonly email: string
  readonly workspacesLeft: number
  readonly workspacesDeleted: number
  locale?: Locale | null
}

export type AccountDeletedEmailSender = (
  input: AccountDeletedEmailInput
) => Promise<void>

// Preparation must succeed before Better Auth deletes the user. The hooks
// share a request-keyed plan. After deletion the audit is actorless and
// both audit and email are best effort.
export function makeUserDeleteHooks(deps: {
  readonly runAccountLifecycle: AccountLifecycleRunner
  readonly sendAccountDeletedEmail: AccountDeletedEmailSender
}): UserDeleteHooks {
  const plans = new WeakMap<object, AccountDeletionPlan>()

  return {
    beforeDelete: async (user, request) => {
      const plan = await deps.runAccountLifecycle(
        Effect.flatMap(AccountLifecycle, (lifecycle) =>
          lifecycle.prepareDeletion(user.id)
        ),
        request
      )
      if (request !== undefined) {
        plans.set(request, plan)
      }
    },
    afterDelete: async (user, request) => {
      if (request === undefined) {
        return
      }
      const plan = plans.get(request)
      if (plan === undefined) {
        // No before-hook plan means no teardown ran for this request; nothing
        // this hook could record would be true.
        return
      }
      plans.delete(request)
      await deps
        .runAccountLifecycle(
          Effect.flatMap(AccountLifecycle, (lifecycle) =>
            lifecycle.recordDeleted({ userId: user.id, plan })
          ),
          request
        )
        // oxlint-disable-next-line anti-slop/no-unknown-parameters -- Promise rejection boundary; the shared logger sanitizes the unknown cause
        .catch((error: unknown) => {
          return reportWebFailure('account.deleted.audit_failed', error, request, {
            actorUserId: user.id
          })
        })
      const emailInput: AccountDeletedEmailInput = {
        email: user.email,
        ...deletionMetadata(plan)
      }
      // Better Auth passes the additional field from the row it is about to
      // remove. Carry it across this hook boundary now; querying by email after
      // deletion would lose the preference and race reuse.
      if (user.locale !== undefined) {
        emailInput.locale = user.locale
      }
      await deps.sendAccountDeletedEmail(emailInput).catch(() => {
        // Swallowed by contract, like the two-factor notification: the
        // deletion succeeded and the dispatcher's own wide event carries
        // the failure.
      })
    }
  }
}

/**
 * The hooks the auth runtime provides: the capability run carries the web
 * app's account-lifecycle binding, and the email rides the provider-light
 * dispatcher (`auth-emails.ts`).
 */
export function defaultUserDeleteHooks(): UserDeleteHooks {
  return makeUserDeleteHooks({
    runAccountLifecycle: async (effect, request) => {
      // Imported at call time, never at module scope: this module sits on the
      // auth runtime's import path, and the binding pulls the Better Auth
      // server instance in through `plugin-call`.
      const { webAccountLifecycleBinding, webAdminAccountLifecycleBinding } =
        await import('./account-binding')
      const { makeSecurityEvidenceSink } = await import('./security-evidence-sink')
      return runCapabilities(effect, {
        accountLifecycleBinding:
          request !== undefined &&
          new URL(request.url).pathname.endsWith('/admin/remove-user')
            ? webAdminAccountLifecycleBinding
            : webAccountLifecycleBinding,
        securityEvidence: makeSecurityEvidenceSink()
      })
    },
    sendAccountDeletedEmail: async (input) => {
      const { sendAccountDeletedEmail } = await import('./auth-emails')
      return sendAccountDeletedEmail(input)
    }
  })
}
