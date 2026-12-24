// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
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
let started: Deferred.Deferred<boolean>
let release: Deferred.Deferred<boolean>
let sendCount = 0
let failSend = false
let holdSend = false

vi.mock('../capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof CapabilitiesModule>()),
  runWorkspaceCapabilities: (
    _slug: string,
    effect: Parameters<typeof runtime.runPromise>[0]
  ) => runtime.runPromise(Effect.scoped(effect))
}))
vi.mock('./auth', () => fixtureAuthModule({}, { userId: 'usr_demo' }))
vi.mock('./request-origin', () => ({ requestOrigin: () => 'https://app.test' }))
vi.mock('./auth-emails', () => ({
  emailDispatcherLayer: () =>
    Layer.succeed(EmailDispatcher)({
      send: Effect.fn('test.sendInvitation')(function* (message) {
        sendCount++
        yield* Deferred.succeed(started, true)
        if (holdSend) {
          yield* Deferred.await(release)
        }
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
    started = await runtime.runPromise(Deferred.make<boolean>())
    release = await runtime.runPromise(Deferred.make<boolean>())
    sendCount = 0
    failSend = false
    holdSend = false
  })
  afterEach(async () => {
    await runtime.dispose()
  })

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
    holdSend = true
    started = await runtime.runPromise(Deferred.make<boolean>())
    const input = { workspaceSlug: 'starter-lab', invitationId: sent.invitation.id }
    const first = resendInvitationHandler(input)
    const second = resendInvitationHandler(input)
    await runtime.runPromise(Deferred.await(started))
    await runtime.runPromise(Deferred.succeed(release, true))
    const results = await Promise.allSettled([first, second])
    expect(
      results.some(
        (result) => result.status === 'fulfilled' && result.value.status === 'accepted'
      )
    ).toBe(true)
    expect(sendCount).toBe(2)
    const records = await runtime.runPromise(listInvitationEmailHistory())
    expect(records).toHaveLength(2)
    expect(records.filter((record) => record.acceptedAt !== null)).toHaveLength(1)
  })
})
