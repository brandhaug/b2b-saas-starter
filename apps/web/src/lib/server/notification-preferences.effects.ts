import { type UserId } from '@b2b-saas-starter/db/ids'
import {
  isSecurityNotificationKind,
  notificationKindDescription,
  notificationKindLabel
} from '@b2b-saas-starter/capabilities/notifications/notification-kinds'
import { type Locale } from '@b2b-saas-starter/i18n/locale'
import { getLocale } from '@b2b-saas-starter/i18n/runtime'
import {
  NotificationPreferences,
  type NotificationPreference
} from '@b2b-saas-starter/capabilities/notifications/notification-preferences'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { Effect } from 'effect'

import { runCapabilities } from '../capabilities'
import { requireRequestSession } from './auth'
import {
  type NotificationPreferenceRow,
  type NotificationPreferencesPayload,
  type SetNotificationPreferenceInput
} from './notification-preferences'

function toPreferenceRow(
  preference: NotificationPreference,
  locale: Locale
): NotificationPreferenceRow {
  return {
    ...preference,
    label: notificationKindLabel(preference.kind, locale),
    description: notificationKindDescription(preference.kind, locale),
    security: isSecurityNotificationKind(preference.kind)
  }
}

/**
 * The `/account` preferences segment, as an effect so the route's composed
 * loader (`account.effects.ts`) can run it beside its other identity-keyed
 * read.
 */
export function notificationPreferencesPayload(input: {
  readonly userId: UserId
  readonly locale: Locale
}): Effect.Effect<
  NotificationPreferencesPayload,
  CapabilityUnavailable,
  NotificationPreferences
> {
  return Effect.map(
    Effect.flatMap(NotificationPreferences, (preferences) =>
      preferences.list(input.userId)
    ),
    (resolved) => ({
      preferences: resolved.map((preference) =>
        toPreferenceRow(preference, input.locale)
      )
    })
  )
}

export async function loadNotificationPreferencesHandler(): Promise<NotificationPreferencesPayload> {
  const session = await requireRequestSession()
  return runCapabilities(
    notificationPreferencesPayload({
      userId: session.user.id,
      locale: getLocale()
    })
  )
}

/**
 * Stores one choice for the signed-in user. The session gate is the whole
 * authorization: a preference is the user's own, keyed by their id, so no
 * workspace permission applies and no other user's row is reachable.
 */
export async function setNotificationPreferenceHandler(
  input: SetNotificationPreferenceInput
): Promise<NotificationPreferenceRow> {
  const session = await requireRequestSession()
  return runCapabilities(
    Effect.gen(function* () {
      const preferences = yield* NotificationPreferences
      const set = yield* preferences.set({
        userId: session.user.id,
        kind: input.kind,
        channel: input.channel
      })
      return toPreferenceRow(set, getLocale())
    })
  )
}
