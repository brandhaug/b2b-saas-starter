import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useClientValue } from '@/lib/client-only-value'
import { PublicLayout } from '@/components/public-layout'
import { AuthShell } from '@/components/auth/auth-shell'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { m } from '@b2b-saas-starter/i18n/messages'

/**
 * The only part of the form API the shell reads. Structural so it accepts any
 * `useForm` result regardless of its value/validator generics.
 */
export type SubscribableForm = {
  readonly handleSubmit: () => void | Promise<void>
}

/**
 * The card + form shell every auth screen renders: PublicLayout → centered
 * Card → one `<form>` wrapping the fields, the submit control and — last, so
 * it sits at the point of action — the error alert.
 *
 * The e2e hydration signal is set here by construction: every auth form gets
 * `data-hydrated` once React hydrates, with no per-route copy to forget.
 *
 * `form` may be `null` for a card that carries no form (e.g. the sent
 * confirmation on forgot-password); the children then render without a
 * `<form>` wrapper.
 */
export function AuthCardForm({
  title,
  description,
  form,
  submit,
  error,
  notice,
  footer,
  children,
  appearance = 'default'
}: {
  readonly title: string
  readonly description?: ReactNode
  /** `null` renders the children without a `<form>` wrapper. */
  readonly form: SubscribableForm | null
  /** The submit control — an `<AuthSubmitButton>` in practice. */
  readonly submit?: ReactNode
  /** Submit failure message; rendered as a destructive alert inside the form. */
  readonly error?: string | null
  /** Guidance rather than failure (e.g. a require-SSO domain refusing the password path). */
  readonly notice?: string | null
  /** Rendered in the card body after the form (links, hints). */
  readonly footer?: ReactNode
  readonly children: ReactNode
  /** The dedicated entry shell is reserved for sign-in and sign-up. */
  readonly appearance?: 'default' | 'entry'
}) {
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) {
      errorRef.current?.focus()
    }
  }, [error])
  // One alert for both branches: a card without a form (the consent page)
  // still has errors to show.
  const errorAlert = error ? (
    <Alert ref={errorRef} tabIndex={-1} variant="destructive">
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  ) : null
  const content = (
    <main
      id="main-content"
      tabIndex={-1}
      className={
        appearance === 'entry'
          ? 'w-full'
          : 'mx-auto grid w-full max-w-md flex-1 place-items-center px-4 py-12 outline-none'
      }
    >
      <Card variant={appearance === 'entry' ? 'plain' : 'default'} className="w-full">
        <CardHeader>
          <CardTitle
            as="h1"
            typography={appearance === 'entry' ? 'display' : 'default'}
          >
            {title}
          </CardTitle>
          {description ? (
            <p className="text-sm text-muted-foreground">{description}</p>
          ) : null}
        </CardHeader>
        <CardContent
          className="grid gap-4"
          data-input-appearance={appearance === 'entry' ? 'solid' : undefined}
        >
          {form === null ? (
            <div className="grid gap-4">
              {children}
              {errorAlert}
            </div>
          ) : (
            <AuthForm
              form={form}
              feedback={
                <>
                  {errorAlert}
                  {notice ? (
                    <Alert>
                      <AlertDescription>{notice}</AlertDescription>
                    </Alert>
                  ) : null}
                </>
              }
            >
              {children}
              {submit}
            </AuthForm>
          )}
          {footer}
          {appearance === 'entry' ? null : (
            <p className="text-center text-sm text-muted-foreground">
              <Link
                to="/help"
                reloadDocument
                className="inline-flex items-center underline underline-offset-4 max-md:min-h-11"
              >
                {m.public_meta_support()}
              </Link>
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  )
  return appearance === 'entry' ? (
    <AuthShell>{content}</AuthShell>
  ) : (
    <PublicLayout>{content}</PublicLayout>
  )
}

export function AuthForm({
  form,
  children,
  feedback
}: {
  readonly form: SubscribableForm
  readonly children: ReactNode
  readonly feedback?: ReactNode
}) {
  // Hydration signal for e2e and the pre-hydration guard: the fieldset stays
  // disabled until React attaches the submit handler, while method="post"
  // keeps an unexpected native fallback from putting credentials in the URL.
  const hydrated = useClientValue(() => true, false)

  return (
    <form
      method="post"
      data-hydrated={hydrated ? 'true' : undefined}
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
      className="grid gap-4"
    >
      <fieldset disabled={!hydrated} className="contents">
        {children}
      </fieldset>
      {feedback}
      {hydrated ? null : (
        <output className="text-sm text-muted-foreground">
          {m.public_auth_initializing()}
        </output>
      )}
    </form>
  )
}

export function AuthNoticeCard({
  title,
  description,
  error,
  footer,
  children
}: {
  readonly title: string
  readonly description?: ReactNode
  readonly error?: string | null
  readonly footer?: ReactNode
  readonly children: ReactNode
}) {
  return (
    <AuthCardForm
      title={title}
      description={description}
      form={null}
      {...(error === undefined ? {} : { error })}
      footer={footer}
    >
      {children}
    </AuthCardForm>
  )
}
