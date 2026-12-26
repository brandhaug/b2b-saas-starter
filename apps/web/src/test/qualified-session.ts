import { vi } from 'vite-plus/test'
import type * as AuthenticationModule from '@b2b-saas-starter/capabilities/governance/strong-authentication'

// These handler suites substitute authentication and exercise application/RBAC
// behavior. Opt in explicitly; authentication suites use real session evidence.
// oxlint-disable-next-line starter/no-vite-module-mocking -- Qualify the fixture session before testing authorization decisions.
vi.mock(
  '@b2b-saas-starter/capabilities/governance/strong-authentication',
  async (importOriginal) => {
    const actual = await importOriginal<typeof AuthenticationModule>()
    const { Effect, Layer } = await import('effect')
    const qualified = Layer.succeed(actual.StrongAuthentication)({
      status: () =>
        Effect.succeed({
          qualified: true,
          recent: true,
          recovering: false,
          hasFactors: true,
          passwordVerified: true
        }),
      require: () => Effect.void,
      requireRecent: () => Effect.void
    })
    return { ...actual, LiveStrongAuthentication: qualified }
  }
)
