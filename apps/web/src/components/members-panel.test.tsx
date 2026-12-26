import { UserId } from '@b2b-saas-starter/db/ids'
import { type Member } from '@b2b-saas-starter/capabilities/governance/workspace-identity'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vite-plus/test'
import { InvitationPanel } from './invitation-panel'
import { MembersPanel } from './members-panel'
import { renderWithRouter } from '@/test/router-harness'

const members: ReadonlyArray<Member> = [
  {
    id: UserId.make('usr_demo'),
    name: 'Demo Owner',
    email: 'demo@starter.local',
    role: 'owner',
    systemRole: 'user',
    banned: false
  },
  {
    id: UserId.make('usr_ops'),
    name: 'Ops Admin',
    email: 'ops@starter.local',
    role: 'admin',
    systemRole: 'user',
    banned: false
  },
  {
    id: UserId.make('usr_dev'),
    name: 'Dev Member',
    email: 'dev@starter.local',
    role: 'member',
    systemRole: 'user',
    banned: false
  }
]

function renderPanel(
  role: 'owner' | 'admin' | 'member',
  actorUserId = UserId.make('usr_demo')
) {
  return renderWithRouter(
    <MembersPanel
      workspaceSlug="starter-lab"
      members={members}
      viewer={{ role }}
      actorUserId={actorUserId}
    />
  )
}

