// oxlint-disable-next-line import/no-unassigned-import -- Installs the browser client before the component imports it.
import '@/test/fake-auth-client'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { authClient } from '@/lib/auth-client'
import { type RequestPasswordReset } from '@/components/auth/auth-client-ports'
import { ForgotPasswordPage } from './forgot-password'
import * as m from '@b2b-saas-starter/i18n/messages'

// The link request stays a prop: `requestPasswordResetWithAuthClient`
// composes the redirect, so the test drives the kept behaviour seam
// directly. The code path's two endpoints call the client module directly
// and are doubles on the mocked module.

const requestReset = vi.fn<RequestPasswordReset>()
const requestCode = vi.mocked(authClient.emailOtp.requestPasswordReset)
const resetWithCode = vi.mocked(authClient.emailOtp.resetPassword)

async function renderPage() {
  const rendered = await renderWithRouter(
    <ForgotPasswordPage requestReset={requestReset} />,
    { path: '/forgot-password', destinations: ['/sign-in'] }
  )
  await screen.findByLabelText('Email')
  return rendered
}

describe('ForgotPasswordPage', () => {
  beforeEach(() => {
    requestReset.mockReset()
    requestReset.mockResolvedValue({ error: null })
    requestCode.mockReset()
    requestCode.mockResolvedValue({ error: null })
    resetWithCode.mockReset()
    resetWithCode.mockResolvedValue({ error: null })
  })

  it('shows validation errors and disables submit for invalid input', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'not-an-email' }
    })
    await screen.findByText(m.public_auth_valid_email())
    const submit = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Send reset link'
    })
    expect(submit.disabled).toBe(true)
    expect(requestReset).not.toHaveBeenCalled()
  })

  it('submits the email and replaces the form with the sent state', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    await waitFor(() => expect(requestReset).toHaveBeenCalledTimes(1))
    expect(requestReset).toHaveBeenCalledWith({ email: 'demo@starter.local' })
    await screen.findByText(m.reset_link_sent_notice())
    expect(screen.queryByLabelText('Email')).toBeNull()
  })

  it('never echoes the address or an account-existence signal in the sent state', async () => {
    // The endpoint answers identically for unknown emails (enumeration
    // defense) — the page must not know more than the endpoint does, so the
    // sent state stays constant and does not even name the address it sent to.
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'nobody@nowhere.test' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    await screen.findByText(m.reset_link_sent_notice())
    expect(screen.getByRole('main').textContent).not.toContain('nobody@nowhere.test')
  })

  it('surfaces request errors as table copy and keeps the form', async () => {
    requestReset.mockResolvedValueOnce({
      error: { code: 'rate_limited' }
    })
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Too many attempts. Wait a moment and try again.')
    expect(alert.textContent).not.toContain('rate_limited')
    expect(screen.getByLabelText('Email')).toBeDefined()
  })

  it('links back to sign-in', async () => {
    await renderPage()
    const link = within(screen.getByRole('main')).getByRole('link', { name: 'Sign in' })
    expect(link.getAttribute('href')).toBe('/sign-in')
  })

  it('sends a reset code from the typed email and moves to the code step', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await waitFor(() =>
      expect(requestCode).toHaveBeenCalledWith({ email: 'demo@starter.local' })
    )
    await screen.findByText('Enter your code')
    // The non-disclosure rule holds on the code path too: the confirmation
    // never echoes the address.
    screen.getByText(m.reset_code_sent_notice())
    expect(screen.getByRole('main').textContent).not.toContain('demo@starter.local')
  })

  it('does not send a code for an invalid email and shows the field error', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'not-an-email' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await screen.findByText(m.public_auth_valid_email())
    expect(requestCode).not.toHaveBeenCalled()
  })

  it('resets the password with the code and lands on sign-in', async () => {
    const { router } = await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await screen.findByText('Enter your code')
    fireEvent.change(screen.getByLabelText('Digit 1 of 6'), {
      target: { value: '246813' }
    })
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'fresh-otp-password-1' }
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'fresh-otp-password-1' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))
    await waitFor(() =>
      expect(resetWithCode).toHaveBeenCalledWith({
        email: 'demo@starter.local',
        otp: '246813',
        password: 'fresh-otp-password-1'
      })
    )
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
  })

  it('surfaces code-reset errors as table copy and keeps the code form', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await screen.findByText('Enter your code')
    // The reset rides the email-OTP plugin, whose wrong-code answer is
    // `INVALID_OTP` (not the two-factor plugin's `INVALID_CODE`) — the code
    // the port really sees on the wire.
    resetWithCode.mockResolvedValueOnce({
      error: { code: 'INVALID_OTP' }
    })
    fireEvent.change(screen.getByLabelText('Digit 1 of 6'), {
      target: { value: '000000' }
    })
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'fresh-otp-password-1' }
    })
    fireEvent.change(screen.getByLabelText('Confirm password'), {
      target: { value: 'fresh-otp-password-1' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Reset password' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('That code is incorrect. Check it and try again.')
    expect(screen.getByLabelText('Digit 1 of 6')).toBeDefined()
  })

  it('returns to the link form from the code step', async () => {
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await screen.findByText('Enter your code')
    fireEvent.click(screen.getByText(m.use_link_instead()))
    expect(await screen.findByLabelText('Email')).toBeDefined()
    expect(screen.getByRole('button', { name: 'Send reset link' })).toBeDefined()
  })

  it('shows the latest error when switching from code to link delivery', async () => {
    requestCode.mockRejectedValueOnce(new Error('code rejected'))
    requestReset.mockRejectedValueOnce(new Error('link rejected'))
    await renderPage()
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'demo@starter.local' }
    })
    fireEvent.click(screen.getByRole('button', { name: m.email_code_instead() }))
    await screen.findByText(m.public_auth_send_code_failed())
    fireEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    await screen.findByText(m.public_auth_request_failed())
    expect(screen.queryByText(m.public_auth_send_code_failed())).toBeNull()
  })

  describe('with Turnstile configured', () => {
    // The widget's script cannot load under jsdom, so no token ever arrives:
    // both gated sends must refuse before reaching their endpoint.
    it.each(['Send reset link', m.email_code_instead()])(
      'refuses %s until the challenge is answered',
      async (name) => {
        await renderWithRouter(
          <ForgotPasswordPage
            requestReset={requestReset}
            turnstileSiteKey="site-key"
          />,
          { path: '/forgot-password', destinations: ['/sign-in'] }
        )
        fireEvent.change(await screen.findByLabelText('Email'), {
          target: { value: 'demo@starter.local' }
        })
        fireEvent.click(screen.getByRole('button', { name }))
        const alert = await screen.findByRole('alert')
        expect(alert.textContent).toContain('bot check')
        expect(requestReset).not.toHaveBeenCalled()
        expect(requestCode).not.toHaveBeenCalled()
        expect(screen.getByLabelText('Email')).toBeDefined()
      }
    )
  })
})
