import { describe, expect, it, vi } from 'vite-plus/test'

type SessionForVerification = {
  readonly user: {
    readonly emailVerified: boolean
    readonly id: string
    readonly email: string
  }
}
type SessionState = { value: SessionForVerification | null }

const sessionState = vi.hoisted((): SessionState => ({ value: null }))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', () => ({
  readOptionalSession: () => Promise.resolve(sessionState.value)
}))

import { readEmailVerificationStatusHandler } from './email-verification.effects'

describe('readEmailVerificationStatusHandler', () => {
  it('returns false without a session or with an unverified session', async () => {
    sessionState.value = null
    expect(await readEmailVerificationStatusHandler()).toBe(false)

    sessionState.value = {
      user: {
        emailVerified: false,
        id: 'usr_private',
        email: 'private@example.test'
      }
    }
    expect(await readEmailVerificationStatusHandler()).toBe(false)
  })

  it('returns only true for a verified session', async () => {
    sessionState.value = {
      user: { emailVerified: true, id: 'usr_private', email: 'private@example.test' }
    }
    expect(await readEmailVerificationStatusHandler()).toBe(true)
  })
})