describe('MembersPanel', () => {
  it('offers every other role to an owner, including the owner role', async () => {
    await renderPanel('owner')
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Dev Member' }))
    expect(screen.getByRole('menuitem', { name: 'Make admin' })).not.toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Make owner' })).not.toBeNull()
    expect(screen.queryByText('Your role cannot change member roles.')).toBeNull()
  })

  it('withholds the owner role from an admin — the plugin reserves it for owners', async () => {
    await renderPanel('admin', UserId.make('usr_ops'))
    // `member:update` covers the admin's changes of a plain member…
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Dev Member' }))
    expect(screen.getByRole('menuitem', { name: 'Make admin' })).not.toBeNull()
    // …but "Make owner" would only ever fail: only owners grant the owner
    // role, so the button is not offered at all.
    expect(screen.queryByRole('menuitem', { name: 'Make owner' })).toBeNull()
    screen.getByRole('menuitem', { name: 'Remove' })
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(
      screen.queryByRole('button', { name: 'More actions for Demo Owner' })
    ).toBeNull()
  })

  it('replaces the role controls with a reason for a viewer who cannot', async () => {
    await renderPanel('member', UserId.make('usr_dev'))
    expect(screen.getByText('Your role cannot change member roles.')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Dev Member' }))
    expect(screen.queryByRole('menuitem', { name: 'Make admin' })).toBeNull()
    // `member:delete` is denied with `member:update` — no removal either.
    expect(screen.queryByRole('menuitem', { name: 'Remove' })).toBeNull()
  })

  it.each(['Dev Member', 'Ops Admin', 'Demo Owner'])(
    'offers only the allowed membership actions for %s',
    async (name) => {
      await renderPanel('owner')
      fireEvent.click(screen.getByRole('button', { name: `More actions for ${name}` }))
      if (name === 'Demo Owner') {
        screen.getByRole('menuitem', { name: 'Leave workspace' })
        expect(screen.getAllByRole('menuitem')).toHaveLength(1)
      } else {
        screen.getByRole('menuitem', { name: 'Remove' })
        expect(screen.queryByRole('menuitem', { name: 'Leave workspace' })).toBeNull()
      }
    }
  )

  it('resets the role search after selecting a result', async () => {
    await renderPanel('owner')
    fireEvent.click(screen.getByRole('button', { name: 'Role' }))
    fireEvent.change(await screen.findByLabelText('Search values…'), {
      target: { value: 'adm' }
    })
    expect(screen.queryByRole('radio', { name: 'owner' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'admin' }))
    fireEvent.click(await screen.findByRole('button', { name: /Role: .*admin/ }))
    await screen.findByRole('radio', { name: 'owner' })
    expect(screen.getByLabelText('Search values…')).toHaveProperty('value', '')
  })

  it.each(['members', 'invitations'])(
    'clears only the empty %s list and preserves the other tab',
    async (tab) => {
      const saved = JSON.stringify({ match: 'any', filters: [], sorts: [] })
      const views = encodeURIComponent(
        JSON.stringify({ members: saved, invitations: saved })
      )
      const isMembers = tab === 'members'
      const { router } = await renderWithRouter(
        isMembers ? (
          <MembersPanel
            workspaceSlug="starter-lab"
            members={members}
            viewer={{ role: 'owner' }}
            actorUserId={UserId.make('usr_demo')}
          />
        ) : (
          <InvitationPanel
            workspaceSlug="starter-lab"
            invitations={[
              {
                id: 'invite',
                email: 'pending@example.com',
                role: 'member',
                status: 'pending',
                expiresAt: '2026-09-11T00:00:00Z'
              }
            ]}
            viewer={{ role: 'owner' }}
            emailDeliveries={[]}
          />
        ),
        {
          initialEntry: `/?query=missing&invitationQuery=none&tableViews=${views}${isMembers ? '' : '&page=3'}`
        }
      )
      fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
      await screen.findByText(isMembers ? 'demo@starter.local' : 'pending@example.com')
      const search = router.state.location.search
      expect(search.tableViews).toBe(
        JSON.stringify({ [isMembers ? 'invitations' : 'members']: saved })
      )
      expect(search.query).toBe(isMembers ? undefined : 'missing')
      expect(search.invitationQuery).toBe(isMembers ? 'none' : undefined)
      if (!isMembers) {
        expect(String(search.page)).toBe('3')
      }
    }
  )

  it('offers the leave verb on the actor’s own row to a plain member too', async () => {
    await renderPanel('member', UserId.make('usr_dev'))
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Dev Member' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Leave workspace' }))
    expect(screen.getByLabelText('Confirm leave')).not.toBeNull()
    expect(
      screen.queryByRole('button', { name: 'More actions for Dev Member' })
    ).toBeNull()
  })

  it('filters a large roster by name and email', async () => {
    const manyMembers: ReadonlyArray<Member> = Array.from(
      { length: 50 },
      (_, index) => ({
        id: UserId.make(`usr_${index}`),
        name: index === 42 ? 'Ada Lovelace' : `Member ${index}`,
        email: index === 42 ? 'ada@example.com' : `member-${index}@example.com`,
        role: 'member',
        systemRole: 'user',
        banned: false
      })
    )
    await renderWithRouter(
      <MembersPanel
        workspaceSlug="starter-lab"
        members={manyMembers}
        viewer={{ role: 'owner' }}
        actorUserId={UserId.make('usr_0')}
      />
    )
    expect(screen.getAllByText(/@example.com/)).toHaveLength(20)
    expect(screen.getByText('Page 1 of 3')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(screen.getByText('Page 2 of 3')).not.toBeNull())
    fireEvent.change(screen.getByLabelText('Search members by name or email'), {
      target: { value: 'ada@' }
    })
    expect(screen.getByText('Ada Lovelace')).not.toBeNull()
    expect(screen.queryByText('Member 41')).toBeNull()
  })

  it('restores query and page from the URL and clamps an oversized page', async () => {
    const manyMembers = Array.from({ length: 50 }, (_, index): Member => ({
      id: UserId.make(`usr_${index}`),
      name: `Member ${index}`,
      email: `member-${index}@example.com`,
      role: 'member',
      systemRole: 'user',
      banned: false
    }))
    const { router } = await renderWithRouter(
      <MembersPanel
        workspaceSlug="starter-lab"
        members={manyMembers}
        viewer={{ role: 'owner' }}
        actorUserId={UserId.make('usr_0')}
      />,
      { initialEntry: '/?query=member&page=9' }
    )
    expect(screen.getByDisplayValue('member')).not.toBeNull()
    await waitFor(() => expect(router.state.location.search.page).toBe('3'))
    expect(screen.getAllByText(/@example.com/)).toHaveLength(10)
    expect(screen.getByText('Member 49')).not.toBeNull()
  })
})
