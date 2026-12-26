import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createRouter,
  createRootRoute,
  RouterContextProvider
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { EmailCodeExchangeCard } from './email-code-exchange'
import { AuthCardForm } from './auth-card-form'
import { Input } from '@/components/ui/input'

describe('AuthCardForm', () => {
  it('uses a safe POST fallback and delegates hydrated submits', async () => {
    const handleSubmit = vi.fn()
    await renderWithRouter(
      <AuthCardForm title="Sign in" form={{ handleSubmit }}>
        <Input aria-label="Email" name="email" />
        <Input aria-label="Password" name="password" type="password" />
      </AuthCardForm>,
      { destinations: ['/help'] }
    )

    const form = screen.getByLabelText('Email').closest('form')
    if (!(form instanceof HTMLFormElement)) {
      throw new TypeError('Email field should be inside the auth form')
    }
    expect(form.getAttribute('method')).toBe('post')
    expect(form.getAttribute('data-hydrated')).toBe('true')
    const fieldset = form.querySelector('fieldset')
    if (!(fieldset instanceof HTMLFieldSetElement)) {
      throw new TypeError('Auth controls should be guarded by a fieldset')
    }
    expect(fieldset.disabled).toBe(false)

    fireEvent.submit(form)
    expect(handleSubmit).toHaveBeenCalledOnce()
  })

  it('protects the embedded verification address before hydration', async () => {
    const card = (
      <EmailCodeExchangeCard
        purpose="email-verification"
        verify={vi.fn()}
        onVerified={vi.fn()}
        title="Code"
        codeSentNotice="Sent"
        codeSubmitLabel="Verify"
        codeSubmittingLabel="Verifying"
      />
    )
    const router = createRouter({ routeTree: createRootRoute() })
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <RouterContextProvider router={router}>{card}</RouterContextProvider>
      </QueryClientProvider>
    )
    const document = new DOMParser().parseFromString(html, 'text/html')
    expect(
      document.querySelector(
        'form[method="post"] fieldset[disabled] input[name="email"]'
      )
    ).not.toBeNull()
    await renderWithRouter(card)
    const email = screen.getByLabelText('Email')
    expect(email.closest('fieldset')).toHaveProperty('disabled', false)
    expect(email.closest('form')?.getAttribute('method')).toBe('post')
  })

  it('keeps the dedicated entry shell to one main landmark', async () => {
    await renderWithRouter(
      <AuthCardForm title="Sign in" appearance="entry" form={null}>
        <p>Account access</p>
      </AuthCardForm>,
      { destinations: ['/help'] }
    )

    expect(screen.getAllByRole('main')).toHaveLength(1)
    expect(document.querySelectorAll('#main-content')).toHaveLength(1)
  })
})
