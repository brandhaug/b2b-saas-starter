import { WEBHOOK_EVENT_TYPES } from '@b2b-saas-starter/capabilities/developer-platform/webhook-events'
import { type WebhookEventType } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { useSecretCreationForm } from './use-secret-creation-form'

import { CheckboxSetField } from '@/components/checkbox-set-field'
import { FormTextField } from '@/components/form-text-field'
import { Identifier } from '@/components/page/identifier'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { FormSubmitButton } from '@/components/form-submit-button'
import {
  createWebhookEndpointServerFn,
  type CreateWebhookInput,
  type RevealedWebhookEndpoint
} from '@/lib/server/webhooks'
import { Button } from '@/components/ui/button'
import { m } from '@b2b-saas-starter/i18n/messages'

type WebhookValues = {
  url: string
  events: ReadonlyArray<WebhookEventType>
}

const DEFAULT_VALUES: WebhookValues = {
  url: '',
  events: ['api_token.created']
}

function validateUrl(value: string): string | undefined {
  if (value.trim().length === 0) {
    return m.endpoint_url_required()
  }
  return
}

export type CreateWebhookEndpoint = (input: {
  readonly data: CreateWebhookInput
}) => Promise<RevealedWebhookEndpoint>

export function WebhookForm({
  workspaceSlug,
  onCreated,
  createEndpoint = createWebhookEndpointServerFn
}: {
  readonly workspaceSlug: string
  readonly onCreated?: (created: RevealedWebhookEndpoint) => void | Promise<void>
  readonly createEndpoint?: CreateWebhookEndpoint
}) {
  const { form, created, submitError, submit, refreshPending } = useSecretCreationForm({
    workspaceSlug,
    onCreated,
    defaultValues: DEFAULT_VALUES,
    failureMessage: m.webhook_create_failed(),
    create: (value) =>
      createEndpoint({ data: { workspaceSlug, url: value.url, events: value.events } })
  })

  return (
    <form onSubmit={submit} className="grid gap-4">
      <form.Field
        name="url"
        validators={{ onChange: ({ value }) => validateUrl(value) }}
      >
        {(field) => (
          <FormTextField
            name={field.name}
            label={m.endpoint_url()}
            value={field.state.value}
            errors={field.state.meta.errors}
            onBlur={field.handleBlur}
            onChange={field.handleChange}
            placeholder={m.endpoint_url_placeholder()}
          />
        )}
      </form.Field>

      <form.Field
        name="events"
        validators={{
          onChange: ({ value }) =>
            value.length === 0 ? m.webhook_event_required() : undefined
        }}
      >
        {(field) => (
          <CheckboxSetField
            name={field.name}
            legend={m.events()}
            options={WEBHOOK_EVENT_TYPES}
            value={field.state.value}
            errors={field.state.meta.errors}
            onChange={field.handleChange}
          />
        )}
      </form.Field>

      {created?.needsRefresh ? (
        <Button type="submit" formNoValidate disabled={refreshPending}>
          {m.retry_action()}
        </Button>
      ) : (
        <FormSubmitButton form={form} label={m.webhook_create_action()} />
      )}

      {created ? (
        // `ok`, not the neutral default: this is the one moment the signing
        // secret is visible, the same treatment the API token form's reveal
        // and the rotated-secret alert get.
        <Alert variant="ok" className="justify-self-start">
          <AlertTitle>{m.webhook_created_copy_notice()}</AlertTitle>
          <AlertDescription>
            <Identifier className="px-2 py-1">{created.value.signingSecret}</Identifier>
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
