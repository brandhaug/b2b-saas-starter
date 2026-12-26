import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { AuthSubmitButton } from './auth-submit-button'

function formWithState(
  canSubmit: boolean,
  isSubmitting: boolean
): Parameters<typeof AuthSubmitButton>[0]['form'] {
  return {
    Subscribe: ({ selector, children }) =>
      children(selector({ canSubmit, isSubmitting }))
  }
}

describe('AuthSubmitButton', () => {
  it.each([true, false])(
    'enables idle submission only when canSubmit is true (%s)',
    async (canSubmit) => {
      await renderWithRouter(
        <AuthSubmitButton
          form={formWithState(canSubmit, false)}
          label="Continue"
          submittingLabel="Signing in…"
        />
      )
      const button = screen.getByRole('button', { name: 'Continue' })
      expect(button.hasAttribute('disabled')).toBe(!canSubmit)
      expect(button.getAttribute('aria-busy')).toBe('false')
      expect(screen.getByRole('status').textContent).toBe('')
    }
  )

  it('exposes the pending label through a live region outside the decorative spinner', async () => {
    await renderWithRouter(
      <AuthSubmitButton
        form={formWithState(true, true)}
        label="Continue"
        submittingLabel="Signing in…"
      />
    )

    const button = screen.getByRole('button', { name: 'Continue' })
    expect(button.getAttribute('aria-busy')).toBe('true')
    expect(button.hasAttribute('disabled')).toBe(true)
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Signing in…')
  })
})
