import { type SubmitEvent, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { m } from '@b2b-saas-starter/i18n/messages'
import { useServerAction } from '@/hooks/use-server-action'
import { useServerCall } from '@/hooks/use-server-call'

/** Reveal the one-time secret before refreshing. A failed refresh must never repeat creation. */
export function useSecretCreationForm<Values, Receipt>({
  workspaceSlug,
  defaultValues,
  create,
  failureMessage,
  onCreated
}: {
  readonly workspaceSlug: string
  readonly defaultValues: Values
  readonly create: (values: Values) => Promise<Receipt>
  readonly failureMessage: string
  readonly onCreated: ((receipt: Receipt) => void | Promise<void>) | undefined
}) {
  const callServerFn = useServerCall()
  const [created, setCreated] = useState<{
    readonly value: Receipt
    readonly needsRefresh: boolean
  } | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const refreshAction = useServerAction(async (value: Receipt) => onCreated?.(value), {
    failureMessage: m.shell_error(),
    invalidate: false,
    identityKey: workspaceSlug
  })
  const form = useForm({
    defaultValues,
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      const outcome = await callServerFn(() => create(value), failureMessage)
      if (!outcome.ok) {
        setSubmitError(outcome.message)
        return
      }
      setCreated({ value: outcome.value, needsRefresh: true })
      await refresh(outcome.value)
    }
  })

  async function refresh(value: Receipt) {
    const outcome = await refreshAction.runAsync(value)
    if (!outcome.ok) {
      setSubmitError(outcome.message)
      return
    }
    setCreated({ value, needsRefresh: false })
    setSubmitError(null)
    form.reset()
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    event.stopPropagation()
    if (form.state.isSubmitting || refreshAction.pending) {
      return
    }
    if (created?.needsRefresh) {
      void refresh(created.value)
    } else {
      void form.handleSubmit()
    }
  }

  return { form, created, submitError, submit, refreshPending: refreshAction.pending }
}
