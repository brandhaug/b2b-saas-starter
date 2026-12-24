import { UserId } from '@b2b-saas-starter/db/ids'
import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'

import { ImpersonationForbidden } from '../errors.ts'
import {
  IMPERSONATION_FORBIDDEN_ACTIONS,
  refuseWhileImpersonating
} from './platform-user-admin.ts'

/**
 * The forbidden-actions guard (ADR 0054) is pure and runs at the app's request
 * boundary, so it is tested here without a database. The contract cases in
 * `platform-user-admin.contract.ts` cover impersonation start/stop on D1.
 */
describe('refuseWhileImpersonating', () => {
  it.effect('lets an ordinary session through for every action', () =>
    Effect.gen(function* () {
      for (const action of IMPERSONATION_FORBIDDEN_ACTIONS) {
        yield* refuseWhileImpersonating({ impersonatedBy: null }, action)
        yield* refuseWhileImpersonating({ impersonatedBy: undefined }, action)
        yield* refuseWhileImpersonating({}, action)
      }
    })
  )

  it.effect('refuses every forbidden action for an impersonation session', () =>
    Effect.gen(function* () {
      for (const action of IMPERSONATION_FORBIDDEN_ACTIONS) {
        const error = yield* Effect.flip(
          refuseWhileImpersonating({ impersonatedBy: UserId.make('usr_admin') }, action)
        )
        expect(error).toBeInstanceOf(ImpersonationForbidden)
        expect(error.action).toBe(action)
      }
    })
  )

  it('names exactly the account actions the ADRs forbid', () => {
    expect([...IMPERSONATION_FORBIDDEN_ACTIONS]).toEqual([
      'change_password',
      'change_two_factor',
      // Passkeys join with ADR 0056: an enrolled credential survives the
      // impersonation ending, so it is a persistence channel like a password.
      'change_passkey',
      'change_email',
      'delete_account'
    ])
  })
})
