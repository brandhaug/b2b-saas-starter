import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { describe, expect, it } from '@effect/vitest'

import {
  emailDomain,
  pickSignInTarget,
  type SsoSignInTarget
} from './workspace-sso-connections.ts'

/**
 * The pure domain-routing rule. The plugin's own behaviour (protocol
 * validation, provisioning at sign-in) belongs to `packages/auth`; the adapter
 * (scoping, read-back, audit) runs against D1 in
 * `workspace-sso-connections.live.test.ts`.
 */
describe('domain routing rule (pure)', () => {
  it('extracts the domain after the last @, lower-cased', () => {
    expect(emailDomain('User@Acme.COM')).toBe('acme.com')
    expect(emailDomain('first.last@sub.acme.com')).toBe('sub.acme.com')
    expect(emailDomain('no-at-sign')).toBeNull()
    expect(emailDomain('trailing@')).toBeNull()
  })

  const exact = {
    providerId: 'z',
    workspaceId: WorkspaceId.make('wrk_test'),
    domain: 'ACME.com',
    protocol: 'oidc',
    enabled: false,
    requireSso: false
  } satisfies SsoSignInTarget
  const list = { ...exact, providerId: 'a', domain: 'acme.com, other.com' }
  const rows = [{ ...list, providerId: 'b' }, list, exact]

  it('matches a bare domain against a comma-separated list, case-insensitively', () => {
    expect(pickSignInTarget(rows, { domain: 'acme.com' })).toEqual(exact)
    expect(pickSignInTarget(rows, { domain: 'other.com' })).toEqual(list)
    expect(pickSignInTarget(rows, { domain: 'sub.acme.com' })).toBeUndefined()
    expect(pickSignInTarget(rows, { domain: 'acme.com.mallory.test' })).toBeUndefined()
    expect(pickSignInTarget(rows, { domain: '' })).toBeUndefined()
  })

  it('prefers an exact domain and breaks list ties by provider id', () => {
    expect(pickSignInTarget(rows, { domain: ' ACME.COM ' })).toEqual(exact)
    expect(pickSignInTarget(rows, { email: 'a@acme.com' })).toEqual(exact)
    expect(pickSignInTarget(rows, { email: 'a@other.com' })).toEqual(list)
    expect(pickSignInTarget(rows, { email: 'a@sub.acme.com' })).toBeUndefined()
    expect(pickSignInTarget(rows, { email: 'a@acme.com.mallory.test' })).toBeUndefined()
    expect(pickSignInTarget(rows, { providerId: 'a', domain: 'acme.com' })).toEqual(
      list
    )
  })
})
