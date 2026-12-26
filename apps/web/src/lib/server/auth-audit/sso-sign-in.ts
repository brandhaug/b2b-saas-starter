import { annotateWideEvent } from '@b2b-saas-starter/logger'
import {
  AuditEventLog,
  type RecordAuditEventInput
} from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { SsoConnections } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'
import { Effect, Option, type Scope } from 'effect'

import { readSessionForCookie } from '../auth-session-read'
import { responseSessionCookies } from '../response-session-cookie'
import { runCapabilities } from '../../capabilities'
import { type RunAuditCapabilities } from './shared'

/**
 * The SSO sign-in audit (ADR 0069) — the exchange-table rows cannot express
 * it: the callback endpoints answer with a redirect whose body names nobody,
 * and the event is *workspace-scoped* (the connection's), while every
 * `EXCHANGE_ROWS` event is system-level with `workspaceId: null`.
 *
 * So this is a small sibling of `record.ts`, on the same best-effort
 * contract: after the auth handler answers, an SSO callback whose redirect
 * carries no `error` records `auth.sso_sign_in`, attributed by reading the
 * session cookie the response just set; a redirect carrying an error records
 * `auth.sso_sign_in_failed`, unattributed (there is no session to read).
 * A failure of the audit itself annotates the caller's wide event — it never
 * fails the auth response.
 */

/** The SSO callback shapes: OIDC redirect-back and the SAML ACS. */
const callbackPath = /^\/api\/auth\/sso\/(?:callback|saml2\/sp\/acs)\/([^/]+)$/

/** A redirect without an `error` param is the plugin's success shape. */
function callbackFailed(response: Response): boolean {
  if (response.status >= 400) {
    return true
  }
  const location = response.headers.get('location')
  if (location === null) {
    return false
  }
  return URL.parse(location)?.searchParams.has('error') ?? true
}

export const recordSsoSignInAudit = Effect.fn('AuthAudit.recordSsoSignIn')(function* (
  exchange: { readonly method: string; readonly pathname: string },
  response: Response,
  run: RunAuditCapabilities = runCapabilities
): Effect.fn.Return<void, never, Scope.Scope> {
  const pathId = callbackPath.exec(exchange.pathname)?.[1]
  if (pathId === undefined) {
    return
  }
  const providerId = yield* Effect.try(() => decodeURIComponent(pathId)).pipe(
    Effect.catch(() =>
      annotateWideEvent({ skipReason: 'sso_audit_invalid_provider' }).pipe(
        Effect.as(null)
      )
    )
  )
  if (providerId === null) {
    return
  }

  // Preserve an unscoped event for a missing provider or failed lookup.
  const provider = yield* Effect.tryPromise(() =>
    runCapabilities(
      Effect.flatMap(SsoConnections, (sso) => sso.resolveProvider(providerId))
    )
  ).pipe(
    Effect.catch(() =>
      annotateWideEvent({ auditFailureReason: 'sso_provider_lookup_failed' }).pipe(
        Effect.as(Option.none())
      )
    )
  )
  const workspaceId = Option.getOrNull(provider)?.workspaceId ?? null

  if (callbackFailed(response)) {
    yield* writeAndReport(run, {
      workspaceId,
      actorUserId: null,
      actorType: 'user',
      eventType: 'auth.sso_sign_in_failed',
      targetType: 'session',
      targetId: null,
      metadata: { providerId, statusCode: response.status }
    })
    return
  }

  // Success: attribute the event to the user the response just signed in.
  const cookie = responseSessionCookies(response)
  if (cookie === null) {
    return
  }
  const attributed = yield* Effect.tryPromise(() => readSessionForCookie(cookie)).pipe(
    Effect.catch(() =>
      annotateWideEvent({ skipReason: 'sso_audit_session_read_failed' }).pipe(
        Effect.as(null)
      )
    )
  )
  if (attributed === null) {
    return
  }
  yield* writeAndReport(run, {
    workspaceId,
    actorUserId: attributed.user.id,
    actorType: 'user',
    eventType: 'auth.sso_sign_in',
    targetType: 'session',
    targetId: attributed.session.id,
    metadata: { providerId }
  })
})

/**
 * Best-effort by contract (a D1 hiccup must not fail an auth response the
 * plugin already answered): the write is attempted, its failure annotated on
 * the wide event the caller is inside.
 */
function writeAndReport(
  run: RunAuditCapabilities,
  input: RecordAuditEventInput
): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const failed = yield* Effect.promise(() =>
      run(Effect.flatMap(AuditEventLog, (audit) => audit.record(input)))
        .then(() => false)
        .catch(() => true)
    )
    if (failed) {
      yield* Effect.annotateLogsScoped({ ssoAuditError: 'write_failed' })
    }
  })
}
