import { executeSql, insertUser } from '@/test/seeded-worker-env'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { fixtureSession } from '@/test/fixture-session'
import { listSystemUsersHandler, loadAdminAuditEventsHandler } from './admin.effects'
import type * as AuthModule from './auth'

const actor = vi.hoisted(() => ({ role: 'admin', signedIn: true }))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>()
  return {
    ...original,
    requireRequestSession: async () => {
      if (!actor.signedIn) {
        throw new original.UnauthorizedError()
      }
      const session = fixtureSession({ userId: 'usr_global_admin' })
      return { ...session, user: { ...session.user, role: actor.role } }
    }
  }
})

// Only the session lookup is substituted. The authentication evidence is a
// persisted session, so the production capability decides who is qualified.
beforeAll(async () => {
  await insertUser('usr_global_admin', 'admin')
  await executeSql(
    `INSERT INTO passkey (id, userId, publicKey, credentialID, counter, deviceType, backedUp, createdAt)
    VALUES ('pk_global_admin', 'usr_global_admin', 'fixture-public-key', 'credential_global_admin', 0, 'singleDevice', 0, strftime('%s','now'))`
  )
  await executeSql(
    `INSERT INTO session (id, token, userId, expiresAt, createdAt, updatedAt, strongAuthMethod, strongAuthCredentialId)
    VALUES ('ses_usr_global_admin', 'tok_usr_global_admin', 'usr_global_admin', strftime('%s','now') + 3600,
      strftime('%s','now'), strftime('%s','now'), 'passkey', 'pk_global_admin')`
  )
})

function qualifySession() {
  return executeSql(
    "UPDATE session SET strongAuthAt = strftime('%s','now') WHERE id = 'ses_usr_global_admin'"
  )
}

beforeEach(async () => {
  Object.assign(actor, { role: 'admin', signedIn: true })
  await executeSql(
    "UPDATE session SET strongAuthAt = NULL WHERE id = 'ses_usr_global_admin'"
  )
})

describe('direct admin reads', () => {
  it('a system-admin role without strong session proof cannot read users or global audit', async () => {
    await expect(listSystemUsersHandler()).rejects.toMatchObject({
      code: 'strong_authentication_required'
    })
    await expect(loadAdminAuditEventsHandler()).rejects.toMatchObject({
      code: 'strong_authentication_required'
    })
  })

  it('strong authentication does not grant system-admin authority', async () => {
    await qualifySession()
    actor.role = 'user'
    await expect(listSystemUsersHandler()).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
    await expect(loadAdminAuditEventsHandler()).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
  })

  it('qualified system admins can read the actual platform users and global audit', async () => {
    await qualifySession()
    const users = await listSystemUsersHandler()
    expect(users).toContainEqual(
      expect.objectContaining({ id: 'usr_demo', role: 'admin' })
    )
    const events = await loadAdminAuditEventsHandler()
    expect(events).toContainEqual(
      expect.objectContaining({
        id: 'aud_admin',
        eventType: 'system_admin.user_role_changed'
      })
    )
  })

  it('missing sessions cannot invoke either read directly', async () => {
    actor.signedIn = false
    await expect(listSystemUsersHandler()).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
    await expect(loadAdminAuditEventsHandler()).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
  })
})
