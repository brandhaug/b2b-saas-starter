import { type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'

import { type SubscribableForm } from '@/components/form-submit-button'

/**
 * The submit button every auth form renders: disabled until the form can
 * submit, with a decorative Spinner while it is in flight. The label never
 * swaps — a stable accessible name is what a screen-reader user pressed — and
 * a separate live status region announces the progress.
 */
export function AuthSubmitButton({
  form,
  icon,
  label,
  disabled = false,
  submittingLabel
}: {
  readonly form: SubscribableForm
  readonly icon?: ReactNode
  readonly label: string
  readonly disabled?: boolean
  /** Announced to assistive tech while submitting; never swaps the visible label. */
  readonly submittingLabel: string
}) {
  return (
    <form.Subscribe
      selector={(state): readonly [boolean, boolean] => [
        state.canSubmit,
        state.isSubmitting
      ]}
    >
      {([canSubmit, isSubmitting]) => (
        <>
          <Button
            type="submit"
            disabled={disabled || !canSubmit || isSubmitting}
            aria-busy={isSubmitting}
          >
            <span className="inline-flex size-4 shrink-0" aria-hidden="true">
              {isSubmitting ? <Spinner /> : icon}
            </span>
            {label}
          </Button>
          <output aria-live="polite" aria-atomic="true" className="sr-only">
            {isSubmitting ? submittingLabel : null}
          </output>
        </>
      )}
    </form.Subscribe>
  )
}
