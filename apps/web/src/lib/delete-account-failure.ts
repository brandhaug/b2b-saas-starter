import { causeMessage } from './cause-message'
import { m } from '@b2b-saas-starter/i18n/messages'

// Account deletion uses a stable error name for its two client-facing refusals.
export const ACCOUNT_DELETION_REJECTED_NAME = 'AccountDeletionRejected'
export const ACCOUNT_DELETION_BLOCKED_NAME = 'AccountDeletionBlocked'

// oxlint-disable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof -- `unknown` is the input: a rejected promise's value has no boundary schema, and probing it realm-safe needs one typeof
export function describeDeleteFailure(thrown: unknown): string {
  if (typeof thrown === 'object' && thrown !== null && 'name' in thrown) {
    if (thrown.name === ACCOUNT_DELETION_REJECTED_NAME) {
      return m.public_auth_delete_password_rejected()
    }
    if (thrown.name === ACCOUNT_DELETION_BLOCKED_NAME) {
      return m.public_auth_delete_blocked()
    }
  }
  return causeMessage(thrown, m.public_auth_delete_failed())
}
// oxlint-enable anti-slop/no-unknown-parameters, anti-slop/no-runtime-typeof
