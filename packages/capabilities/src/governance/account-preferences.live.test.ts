import { UserId } from '@b2b-saas-starter/db/ids'
import { Effect, Deferred } from 'effect'
import { expect, layer } from '@effect/vitest'

import { AuditEventLog } from './audit-event-log.ts'
import {
  LiveAccountPreferences,
  AccountPreferencesService
} from './account-preferences.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live account preferences',
  (it) => {
    it.effect('persists locale and initializes a missing timezone once', () =>
      inWorkspace(
        'live-lab',
        Effect.gen(function* () {
          const preferences = yield* AccountPreferencesService
          expect(yield* preferences.get(UserId.make('usr_owner'))).toEqual({
            locale: null,
            timeZone: null
          })
          expect(
            yield* preferences.set({
              userId: UserId.make('usr_owner'),
              locale: 'nb',
              timeZone: 'Europe/Oslo',
              initializeTimeZone: true
            })
          ).toEqual({ locale: 'nb', timeZone: 'Europe/Oslo' })
          expect(yield* preferences.getByEmail('OWNER@LIVE.TEST')).toEqual({
            locale: 'nb',
            timeZone: 'Europe/Oslo'
          })
          expect(
            yield* preferences.set({
              userId: UserId.make('usr_owner'),
              locale: 'en',
              timeZone: 'America/New_York',
              initializeTimeZone: true
            })
          ).toEqual({ locale: 'en', timeZone: 'Europe/Oslo' })
          expect(
            yield* preferences.set({
              userId: UserId.make('usr_owner'),
              timeZone: 'America/New_York',
              initializeTimeZone: true
            })
          ).toEqual({ locale: 'en', timeZone: 'Europe/Oslo' })
          const audit = yield* AuditEventLog
          const changes = (yield* audit.listGlobal).filter(
            (event) => event.eventType === 'auth.user_updated'
          )
          expect(changes).toHaveLength(2)
        }),
        { userId: UserId.make('usr_owner') }
      )
    )

    it.effect(
      'commits only the first browser initialization after both read null',
      () =>
        inWorkspace(
          'live-lab',
          Effect.gen(function* () {
            const audit = yield* AuditEventLog
            const ready = yield* Deferred.make<undefined>()
            let arrived = 0
            const gated = AuditEventLog.of({
              ...audit,
              prepareRecord: (...args) =>
                Effect.gen(function* () {
                  if (++arrived === 2) {
                    yield* Deferred.succeed(ready, undefined)
                  }
                  yield* Deferred.await(ready)
                  return yield* audit.prepareRecord(...args)
                })
            })
            const preferences = yield* AccountPreferencesService.pipe(
              Effect.provide(LiveAccountPreferences),
              Effect.provideService(AuditEventLog, gated)
            )
            const userId = UserId.make('usr_alice')
            const results = yield* Effect.forEach(
              ['Europe/Oslo', 'America/New_York'],
              (timeZone) =>
                preferences.set({ userId, timeZone, initializeTimeZone: true }),
              { concurrency: 2 }
            )
            expect(results[0]).toEqual(results[1])
            expect(
              (yield* audit.listGlobal).filter(
                (event) =>
                  event.targetId === userId && event.eventType === 'auth.user_updated'
              )
            ).toHaveLength(1)
          })
        )
    )

    it.effect('refuses an unknown timezone without touching the account', () =>
      inWorkspace(
        'live-lab',
        Effect.gen(function* () {
          const preferences = yield* AccountPreferencesService
          const userId = UserId.make('usr_outsider')
          const refused = yield* preferences
            .set({ userId, timeZone: 'Not/A-Timezone' })
            .pipe(Effect.flip)
          expect(refused._tag).toBe('AccountPreferencesRejected')
          expect(yield* preferences.get(userId)).toEqual({
            locale: null,
            timeZone: null
          })
          expect(yield* preferences.getByEmail('nobody@live.test')).toBeNull()
        })
      )
    )
  }
)
