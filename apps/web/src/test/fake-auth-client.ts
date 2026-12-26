import { vi } from 'vite-plus/test'

// Import this fixture before the component. Vitest isolates the client per test file.
// oxlint-disable-next-line starter/no-vite-module-mocking -- Better Auth's generated browser client is a singleton imported by the components.
vi.mock('@/lib/auth-client', () => ({ authClient: authClientDouble }))

function fakeAuthClient() {
  return {
    $store: { atoms: { session: { subscribe: () => {} } } },
    useSession: vi.fn(() => ({ data: null, isPending: false, error: null })),
    getLastUsedLoginMethod: vi.fn((): string | null => null),
    listAccounts: vi.fn(),
    unlinkAccount: vi.fn(),
    listSessions: vi.fn(),
    revokeSession: vi.fn(),
    revokeOtherSessions: vi.fn(),
    requestPasswordReset: vi.fn(),
    resetPassword: vi.fn(),
    sendVerificationEmail: vi.fn(),
    signOut: vi.fn(),
    signIn: {
      email: vi.fn(),
      social: vi.fn(),
      sso: vi.fn(),
      passkey: vi.fn(),
      magicLink: vi.fn(),
      emailOtp: vi.fn()
    },
    signUp: { email: vi.fn() },
    emailOtp: {
      sendVerificationOtp: vi.fn(),
      verifyEmail: vi.fn(),
      requestPasswordReset: vi.fn(),
      resetPassword: vi.fn()
    },
    twoFactor: {
      verifyTotp: vi.fn(),
      verifyBackupCode: vi.fn(),
      enable: vi.fn(),
      disable: vi.fn(),
      generateBackupCodes: vi.fn()
    },
    passkey: {
      listUserPasskeys: vi.fn(),
      addPasskey: vi.fn(),
      updatePasskey: vi.fn(),
      deletePasskey: vi.fn()
    }
  }
}

/** The double's own shape, for binding the endpoint mocks in a test. */
export type FakeAuthClient = ReturnType<typeof fakeAuthClient>

export const authClientDouble: FakeAuthClient = fakeAuthClient()
