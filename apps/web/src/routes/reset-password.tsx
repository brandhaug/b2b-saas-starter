import { useState } from 'react'
import { useAuthRequest } from '@/components/auth/auth-request'
import { pageTitle } from '@/components/page/page-title'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { useForm } from '@tanstack/react-form'
import { KeyRoundIcon } from 'lucide-react'
import { AuthCardForm, AuthNoticeCard } from '@/components/auth/auth-card-form'
import { AuthSubmitButton } from '@/components/auth/auth-submit-button'
import {
  passwordValidator,
  confirmNewPassword
} from '@/components/auth/auth-validators'
import { NewPasswordField } from '@/components/auth/new-password-field'
import { authClient } from '@/lib/auth-client'
import { pickOptionalStrings } from '@/lib/utils'
import { authErrorCopy } from '@/lib/auth-error-copy'
import { m } from '@b2b-saas-starter/i18n/messages'

export const Route = createFileRoute('/reset-password')({
  validateSearch: (search) => pickOptionalStrings(search, ['token', 'error']),
  component: ResetPasswordRoute,
  head: () => ({ meta: [{ title: pageTitle(m.public_meta_reset_password()) }] })
})

type ResetPasswordValues = {
  password: string
  confirm: string
}

function ResetPasswordRoute() {
  const { token, error } = Route.useSearch()
  return <ResetPasswordPage token={token} error={error} />
}

export function ResetPasswordPage({
  token,
  error
}: {
  readonly token?: string | undefined
  readonly error?: string | undefined
}) {
  // No token, or the token-exchange hop already rejected it: one opaque
  // state for every failure, same rule as the invitation accept page.
  if (!token || error) {
    return (
      <AuthNoticeCard
        title={m.reset_link_unusable()}
        footer={
          <p className="text-center text-sm text-muted-foreground">
            <Link
              to="/forgot-password"
              className="inline-flex items-center text-primary underline underline-offset-4 max-md:min-h-11"
            >
              {m.request_new_reset_link()}
            </Link>
          </p>
        }
      >
        <p className="text-sm text-muted-foreground">{m.reset_link_invalid()}</p>
      </AuthNoticeCard>
    )
  }

  return <ResetPasswordContent key={token} token={token} />
}

function ResetPasswordContent({ token }: { readonly token: string }) {
  const router = useRouter()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const reset = useAuthRequest(m.public_auth_reset_failed())
  const form = useForm({
    defaultValues: { password: '', confirm: '' } satisfies ResetPasswordValues,
    onSubmit: async ({ value }) =>
      reset.run(async (request) => {
        setSubmitError(null)
        const result = await authClient.resetPassword({
          newPassword: value.password,
          token
        })
        if (!request.current()) {
          return
        }
        if (result.error) {
          setSubmitError(authErrorCopy(result.error, m.public_auth_reset_failed()))
          return
        }
        // The reset revokes every session (revokeSessionsOnPasswordReset), so
        // the only honest next step is a fresh sign-in.
        request.win()
        router.history.push('/sign-in')
      })
  })

  return (
    <AuthCardForm
      title={m.choose_new_password()}
      description={m.reset_sessions_description()}
      form={form}
      submit={
        <AuthSubmitButton
          form={form}
          icon={<KeyRoundIcon className="size-4" />}
          label={m.form_reset_password()}
          submittingLabel={m.resetting()}
        />
      }
      error={submitError ?? reset.error}
    >
      <form.Field name="password" validators={{ onChange: passwordValidator }}>
        {(field) => <NewPasswordField field={field} />}
      </form.Field>

      <form.Field
        name="confirm"
        validators={{
          onChange: ({ value, fieldApi }) =>
            confirmNewPassword(value, fieldApi.form.getFieldValue('password'))
        }}
      >
        {(field) => <NewPasswordField field={field} />}
      </form.Field>
    </AuthCardForm>
  )
}
