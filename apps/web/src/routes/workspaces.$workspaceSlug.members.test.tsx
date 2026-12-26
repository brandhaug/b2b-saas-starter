// oxlint-disable-next-line import/no-unassigned-import -- Binds the seeded D1 the handlers read.
import '@/test/seeded-worker-env'
import { UserId } from '@b2b-saas-starter/db/ids'
import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { fixtureSession } from '@/test/fixture-session'
import { loadWorkspaceMembersHandler } from '@/lib/server/workspace-members.effects'
import { type WorkspaceMembersPayload } from '@/lib/server/workspace-members'
import { type WorkspaceViewer } from '@/lib/permissions'
import { WorkspaceMembersPage } from '@/components/workspace-members-page'
import type * as AuthModule from '@/lib/server/auth'

/**
 * The members page renders its loader projection directly, so the seat
 * prompt's two states are plain props: over a flat plan's included seats the
 * upgrade prompt links to billing; at or under it (or on a per-seat plan,
 * which never flags) the page carries no prompt.
 */

const owner: WorkspaceViewer = { role: 'owner' }

function payload(
  seatUsage: WorkspaceMembersPayload['seatUsage']
): WorkspaceMembersPayload {
  return {
    viewer: owner,
    unreadCount: 0,
    members: [
      {
        id: UserId.make('usr_owner'),
        name: 'Owner One',
        email: 'owner@seed.local',
        role: 'owner',
        systemRole: 'user',
        banned: false
      },
      {
        id: UserId.make('usr_two'),
        name: 'Member Two',
        email: 'two@seed.local',
        role: 'member',
        systemRole: 'user',
        banned: false
      }
    ],
    // The invitation segment is upstream's own soft read (`invitation:create`);
    // an empty list is the state these seat-prompt cases care about.
    invitations: [],
    emailDeliveries: [],
    seatUsage
  }
}

const overLimit = payload({
  pricing: 'flat',
  included: 3,
  used: 4,
  overLimit: true
})

const withinLimit = payload({
  pricing: 'flat',
  included: 3,
  used: 2,
  overLimit: false
})

const perSeat = payload({
  pricing: 'per_seat',
  included: null,
  used: 9,
  overLimit: false
})

async function renderPage(data: WorkspaceMembersPayload) {
  return renderWithRouter(
    <WorkspaceMembersPage
      workspaceSlug="starter-lab"
      data={data}
      actorUserId={UserId.make('usr_owner')}
    />,
    {
      path: '/workspaces/starter-lab/members',
      destinations: ['/workspaces/starter-lab/billing']
    }
  )
}

describe('WorkspaceMembersPage seat prompt', () => {
  it('opens the header invitation form from the Invitations tab', async () => {
    await renderWithRouter(
      <WorkspaceMembersPage
        workspaceSlug="starter-lab"
        data={withinLimit}
        actorUserId={UserId.make('usr_owner')}
      />,
      {
        path: '/workspaces/starter-lab/members',
        initialEntry: '/workspaces/starter-lab/members?tab=invitations'
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Invite a member' }))
    expect(screen.getByLabelText('Email addresses')).not.toBeNull()
    screen.getByRole('radio', { name: 'owner' })
  })

  it('only offers admin and member invitations to admins', async () => {
    await renderPage({ ...withinLimit, viewer: { role: 'admin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite a member' }))
    screen.getByRole('radio', { name: 'admin' })
    screen.getByRole('radio', { name: 'member' })
    expect(screen.queryByRole('radio', { name: 'owner' })).toBeNull()
  })

  it('prompts an upgrade when members pass the plan’s included seats', async () => {
    await renderPage(overLimit)
    const prompt = screen.getByText(/more than the 3 seats its plan includes/)
    expect(prompt).toBeDefined()
    const link = screen.getByRole('link', { name: /upgrade the plan/i })
    expect(link.getAttribute('href')).toBe('/workspaces/starter-lab/billing')
  })

  it('stays quiet while the roster is within the included seats', async () => {
    await renderPage(withinLimit)
    expect(screen.queryByText(/more than the .* seats its plan includes/)).toBeNull()
  })

  it('never prompts on a per-seat plan, whatever the headcount', async () => {
    await renderPage(perSeat)
    expect(screen.queryByText(/more than the .* seats its plan includes/)).toBeNull()
    expect(screen.queryByRole('link', { name: /upgrade the plan/i })).toBeNull()
  })
})

const actor = vi.hoisted(() => ({ userId: 'usr_dev' }))

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the imported session gate independently of the browser cookie jar.
vi.mock('@/lib/server/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthModule>()),
  requireRequestSession: async () => fixtureSession(actor)
}))

describe('loadWorkspaceMembersHandler seat usage', () => {
  it('computes seat usage off the seed workspace’s per-seat plan', async () => {
    // `starter-lab` sits on the
    // per-seat Team plan with four fixture members — billed per seat, never
    // over a ceiling.
    const data = await loadWorkspaceMembersHandler({ workspaceSlug: 'starter-lab' })
    expect(data.seatUsage).toEqual({
      pricing: 'per_seat',
      included: null,
      used: 4,
      overLimit: false
    })
  })
})
