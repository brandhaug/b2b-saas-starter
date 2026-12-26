// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { EmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery'
import { AccountPreferencesService } from '@b2b-saas-starter/capabilities/governance/account-preferences'
import { CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'
import { withWideEventFacts } from '@b2b-saas-starter/logger'
import {
  executeSql,
  insertUser,
  seededD1,
  seededDatabase
} from '@/test/seeded-worker-env'
import { UserId } from '@b2b-saas-starter/db/ids'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vite-plus/test'
import { Deferred, Effect, Layer, ManagedRuntime } from 'effect'
import * as TestClock from 'effect/testing/TestClock'
import { selectWorkspaceLayer } from '@b2b-saas-starter/capabilities/runtime'
import { fakeInvitationBinding } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { listInvitationEmailHistory } from '@b2b-saas-starter/capabilities/governance/invitation-email-history'
import { EmailDispatcher, EmailSendError } from '@b2b-saas-starter/email'
import { fixtureAuthModule } from '@/test/fixture-session'
import { sendInvitationHandler, resendInvitationHandler } from './invitations.effects'
import type * as CapabilitiesModule from '../capabilities'

function makeRuntime() {
  return ManagedRuntime.make(
    Layer.merge(
      selectWorkspaceLayer(
        {
          DB: seededD1,
          invitationBinding: fakeInvitationBinding(seededDatabase).binding
        },
        'starter-lab',
        WorkspaceCaller.user(UserId.make('usr_demo'))
      ),
      TestClock.layer()
    )
  )
}

let runtime: ReturnType<typeof makeRuntime>
let bothRead: Deferred.Deferred<boolean>
const observedIds: Array<string> = []
let lookupFailure: 'preferences' | 'recipient' | undefined
let facts = {}
let release: Deferred.Deferred<boolean>
let sendCount = 0
let failSend = false
let holdRead = false

// oxlint-disable-next-line starter/no-vite-module-mocking -- Isolate the Worker runtime that provides D1 and queue bindings.
vi.mock('../capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof CapabilitiesModule>()),
  runWorkspaceCapabilities: (
    _slug: string,
    effect: Parameters<typeof runtime.runPromise>[0]
  ) =>
    runtime.runPromise(
      Effect.scoped(
        withWideEventFacts(
          effect.pipe(
            Effect.updateService(AccountPreferencesService, (preferences) => ({
              ...preferences,
              getByEmail: (email) =>
                lookupFailure === 'preferences'
                  ? Effect.fail(
                      new CapabilityUnavailable({
                        capability: 'account-preferences',
                        reason: 'query_failed'
                      })
                    )
                  : preferences.getByEmail(email)
            })),
            Effect.updateService(EmailDelivery, (delivery) => ({
              ...delivery,
              resolveUserId: (email) =>
                lookupFailure === 'recipient'
                  ? Effect.fail(
                      new CapabilityUnavailable({
                        capability: 'email-delivery',
                        reason: 'query_failed'
                      })
                    )
                  : delivery.resolveUserId(email),
              latestInvitation: (workspaceId, referenceId) =>
                delivery.latestInvitation(workspaceId, referenceId).pipe(
                  Effect.tap((record) =>
                    Effect.gen(function* () {
                      if (!holdRead) {
                        return
                      }
                      observedIds.push(record?.id ?? 'missing')
                      if (observedIds.length === 2) {
                        yield* Deferred.succeed(bothRead, true)
                      }
                      yield* Deferred.await(release)
                    })
                  )
                )
            }))
          ),
          (recorded) =>
            Effect.sync(() => {
              facts = { ...recorded }
            })
        )
      )
    )
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', () => fixtureAuthModule({}, { userId: 'usr_demo' }))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Supply request state outside the TanStack server runtime.
vi.mock('./request-origin', () => ({ requestOrigin: () => 'https://app.test' }))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Intercept mail delivery at the imported adapter without sending email.
vi.mock('./auth-emails', () => ({
  emailDispatcherLayer: () =>
    Layer.succeed(EmailDispatcher)({
      send: Effect.fn('test.sendInvitation')(function* (message) {
        sendCount++
        if (failSend) {
          return yield* new EmailSendError({
            message: 'transport_unavailable',
            to: message.to,
            subject: message.subject,
            failureKind: 'transient'
          })
        }
        return {
          mode: 'cloudflare-email',
          to: message.to,
          subject: message.subject,
          providerMessageId: 'provider-accepted'
        }
      })
    })
}))

describe('durable invitation resend', () => {
  // The stand-in plugin records this account as the inviter.
  beforeAll(() => insertUser('usr_owner'))
  beforeEach(async () => {
    // Both cases invite one address and count its deliveries.
    await executeSql('DELETE FROM workspace_invitations')
    await executeSql('DELETE FROM email_deliveries')
    runtime = makeRuntime()
    lookupFailure = undefined
    observedIds.length = 0
    facts = {}
    bothRead = await runtime.runPromise(Deferred.make<boolean>())
    release = await runtime.runPromise(Deferred.make<boolean>())
    sendCount = 0
    failSend = false
    holdRead = false
  })
  afterEach(async () => {
    await runtime.dispose()
  })

  it.each(['preferences', 'recipient'] as const)(
    'returns the committed invitation and logs a failed %s lookup',
    async (failure) => {
      lookupFailure = failure
      const sent = await sendInvitationHandler({
        workspaceSlug: 'starter-lab',
        email: 'invitee@example.com',
        role: 'member'
      })
      expect(sent.status).toBe('failed')
      expect(sent.inviteUrl).toBe(
        `https://app.test/invitations/accept?invitation=${sent.invitation.id}`
      )
      expect(
        await seededD1
          .prepare('SELECT status FROM workspace_invitations WHERE id=?')
          .bind(sent.invitation.id)
          .first('status')
      ).toBe('pending')
      expect(sendCount).toBe(0)
      expect(facts).toMatchObject({
        operation: 'Invitation.dispatch',
        reason: 'query_failed'
      })
    }
  )

  it('refuses an accepted invitation even after its delivery becomes unconfirmed', async () => {
    const sent = await sendInvitationHandler({
      workspaceSlug: 'starter-lab',
      email: 'invitee@example.com',
      role: 'member'
    })
    expect(sent.status).toBe('accepted')
    await runtime.runPromise(TestClock.adjust('25 hours'))
    await expect(
      resendInvitationHandler({
        workspaceSlug: 'starter-lab',
        invitationId: sent.invitation.id
      })
    ).rejects.toMatchObject({
      _tag: 'CapabilityUnavailable',
      reason: 'provider_refused_recipient'
    })
    expect(sendCount).toBe(1)
  })

  it('allows one provider submission for concurrent retries of the same transient failure', async () => {
    failSend = true
    const sent = await sendInvitationHandler({
      workspaceSlug: 'starter-lab',
      email: 'invitee@example.com',
      role: 'member'
    })
    expect(sent.status).toBe('failed')
    failSend = false
    holdRead = true
    const input = { workspaceSlug: 'starter-lab', invitationId: sent.invitation.id }
    const retries = Promise.all([
      resendInvitationHandler(input),
      resendInvitationHandler(input)
    ])
    try {
      await runtime.runPromise(Deferred.await(bothRead))
      const failedId = `invitation:${sent.invitation.id}:0`
      expect(observedIds).toEqual([failedId, failedId])
    } finally {
      await runtime.runPromise(Deferred.succeed(release, true))
    }
    const results = await retries
    expect(results.map((result) => result.status).toSorted()).toEqual([
      'accepted',
      'skipped'
    ])
    expect(sendCount).toBe(2)
    const records = await runtime.runPromise(listInvitationEmailHistory())
    expect(records).toHaveLength(2)
    expect(records.filter((record) => record.acceptedAt !== null)).toHaveLength(1)
  })
})
