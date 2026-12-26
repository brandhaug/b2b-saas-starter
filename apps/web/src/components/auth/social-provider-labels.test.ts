import { getLocale, overwriteGetLocale } from '@b2b-saas-starter/i18n/runtime'
import { expect, it } from 'vite-plus/test'
import { loginMethodLabel } from './social-provider-labels'

it('uses the current locale for remembered email and linked credential methods', () => {
  const original = getLocale
  try {
    overwriteGetLocale(() => 'en')
    expect(loginMethodLabel('email')).toBe('email and password')
    overwriteGetLocale(() => 'nb')
    expect(loginMethodLabel('email')).toBe('e-post og passord')
    expect(loginMethodLabel('credential')).toBe('e-post og passord')
    expect(loginMethodLabel('github')).toBe('GitHub')
  } finally {
    overwriteGetLocale(original)
  }
})
