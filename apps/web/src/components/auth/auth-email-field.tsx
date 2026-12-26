import { m } from '@b2b-saas-starter/i18n/messages'
import { FormTextField } from '@/components/form-text-field'

export type AuthStringField = {
  readonly name: string
  readonly state: {
    readonly value: string
    readonly meta: { readonly errors: ReadonlyArray<unknown> }
  }
  readonly handleBlur: () => void
  readonly handleChange: (value: string) => void
}

type AuthEmailFieldProps = {
  readonly field: AuthStringField
  readonly passkeys?: boolean
}

export function AuthEmailField({ field, passkeys }: AuthEmailFieldProps) {
  return (
    <FormTextField
      name={field.name}
      label={m.form_email()}
      type="email"
      placeholder={m.email_placeholder()}
      // Conditional passkey UI requires webauthn to be the final token.
      autoComplete={passkeys ? 'email webauthn' : 'email'}
      value={field.state.value}
      errors={field.state.meta.errors}
      onBlur={field.handleBlur}
      onChange={field.handleChange}
      required
    />
  )
}
