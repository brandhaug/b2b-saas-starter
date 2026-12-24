import { notificationKinds } from '@b2b-saas-starter/db/enums'
import { describe, expect, it } from '@effect/vitest'

import {
  defaultChannelFor,
  isSecurityNotificationKind,
  resolveChannel
} from './notification-kinds.ts'
import { resolvePreferences } from './notification-preferences.ts'

describe('notification preference resolution', () => {
  it('defaults the security kinds to instant and everything else to digest', () => {
    for (const kind of notificationKinds) {
      if (isSecurityNotificationKind(kind)) {
        expect(defaultChannelFor(kind)).toBe('instant')
      } else {
        expect(defaultChannelFor(kind)).toBe('digest')
      }
    }
    expect(defaultChannelFor('api_token.created')).toBe('instant')
    expect(defaultChannelFor('two_factor.changed')).toBe('instant')
    expect(defaultChannelFor('webhook.delivery_failed')).toBe('digest')
    expect(defaultChannelFor('announcement')).toBe('digest')
  })

  it('lets a stored choice override the default, including choosing the default itself', () => {
    expect(resolveChannel('api_token.created', undefined)).toBe('instant')
    expect(resolveChannel('api_token.created', 'off')).toBe('off')
    expect(resolveChannel('announcement', 'instant')).toBe('instant')
    expect(resolveChannel('announcement', 'digest')).toBe('digest')
  })

  it('resolves one entry per kind and marks explicit rows as non-default', () => {
    const resolved = resolvePreferences(new Map([['announcement', 'off']]))
    expect(resolved).toHaveLength(notificationKinds.length)
    expect(resolved.find((entry) => entry.kind === 'announcement')).toEqual({
      kind: 'announcement',
      channel: 'off',
      isDefault: false
    })
    expect(resolved.find((entry) => entry.kind === 'api_token.revoked')).toEqual({
      kind: 'api_token.revoked',
      channel: 'instant',
      isDefault: true
    })
  })
})
