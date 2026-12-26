// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { executeSql } from '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { fixtureSession } from '@/test/fixture-session'
import {
  loadOwnEmailDeliveryHandler,
  loadSystemEmailDeliveryHandler
} from './email-delivery.effects'
import type * as AuthModule from './auth'

const actor = vi.hoisted(() => ({
  userId: 'usr_demo',
  systemRole: 'user'
}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  requireRequestSession: async () => {
    const session = fixtureSession(actor)
    return { ...session, user: { ...session.user, role: actor.systemRole } }
  }
}))

describe('email history authorization', () => {
  beforeEach(() => {
    actor.userId = 'usr_demo'
    actor.systemRole = 'user'
  })

  it('refuses global email history to a workspace owner without the System Admin role', async () => {
    await expect(loadSystemEmailDeliveryHandler()).rejects.toMatchObject({
      name: 'UnauthorizedError'
    })
  })

  it('allows a signed-in user to read their own empty provider-unconfigured history', async () => {
    expect(await loadOwnEmailDeliveryHandler()).toEqual([])
  })

  it('allows a System Admin to inspect sanitized system metadata', async () => {
    actor.systemRole = 'admin'
    expect(await loadSystemEmailDeliveryHandler()).toEqual([])
  })

  it('scopes personal delivery rows and exposes sanitized metadata for both recipients to admins', async () => {
    const createdAt = '2026-06-01T00:00:00.000Z'
    const users = ['usr_demo', 'usr_dev']
    for (const userId of users) {
      await executeSql(
        `INSERT INTO email_deliveries
        (id, purpose, recipient, user_id, status, provider_message_id, accepted_at, created_at,updated_at,retry_until,next_attempt_at,attempt_count,uncertain,token,revision)
        VALUES (?, 'invitation', ?, ?, 'delivered', ?, ?, ?, ?, ?, ?, 1, 0, 'private-token', 2)`,
        userId,
        `${userId}@example.test`,
        userId,
        `message-${userId}`,
        createdAt,
        createdAt,
        createdAt,
        createdAt,
        createdAt
      )
    }
    const expected = users.map((userId) => ({
      id: userId,
      referenceId: null,
      purpose: 'invitation',
      recipient: `${userId}@example.test`,
      userId,
      workspaceId: null,
      status: 'delivered',
      providerMessageId: `message-${userId}`,
      lastEventId: null,
      lastEventAt: null,
      reason: null,
      acceptedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
      retryUntil: createdAt,
      nextAttemptAt: createdAt,
      attemptCount: 1,
      uncertain: false,
      resendAllowed: false,
      unconfirmed: false
    }))
    expect(await loadOwnEmailDeliveryHandler()).toEqual([expected[0]])
    actor.systemRole = 'admin'
    const system = await loadSystemEmailDeliveryHandler()
    expect(system).toHaveLength(2)
    expect(system).toEqual(expect.arrayContaining(expected))
  })
})
