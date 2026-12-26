import { annotateWideEvent } from '@b2b-saas-starter/logger'
import { Effect } from 'effect'
import {
  exchangeRow,
  type AuthExchange,
  type CredentialChange
} from './auth-audit/exchanges'
import { type AuthAuditContext } from './auth-audit/shared'

/**
 * A change to an account's sign-in credentials — a hijacked session enabling
 * its own authenticator, enrolling its own passkey, swapping out the
 * password, or rotating away the owner's printed recovery codes — must not be
 * silent, so each success emails the account holder. Which exchanges those
 * are is the `notifyOnSuccess` column of the audit table in
 * `auth-audit/exchanges`: the rows already attribute these exchanges, this
 * adds the user-facing half. One notifier for every credential, because the
 * rows name the change themselves.
 */
export type CredentialChangeSender = (input: {
  readonly email: string
  readonly change: CredentialChange
}) => Promise<void>

/**
 * Best-effort security notification after a successful two-factor enable or
 * disable, passkey add or remove, backup-code rotation, or signed-in
 * password change. Never fails the auth exchange it observes: a missing
 * pre-handler context (no session), a non-2xx response, or a dispatcher
 * rejection all resolve quietly — the failure mode belongs to the wide
 * event, not to Better Auth's answer.
 */
export const notifyCredentialChangedEffect = Effect.fn('Auth.notifyCredentialChanged')(
  function* (
    exchange: AuthExchange,
    response: Response,
    send: CredentialChangeSender,
    context?: AuthAuditContext
  ) {
    const change = exchangeRow(exchange)?.notifyOnSuccess
    const email = context?.actorEmail
    if (!response.ok || change === undefined || email === undefined) {
      return
    }
    yield* Effect.tryPromise(() => send({ email, change })).pipe(
      Effect.catch(() =>
        annotateWideEvent({ authReason: 'credential_notification_failed' })
      )
    )
  }
)
