import { type ApiTokenScope } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { apiTokenScopes } from '@/lib/permissions'
import { useSecretCreationForm } from './use-secret-creation-form'

import { CheckboxSetField } from '@/components/checkbox-set-field'
import { FormTextField } from '@/components/form-text-field'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { FormSubmitButton } from '@/components/form-submit-button'
import { Button } from '@/components/ui/button'
import { SecretReveal } from '@/components/secret-reveal'
import {
  createApiTokenServerFn,
  type CreateApiTokenInput,
  type RevealedApiToken
} from '@/lib/server/api-tokens'
import { m } from '@b2b-saas-starter/i18n/messages'

type ApiTokenValues = {
  name: string
  scopes: ReadonlyArray<ApiTokenScope>
  expiry: string
}

const DEFAULT_TOKEN_VALUES: ApiTokenValues = {
  name: '',
  scopes: ['read'],
  expiry: ''
}

function validateTokenName(value: string): string | undefined {
  if (value.trim().length === 0) {
    return m.token_name_required()
  }
  if (value.length > 100) {
    return m.token_name_maximum()
  }
  return
}

export type CreateApiToken = (input: {
  readonly data: CreateApiTokenInput
}) => Promise<RevealedApiToken>

/** What the form reports after a create; awaited by the submit flow. */
export type OnApiTokenCreated = (token: RevealedApiToken) => void | Promise<void>

export function ApiTokenForm({
  workspaceSlug,
  onCreated,
  createToken = createApiTokenServerFn
}: {
  readonly workspaceSlug: string
  readonly onCreated?: OnApiTokenCreated
  readonly createToken?: CreateApiToken
}) {
  const { form, created, submitError, submit, refreshPending } = useSecretCreationForm({
    workspaceSlug,
    onCreated,
    defaultValues: DEFAULT_TOKEN_VALUES,
    failureMessage: m.api_token_create_failed(),
    create: (value) => {
      const data = { workspaceSlug, name: value.name, scopes: value.scopes }
      const request = value.expiry
        ? { ...data, expiresAt: new Date(`${value.expiry}Z`).toISOString() }
        : data
      return createToken({ data: request })
    }
  })

  return (
    <form onSubmit={submit} className="grid gap-4">
      <form.Field
        name="name"
        validators={{ onChange: ({ value }) => validateTokenName(value) }}
      >
        {(field) => (
          <FormTextField
            name={field.name}
            label={m.form_token_name()}
            value={field.state.value}
            errors={field.state.meta.errors}
            onBlur={field.handleBlur}
            onChange={field.handleChange}
            placeholder={m.form_token_placeholder()}
          />
        )}
      </form.Field>

      <form.Field
        name="scopes"
        validators={{
          onChange: ({ value }) => (value.length === 0 ? m.scope_required() : undefined)
        }}
      >
        {(field) => (
          <CheckboxSetField
            name={field.name}
            legend={m.scopes()}
            options={apiTokenScopes}
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={field.handleChange}
          />
        )}
      </form.Field>

      <form.Field
        name="expiry"
        validators={{
          onChange: ({ value }) =>
            value && !(Date.parse(`${value}Z`) > Date.now())
              ? m.expiry_future_required()
              : undefined
        }}
      >
        {(field) => (
          <FormTextField
            name="create-token-expiry"
            label={m.form_expiry()}
            type="datetime-local"
            value={field.state.value}
            errors={field.state.meta.errors}
            onBlur={field.handleBlur}
            onChange={field.handleChange}
          />
        )}
      </form.Field>
      <p className="text-xs text-muted-foreground">{m.form_expiry_hint()}</p>

      {created?.needsRefresh ? (
        <Button type="submit" formNoValidate disabled={refreshPending}>
          {m.retry_action()}
        </Button>
      ) : (
        <FormSubmitButton form={form} label={m.form_create_token()} />
      )}

      {created ? (
        // The one secret this form ever shows: the `ok` variant separates it
        // from every neutral box on the page, and the title carries the copy
        // guidance — this is the only chance to take the token.
        <Alert variant="ok" className="justify-self-start">
          <AlertTitle>{m.token_created_copy_now()}</AlertTitle>
          <AlertDescription>
            <SecretReveal
              secret={created.value.token}
              label={m.form_api_token()}
              className="flex items-center gap-2"
            />
            <p className="mt-2 text-xs">{m.token_store_secret()}</p>
          </AlertDescription>
        </Alert>
      ) : null}
      {submitError ? (
        <Alert variant="destructive" className="justify-self-start">
          <AlertDescription>{submitError}</AlertDescription>
        </Alert>
      ) : null}
    </form>
  )
}
