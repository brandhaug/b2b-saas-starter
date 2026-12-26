import { authClientDouble as fake } from '@/test/fake-auth-client'
import { act, fireEvent, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { SignInPage } from './sign-in-page'
import { EmailCodeExchangePage } from './email-code-exchange'
import { ForgotPasswordPage } from '@/routes/forgot-password'
import { EmailVerificationBanner } from '@/components/email-verification-banner'
import { TwoFactorChallengePage } from '@/routes/two-factor'
import { ResetPasswordPage } from '@/routes/reset-password'
import { OAuthConsentPage } from '@/routes/oauth.consent'
import { m } from '@b2b-saas-starter/i18n/messages'
import { deferred } from '@/test/deferred'
import { Button } from '@/components/ui/button'
import { useAuthRequest, useAuthRequestScope, type AuthRequest } from './auth-request'

beforeEach(() => vi.clearAllMocks())

function pendingRequest<A>() {
  const started = deferred<undefined>()
  const result = deferred<A>()
  return {
    started: started.promise,
    resolve: result.resolve,
    call: () => {
      started.resolve(undefined)
      return result.promise
    }
  }
}

it('interrupts passive work that ignores abort and retains a completed winner', async () => {
  const pending = deferred<undefined>()
  let passiveRequest: AuthRequest | undefined
  const explicitTask = vi.fn(async (request: AuthRequest) => request.win())
  function Requests() {
    const scope = useAuthRequestScope()
    const passive = useAuthRequest('Failed', scope)
    const explicit = useAuthRequest('Failed', scope)
    return (
      <>
        <Button
          type="button"
          onClick={() =>
            void passive.run((request) => {
              passiveRequest = request
              return pending.promise
            }, true)
          }
        >
          Discover
        </Button>
        <Button type="button" onClick={() => void explicit.run(explicitTask)}>
          Choose
        </Button>
        <output>{passive.pending ? 'Discovering' : 'Idle'}</output>
      </>
    )
  }
  await renderWithRouter(<Requests />)
  fireEvent.click(screen.getByText('Discover'))
  await screen.findByText('Discovering')
  fireEvent.click(screen.getByText('Choose'))
  await screen.findByText('Idle')
  expect(explicitTask).toHaveBeenCalledOnce()
  expect(passiveRequest?.signal.aborted).toBe(true)
  expect(passiveRequest?.current()).toBe(false)
  fireEvent.click(screen.getByText('Choose'))
  expect(explicitTask).toHaveBeenCalledOnce()
  await act(async () => pending.resolve(undefined))
})

it('ignores verification after switching to a different email', async () => {
  const result = pendingRequest<{ error: null }>()
  const verify = vi.fn(result.call)
  const onVerified = vi.fn()
  await renderWithRouter(
    <EmailCodeExchangePage
      purpose="sign-in"
      email="first@example.com"
      verify={verify}
      onVerified={onVerified}
      title="Code"
      codeSentNotice="Sent"
      codeSubmitLabel="Verify"
      codeSubmittingLabel="Verifying"
    />
  )
  fireEvent.change(screen.getByLabelText('Digit 1 of 6'), {
    target: { value: '123456' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
  await result.started
  expect(verify).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: m.use_different_email() }))
  await screen.findByLabelText('Email')
  await act(async () => result.resolve({ error: null }))
  expect(onVerified).not.toHaveBeenCalled()
})

it('clears a thrown verification failure after a successful resend', async () => {
  await renderWithRouter(
    <EmailCodeExchangePage
      purpose="sign-in"
      email="first@example.com"
      send={async () => ({ error: null })}
      verify={async () => {
        throw new Error('offline')
      }}
      onVerified={vi.fn()}
      title="Code"
      codeSentNotice="Sent"
      codeSubmitLabel="Verify"
      codeSubmittingLabel="Verifying"
    />
  )
  fireEvent.change(screen.getByLabelText('Digit 1 of 6'), {
    target: { value: '123456' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
  await screen.findByText(m.public_auth_verification_failed())
  fireEvent.click(screen.getByRole('button', { name: m.resend_code() }))
  await screen.findByRole('button', { name: /Resend code in/ })
  expect(screen.queryByRole('alert')).toBeNull()
})

it('deduplicates resend and ignores its failure after changing email', async () => {
  const result = pendingRequest<{ error: { code: string } }>()
  const send = vi.fn(result.call)
  await renderWithRouter(
    <EmailCodeExchangePage
      purpose="sign-in"
      email="first@example.com"
      send={send}
      verify={async () => ({ error: null })}
      onVerified={vi.fn()}
      title="Code"
      codeSentNotice="Sent"
      codeSubmitLabel="Verify"
      codeSubmittingLabel="Verifying"
    />
  )
  const resend = screen.getByRole('button', { name: m.resend_code() })
  fireEvent.click(resend)
  fireEvent.click(resend)
  await result.started
  expect(send).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: m.use_different_email() }))
  await act(async () => result.resolve({ error: { code: 'rate_limited' } }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('excludes duplicate recovery codes and competing reset links', async () => {
  const result = pendingRequest<{ error: null }>()
  const requestResetCode = vi.fn(result.call)
  const requestReset = vi.fn(async () => ({ error: null }))
  await renderWithRouter(
    <ForgotPasswordPage
      requestReset={requestReset}
      requestResetCode={requestResetCode}
    />
  )
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'first@example.com' }
  })
  const code = screen.getByRole('button', { name: m.email_code_instead() })
  fireEvent.click(code)
  fireEvent.click(code)
  fireEvent.click(screen.getByRole('button', { name: m.form_send_reset_link() }))
  await result.started
  expect(requestResetCode).toHaveBeenCalledOnce()
  expect(requestReset).not.toHaveBeenCalled()
  await act(async () => result.resolve({ error: null }))
  await screen.findByText(m.enter_your_code())
})

it('deduplicates verification email sends and permits a failed send retry', async () => {
  const result = pendingRequest<{ error: { code: string } | null }>()
  const send = vi
    .fn<typeof result.call>()
    .mockImplementationOnce(result.call)
    .mockResolvedValue({ error: null })
  await renderWithRouter(
    <EmailVerificationBanner email="first@example.com" sendVerificationEmail={send} />
  )
  const button = screen.getByRole('button', { name: m.workspace_resend_verification() })
  fireEvent.click(button)
  fireEvent.click(button)
  await result.started
  expect(send).toHaveBeenCalledOnce()
  await act(async () => result.resolve({ error: { code: 'rate_limited' } }))
  await screen.findByRole('alert')
  fireEvent.click(button)
  await screen.findByText(m.workspace_verification_sent({ email: 'first@example.com' }))
  expect(send).toHaveBeenCalledTimes(2)
})

it('keeps manual passkey fallback available during conditional discovery', async () => {
  vi.stubGlobal('PublicKeyCredential', {
    isConditionalMediationAvailable: async () => true
  })
  const passive = pendingRequest<{ error: null; data: null }>()
  fake.signIn.passkey.mockImplementationOnce(passive.call)
  fake.signIn.passkey.mockResolvedValue({ error: { code: 'AUTH_CANCELLED' } })
  try {
    await renderWithRouter(<SignInPage resolveRouting={async () => null} />)
    await passive.started
    expect(fake.signIn.passkey).toHaveBeenCalledOnce()
    const button = screen.getByRole<HTMLButtonElement>('button', {
      name: m.public_auth_sign_in_with_passkey()
    })
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await screen.findByRole('alert')
    expect(fake.signIn.passkey).toHaveBeenCalledTimes(2)
    await act(async () => passive.resolve({ error: null, data: null }))
    expect(screen.getByRole('alert')).toBeDefined()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('blocks social sign-in during a password request and ignores completion after navigation', async () => {
  const result = pendingRequest<{ error: null }>()
  fake.signIn.email.mockImplementationOnce(result.call)
  const { router } = await renderWithRouter(
    <SignInPage socialProviders={['github']} resolveRouting={async () => null} />,
    { path: '/sign-in', destinations: ['/elsewhere', '/workspaces'] }
  )
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'first@example.com' }
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'password1234' }
  })
  fireEvent.click(screen.getByRole('button', { name: m.continue_action() }))
  await result.started
  expect(fake.signIn.email).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' }))
  expect(fake.signIn.social).not.toHaveBeenCalled()
  await act(async () => {
    router.history.push('/elsewhere')
    await router.load()
  })
  await act(async () => result.resolve({ error: null }))
  expect(router.state.location.pathname).toBe('/elsewhere')
})

it('shows social failures and allows another method afterwards', async () => {
  fake.signIn.social.mockResolvedValue({ error: { code: 'rate_limited' } })
  await renderWithRouter(
    <SignInPage socialProviders={['github']} resolveRouting={async () => null} />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' }))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Too many attempts')
  fake.signIn.email.mockResolvedValueOnce({
    error: { code: 'INVALID_EMAIL_OR_PASSWORD' }
  })
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'first@example.com' }
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'password1234' }
  })
  fireEvent.click(screen.getByRole('button', { name: m.continue_action() }))
  await screen.findByText(m.public_auth_sign_in_failed())
  expect(fake.signIn.email).toHaveBeenCalledOnce()
})

