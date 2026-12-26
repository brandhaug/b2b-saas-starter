// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { executeSql, seededDatabase } from '@/test/seeded-worker-env'
import { UserId } from '@b2b-saas-starter/db/ids'
import { describe, expect, it, vi, beforeEach } from 'vite-plus/test'

import { actor } from '@/test/handler-session'
import {
  changeMemberRoleHandler,
  leaveWorkspaceHandler,
  loadWorkspaceMembersHandler,
  removeMemberHandler
} from './workspace-members.effects'

/**
 * The member-management surface, driven through its handlers. The session
 * gate is the one thing a request would add, so the mock answers
 * `requireRequestSession` with the fixture identity under test and
 * everything else is the real path over the seeded D1. The organization plugin
 * needs a signed-in request, so its endpoints are stand-ins that write the same
 * rows. The seed workspace
 * `starter-lab` has two owners (`usr_demo`, `usr_martin`), an admin
 * (`usr_ops`), and a plain member (`usr_dev`) — the matrix's member verbs
 * read exactly off those roles.
 *
 * Writes persist, so the cases run in roster order: `usr_ops` is re-roled, then
 * removed, and `usr_dev` leaves last. The ownership refusals (sole owner) stay
 * where the roster shape can be staged for them: the membership capability's contract tests.
 *
 * Real clock on purpose: plain `it`, not `it.effect`.
 */

// oxlint-disable-next-line starter/no-vite-module-mocking -- The handler imports its Better Auth plugin adapter directly.
vi.mock('./member-binding', async () => {
  const { fakeMemberBinding } =
    await import('@b2b-saas-starter/capabilities/testing/live-harness')
  const { binding } = fakeMemberBinding(seededDatabase)
  return {
    webMemberBinding: {
      ...binding,
      // The plugin resolves the leaver from the session; here that is `actor`.
      leave: (input: { readonly workspaceId: string }) =>
        executeSql(
          'DELETE FROM workspace_members WHERE workspaceId = ? AND userId = ?',
          input.workspaceId,
          actor.userId
        )
    }
  }
})

function actingAs(userId: UserId): void {
  actor.userId = userId
}

describe('loadWorkspaceMembersHandler', () => {
  it('lists the roster plus the invitation segment for an owner', async () => {
    const payload = await loadWorkspaceMembersHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'owner' })
    expect(payload.unreadCount).toBeTypeOf('number')
    expect(payload).not.toHaveProperty('plan')
    expect(payload.seatUsage).toBeDefined()
    expect(payload.members.length).toBeGreaterThan(0)
    expect(payload.members.map((member) => member.id)).toContain('usr_dev')
    // An owner holds `invitation:create`, so the invitation list is real data.
    expect(payload.invitations).toBeInstanceOf(Array)
    expect(payload.emailDeliveries).toBeInstanceOf(Array)
  })

  it('shows a plain member the roster but withholds the invitations', async () => {
    actingAs(UserId.make('usr_dev'))
    const payload = await loadWorkspaceMembersHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'member' })
    expect(payload.members.length).toBeGreaterThan(0)
    // Denied by the matrix — and denied server-side, so the invitation list
    // never reaches the serialized loader payload at all.
    expect(payload.invitations).toBeNull()
    expect(payload.emailDeliveries).toBeNull()
  })
})

describe('changeMemberRoleHandler', () => {
  beforeEach(() => actingAs(UserId.make('usr_demo')))

  it('denies a member the change', async () => {
    actingAs(UserId.make('usr_dev'))
    await expect(
      changeMemberRoleHandler({
        workspaceSlug: 'starter-lab',
        userId: UserId.make('usr_martin'),
        role: 'member'
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })

  it('lets an admin re-role too — the matrix grants admin member:update', async () => {
    actingAs(UserId.make('usr_ops'))
    const target = { workspaceSlug: 'starter-lab', userId: UserId.make('usr_dev') }
    try {
      const member = await changeMemberRoleHandler({ ...target, role: 'admin' })
      expect(member).toMatchObject({ id: target.userId, role: 'admin' })
      const roster = await loadWorkspaceMembersHandler({
        workspaceSlug: target.workspaceSlug
      })
      expect(roster.members.find(({ id }) => id === target.userId)?.role).toBe('admin')
    } finally {
      await changeMemberRoleHandler({ ...target, role: 'member' })
    }
  })

  it('lets an owner re-role, and answers with the changed member', async () => {
    const member = await changeMemberRoleHandler({
      workspaceSlug: 'starter-lab',
      userId: UserId.make('usr_ops'),
      role: 'member'
    })
    expect(member).toMatchObject({ id: UserId.make('usr_ops'), role: 'member' })
  })
})

describe('removeMemberHandler', () => {
  beforeEach(() => actingAs(UserId.make('usr_demo')))

  it('denies a member the removal', async () => {
    actingAs(UserId.make('usr_dev'))
    await expect(
      removeMemberHandler({
        workspaceSlug: 'starter-lab',
        userId: UserId.make('usr_martin')
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })

  it('lets an owner off-board a member', async () => {
    await expect(
      removeMemberHandler({
        workspaceSlug: 'starter-lab',
        userId: UserId.make('usr_ops')
      })
    ).resolves.toBeUndefined()
    const { members } = await loadWorkspaceMembersHandler({
      workspaceSlug: 'starter-lab'
    })
    expect(members.map((member) => member.id)).not.toContain('usr_ops')
  })
})

describe('leaveWorkspaceHandler', () => {
  it('is any member’s own verb — no permission gate refuses a plain member', async () => {
    actingAs(UserId.make('usr_dev'))
    await expect(
      leaveWorkspaceHandler({ workspaceSlug: 'starter-lab' })
    ).resolves.toBeUndefined()
    await expect(
      loadWorkspaceMembersHandler({ workspaceSlug: 'starter-lab' })
    ).rejects.toEqual({ isNotFound: true })
  })
})
