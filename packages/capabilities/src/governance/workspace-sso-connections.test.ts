import { describe, expect, it } from '@effect/vitest'

import {
  emailDomain,
  matchesDomain,
  matchesEmailDomain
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

  it('matches a bare domain against a comma-separated list, case-insensitively', () => {
    expect(matchesDomain('ACME.com', 'acme.com')).toBe(true)
    expect(matchesDomain('other.com', 'acme.com, other.com')).toBe(true)
    expect(matchesDomain('sub.acme.com', 'acme.com')).toBe(false)
    expect(matchesDomain('acme.com.mallory.test', 'acme.com')).toBe(false)
    expect(matchesDomain('', 'acme.com')).toBe(false)
  })

  it('matches an email’s domain against the same list', () => {
    expect(matchesEmailDomain('a@acme.com', 'ACME.com')).toBe(true)
    expect(matchesEmailDomain('a@sub.acme.com', 'acme.com, other.com')).toBe(false)
    expect(matchesEmailDomain('a@other.com', 'acme.com, other.com')).toBe(true)
    expect(matchesEmailDomain('a@acme.com.mallory.test', 'acme.com')).toBe(false)
  })
})
