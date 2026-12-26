import { m } from '@b2b-saas-starter/i18n/messages'

/** The gate and sign-in forms share the code and translate the message per request. */
export const TWO_FACTOR_REQUIRED_ERROR_CODE = 'two_factor_required'

export function twoFactorRequiredMessage(): string {
  return m.two_factor_required_message()
}
