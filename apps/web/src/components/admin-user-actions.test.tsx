import { deferred } from '@/test/deferred'
import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { type WorkspaceWithMembership } from '@b2b-saas-starter/capabilities/governance/workspace-membership'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  AdminUserActions,
  type ChangeUserWorkspaceRole,
  type ListUserWorkspaces
} from './admin-user-actions'
import { type SystemUser } from '@/lib/server/admin'
import { UserAdminRefusedError } from '@/lib/capability-error'
import { renderWithRouter } from '@/test/router-harness'

const users: ReadonlyArray<SystemUser> = [
  {
    id: UserId.make('usr_dev'),
    name: 'Dev Member',
    email: 'dev@starter.local',
    role: 'user',
    banned: false
  }
]

const membership: WorkspaceWithMembership = {
  workspace: {
    id: WorkspaceId.make('wrk_1'),
    slug: 'starter-lab',
    name: 'Starter Lab',
    planId: 'free'
  },
  member: {
    id: UserId.make('usr_dev'),
    name: 'Dev Member',
    email: 'dev@starter.local',
    role: 'member',
    systemRole: 'user',
    banned: false
  }
}

const listWorkspaces = vi.fn<ListUserWorkspaces>()
const changeUserRole = vi.fn<ChangeUserWorkspaceRole>()

function renderActions() {
  return renderWithRouter(
    <AdminUserActions
      users={users}
      listWorkspaces={listWorkspaces}
      changeUserRole={changeUserRole}
    />
  )
}

describe('AdminUserActions', () => {
  beforeEach(() => {
    listWorkspaces.mockReset()
    listWorkspaces.mockResolvedValue([membership])
    changeUserRole.mockReset()
    changeUserRole.mockResolvedValue({ ...membership.member, role: 'admin' })
  })

  it('loads a directly linked user and ignores a late response after history selection changes', async () => {
    const first = deferred<ReadonlyArray<WorkspaceWithMembership>>()
    const secondUser = {
      ...users[0]!,
      id: UserId.make('usr_other'),
      name: 'Other User'
    }
    const secondMembership = {
      ...membership,
      workspace: {
        ...membership.workspace,
        id: WorkspaceId.make('wrk_2'),
        name: 'Other Workspace'
      },
      member: { ...membership.member, id: UserId.make('usr_other') }
    }
    listWorkspaces.mockImplementation(({ data }) =>
      data.userId === 'usr_dev' ? first.promise : Promise.resolve([secondMembership])
    )
    const { router, queryClient } = await renderWithRouter(
      <AdminUserActions
        users={[...users, secondUser]}
        listWorkspaces={listWorkspaces}
        changeUserRole={changeUserRole}
      />,
      { initialEntry: '/?record=usr_dev' }
    )
    await waitFor(() =>
      expect(listWorkspaces).toHaveBeenCalledWith({
        data: { userId: UserId.make('usr_dev') }
      })
    )
    await router.navigate({ to: '/', search: { record: 'usr_other' } })
    await screen.findByLabelText('Make admin: Other Workspace')
    const loaded = deferred<undefined>()
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'success' &&
        event.query.queryKey[0] === 'admin-user-workspaces' &&
        event.query.queryKey[1] === 'usr_dev'
      ) {
        loaded.resolve(undefined)
      }
    })
    await act(async () => {
      first.resolve([membership])
      await loaded.promise
    })
    unsubscribe()
    expect(screen.queryByLabelText('Make admin: Starter Lab')).toBeNull()
    expect(screen.getByLabelText('Make admin: Other Workspace')).not.toBeNull()
    router.history.back()
    await screen.findByLabelText('Make admin: Starter Lab')
    expect(screen.queryByLabelText('Make admin: Other Workspace')).toBeNull()
  })

  it('loads the memberships and names each role button by its workspace', async () => {
    await renderActions()
    fireEvent.click(screen.getByRole('button', { name: /Load workspaces/ }))
    await screen.findByLabelText('Make admin: Starter Lab')
    expect(screen.getByLabelText('Make owner: Starter Lab')).not.toBeNull()
    // The role the membership already holds is not offered.
    expect(screen.queryByLabelText('Make member: Starter Lab')).toBeNull()
    expect(listWorkspaces).toHaveBeenCalledWith({
      data: { userId: UserId.make('usr_dev') }
    })
  })

  it('re-reads the memberships after a role change', async () => {
    listWorkspaces
      .mockResolvedValueOnce([membership])
      .mockResolvedValueOnce([
        { ...membership, member: { ...membership.member, role: 'admin' } }
      ])
    await renderActions()
    fireEvent.click(screen.getByRole('button', { name: /Load workspaces/ }))
    fireEvent.click(await screen.findByLabelText('Make admin: Starter Lab'))
    await waitFor(() => {
      expect(changeUserRole).toHaveBeenCalledWith({
        data: {
          userId: UserId.make('usr_dev'),
          workspaceId: WorkspaceId.make('wrk_1'),
          role: 'admin'
        }
      })
    })
    await screen.findByLabelText('Make member: Starter Lab')
    expect(screen.queryByLabelText('Make admin: Starter Lab')).toBeNull()
    expect(listWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('shows a failed read as a message instead of an unhandled rejection', async () => {
    listWorkspaces.mockRejectedValue(new Error('Admin session expired'))
    await renderActions()
    fireEvent.click(screen.getByRole('button', { name: /Load workspaces/ }))
    await screen.findByText('Failed to load workspaces')
  })

  it('explains a workspace refusal instead of a generic role-change failure', async () => {
    // The server fn maps the typed rejection to `UserAdminRefusedError`; the
    // plugin's own refusals on this surface carry no machine reason, so the
    // boundary's fallback sentence — the system-axis constraint — is what
    // the admin reads. Rejected with the real class, not a lookalike, so the
    // copy under test is the copy the server sends.
    changeUserRole.mockRejectedValue(
      new UserAdminRefusedError('You are not allowed to update this member')
    )
    await renderActions()
    fireEvent.click(screen.getByRole('button', { name: /Load workspaces/ }))
    fireEvent.click(await screen.findByLabelText('Make admin: Starter Lab'))
    await screen.findByText(
      'The workspace refused this change: a System Admin can only change a membership in a workspace where they are also an admin or owner. The system role confers nothing inside a workspace.'
    )
    expect(screen.queryByText('Role change failed')).toBeNull()
  })
})