it('keeps a pending TOTP attempt authoritative until it fails', async () => {
  const result = pendingRequest<{ error: { code: string } }>()
  fake.twoFactor.verifyTotp.mockImplementationOnce(result.call)
  await renderWithRouter(<TwoFactorChallengePage />)
  fireEvent.change(screen.getByLabelText(m.form_verification_code()), {
    target: { value: '123456' }
  })
  fireEvent.click(screen.getByRole('button', { name: m.form_verify_sign_in() }))
  await result.started
  expect(fake.twoFactor.verifyTotp).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole('button', { name: m.use_backup_code() }))
  expect(screen.queryByLabelText(m.form_backup_code())).toBeNull()
  await act(async () => result.resolve({ error: { code: 'INVALID_CODE' } }))
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: m.use_backup_code() }))
  await screen.findByLabelText(m.form_backup_code())
})

it('does not navigate from a reset password response after leaving the screen', async () => {
  const result = pendingRequest<{ error: null }>()
  fake.resetPassword.mockImplementationOnce(result.call)
  const { router } = await renderWithRouter(<ResetPasswordPage token="token" />, {
    path: '/reset-password',
    destinations: ['/elsewhere', '/sign-in']
  })
  fireEvent.change(screen.getByLabelText(m.form_new_password()), {
    target: { value: 'password1234' }
  })
  fireEvent.change(screen.getByLabelText(m.form_confirm_password()), {
    target: { value: 'password1234' }
  })
  fireEvent.click(screen.getByRole('button', { name: m.form_reset_password() }))
  await result.started
  expect(fake.resetPassword).toHaveBeenCalledOnce()
  await act(async () => {
    router.history.push('/elsewhere')
    await router.load()
  })
  await act(async () => result.resolve({ error: null }))
  expect(router.state.location.pathname).toBe('/elsewhere')
})

it('deduplicates consent and suppresses its redirect after leaving', async () => {
  const result = pendingRequest<{ url: string }>()
  const deny = vi.fn(result.call)
  const assign = vi.fn()
  const { router } = await renderWithRouter(
    <OAuthConsentPage
      payload={{ client: null, workspaces: [], oauthQuery: 'client_id=x&sig=a' }}
      request={{ clientId: 'x', scopes: [] }}
      grant={vi.fn()}
      deny={deny}
      assign={assign}
    />,
    { destinations: ['/elsewhere'] }
  )
  const button = screen.getByRole('button', { name: m.oauth_decline() })
  fireEvent.click(button)
  fireEvent.click(button)
  await result.started
  expect(deny).toHaveBeenCalledOnce()
  await act(async () => {
    router.history.push('/elsewhere')
    await router.load()
  })
  await act(async () => result.resolve({ url: 'https://client.example/callback' }))
  expect(assign).not.toHaveBeenCalled()
})
