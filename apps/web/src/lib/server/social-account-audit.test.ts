import { UserId } from '@b2b-saas-starter/db/ids'
import { executeSql, seededD1 } from '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { Effect } from 'effect'
import { AuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log'
import { runCapabilities } from '../capabilities'
import {
  makeSocialAccountAuditHooks,
  type RunAccountAudit
} from './social-account-audit'

async function accountEvents() {
  const events = await runCapabilities(
    Effect.flatMap(AuditEventLog, (audit) => audit.listGlobal)
  )
  return events.filter((event) => event.eventType.startsWith('auth.account_'))
}

beforeEach(() =>
  executeSql("DELETE FROM audit_events WHERE event_type LIKE 'auth.account_%'")
)

describe('makeSocialAccountAuditHooks', () => {
  it('records auth.account_linked for a social provider, attributed and naming the provider', async () => {
    const hooks = makeSocialAccountAuditHooks()

    await hooks.onAccountLinked({
      providerId: 'github',
      userId: UserId.make('usr_demo')
    })

    const events = await accountEvents()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      eventType: 'auth.account_linked',
      targetType: 'user'
    })
    const persisted = await seededD1
      .prepare(
        "SELECT workspace_id,actor_type,actor_user_id,event_type,target_type,target_id,metadata FROM audit_events WHERE event_type = 'auth.account_linked'"
      )
      .first()
    expect(persisted).toEqual({
      workspace_id: null,
      actor_type: 'user',
      actor_user_id: 'usr_demo',
      event_type: 'auth.account_linked',
      target_type: 'user',
      target_id: 'usr_demo',
      metadata: JSON.stringify({ provider: 'github' })
    })
  })

  it('records auth.account_unlinked on the delete hook', async () => {
    const hooks = makeSocialAccountAuditHooks()

    await hooks.onAccountUnlinked({
      providerId: 'google',
      userId: UserId.make('usr_demo')
    })

    const events = await accountEvents()
    expect(events.some((event) => event.eventType === 'auth.account_unlinked')).toBe(
      true
    )
  })

  it('skips credential accounts — that lifecycle has its own audit row', async () => {
    const hooks = makeSocialAccountAuditHooks()

    await hooks.onAccountLinked({
      providerId: 'credential',
      userId: UserId.make('usr_demo')
    })
    await hooks.onAccountUnlinked({
      providerId: 'credential',
      userId: UserId.make('usr_demo')
    })

    expect(await accountEvents()).toHaveLength(0)
  })

  it('never fails the auth exchange when the audit write fails', async () => {
    const run = vi.fn<RunAccountAudit>().mockRejectedValue(new Error('D1 unavailable'))
    const hooks = makeSocialAccountAuditHooks(run)

    // The rejection is absorbed (logged, not thrown): a governance hiccup
    // must not fail the sign-in that triggered the hook.
    await expect(
      hooks.onAccountLinked({ providerId: 'github', userId: UserId.make('usr_demo') })
    ).resolves.toBeUndefined()
  })
})
