import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { deferred } from '@/test/deferred'
import { renderWithRouter } from '@/test/router-harness'
import * as m from '@b2b-saas-starter/i18n/messages'
import { SignUpPage, type SignUpWithEmail } from './sign-up'

// The page's own `signUp` port, handed in as a prop. The router is real, so
// the redirect assertions read the resulting location instead of asking
// whether a `history.push` double was called.
const signUp = vi.fn<SignUpWithEmail>()

async function renderPage(redirect?: string) {
  const rendered = await renderWithRouter(
    <SignUpPage {...(redirect === undefined ? {} : { redirect })} signUp={signUp} />,
    { path: '/sign-up', destinations: ['/workspaces', '/sign-in'] }
  )
  await screen.findByLabelText('Name')
  return rendered
}

function fillValidValues() {
  fireEvent.change(screen.getByLabelText('Name'), {
    target: { value: 'Ada Lovelace' }
  })
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'ada@example.com' }
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'correct-horse-battery' }
  })
}

describe('SignUpPage', () => {
  beforeEach(() => {
    signUp.mockReset()
    signUp.mockResolvedValue({ error: null })
  })

  it('shows validation errors and disables submit for invalid input', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: '   ' }
    })
    await screen.findByText(m.name_required())
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'not-an-email' }
    })
    await screen.findByText(m.public_auth_valid_email())
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'short' }
    })
    await screen.findByText(m.public_auth_password_min())
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Create account'
    })
    expect(submit.disabled).toBe(true)
    expect(signUp).not.toHaveBeenCalled()
  })

  it('submits the account and redirects to /workspaces by default', async () => {
    const { router } = await renderPage()
    fillValidValues()
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    await screen.findByText('/workspaces')
    expect(signUp).toHaveBeenCalledTimes(1)
    expect(signUp).toHaveBeenCalledWith({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      password: 'correct-horse-battery'
    })
    expect(router.state.location.pathname).toBe('/workspaces')
  })

  it('honours a same-origin redirect search param', async () => {
    const { router } = await renderPage('/workspaces/starter-lab')
    fillValidValues()
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/workspaces/starter-lab')
    )
  })

  it('surfaces sign-up errors as table copy and does not navigate', async () => {
    signUp.mockResolvedValueOnce({
      error: { code: 'USER_ALREADY_EXISTS' }
    })
    const { router } = await renderPage()
    fillValidValues()
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(m.public_auth_account_exists())
    expect(router.state.location.pathname).toBe('/sign-up')
  })

  it('links back to sign-in', async () => {
    await renderPage()
    const link = within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' })
    expect(link.getAttribute('href')).toBe('/sign-in')
  })

  describe('with Turnstile configured', () => {
    afterEach(() => vi.unstubAllGlobals())
    async function renderWithTurnstile() {
      const rendered = await renderWithRouter(
        <SignUpPage turnstileSiteKey="site-key" signUp={signUp} />,
        { path: '/sign-up', destinations: ['/workspaces'] }
      )
      await screen.findByLabelText('Name')
      return rendered
    }

    it('forwards the completed bot check to sign-up', async () => {
      const widget = deferred<(token: string) => void>()
      const render = vi.fn(
        (_node: HTMLElement, options: { callback: (token: string) => void }) => {
          widget.resolve(options.callback)
          return 'signup-widget'
        }
      )
      vi.stubGlobal('turnstile', { render, remove: vi.fn(), reset: vi.fn() })
      await renderWithTurnstile()
      const complete = await widget.promise
      expect(render).toHaveBeenCalled()
      act(() => complete('signup-token'))
      fillValidValues()
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
      await screen.findByText('/workspaces')
      expect(signUp).toHaveBeenCalledWith(
        expect.objectContaining({ turnstileToken: 'signup-token' })
      )
    })

    it('blocks submit until the widget reports a token', async () => {
      await renderWithTurnstile()
      fillValidValues()
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('bot check')
      expect(signUp).not.toHaveBeenCalled()
    })
  })
})
