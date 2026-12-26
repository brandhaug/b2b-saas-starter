import { m } from '@b2b-saas-starter/i18n/messages'
import { FormTextField } from '@/components/form-text-field'
import { type AuthStringField } from './auth-email-field'

export function NewPasswordField({ field }: { readonly field: AuthStringField }) {
  return (
    <FormTextField
      name={field.name}
      label={
        field.name === 'confirm' ? m.form_confirm_password() : m.form_new_password()
      }
      type="password"
      autoComplete="new-password"
      value={field.state.value}
      errors={field.state.meta.errors}
      onBlur={field.handleBlur}
      onChange={field.handleChange}
      required
    />
  )
}
