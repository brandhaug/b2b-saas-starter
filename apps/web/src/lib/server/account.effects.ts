import { Effect } from 'effect'
import { getLocale } from '@b2b-saas-starter/i18n/runtime'
import { AccountLifecycle } from '@b2b-saas-starter/capabilities/governance/account-lifecycle'

import { runCapabilities } from '../capabilities'
import { requireRequestSession } from './auth'
import { notificationPreferencesPayload } from './notification-preferences.effects'
import { PersonalDataExports } from '@b2b-saas-starter/capabilities/governance/personal-data-export'
import { type AccountPageData, type DownloadPersonalDataInput } from './account'
import { requireRecentAuthentication } from './strong-authentication.effects'

export async function loadAccountPageHandler(): Promise<AccountPageData> {
  const session = await requireRequestSession()
  return runCapabilities(
    Effect.all(
      {
        deletionPlan: Effect.flatMap(AccountLifecycle, (lifecycle) =>
          lifecycle.planDeletion(session.user.id)
        ),
        preferences: Effect.map(
          notificationPreferencesPayload({
            userId: session.user.id,
            locale: getLocale()
          }),
          (payload) => payload.preferences
        )
      },
      { concurrency: 'unbounded' }
    )
  )
}

export async function exportPersonalDataHandler(): Promise<{
  readonly id: string
  readonly expiresAt: string
}> {
  const session = await requireRequestSession()
  await requireRecentAuthentication(session)
  return runCapabilities(
    Effect.flatMap(PersonalDataExports, (exports) =>
      exports.request(session.user.id, session.session.id)
    )
  )
}

export async function downloadPersonalDataHandler(
  input: DownloadPersonalDataInput
): Promise<{ readonly fileName: string; readonly json: string }> {
  const session = await requireRequestSession()
  await requireRecentAuthentication(session)
  return runCapabilities(
    Effect.flatMap(PersonalDataExports, (exports) =>
      exports.download(session.user.id, session.session.id, input.exportId)
    )
  )
}
