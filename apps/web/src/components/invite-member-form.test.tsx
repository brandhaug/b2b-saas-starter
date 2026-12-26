import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import { workspaceRoles } from '@/lib/permissions'
import { InviteMemberForm } from './invite-member-form'
import { renderWithRouter } from '@/test/router-harness'

const sendInvitation = vi.hoisted(() =>
  vi.fn<(input: { data: { email: string; role: string } }) => Promise<object>>()
)

// oxlint-disable-next-line starter/no-vite-module-mocking -- Control the directly imported invitations operation outside its Worker runtime.
vi.mock('@/lib/server/invitations', () => ({
  sendInvitationServerFn: sendInvitation
}))

describe('InviteMemberForm', () => {
  beforeEach(() => {
    sendInvitation.mockReset()
    sendInvitation.mockImplementation(({ data }: { data: { email: string } }) => {
      if (data.email === 'fail@example.com' && sendInvitation.mock.calls.length < 4) {
        return Promise.reject(new Error('Delivery unavailable'))
      }
      return Promise.resolve({
        invitation: {
          id: `inv_${data.email}`,
          email: data.email,
          role: 'member',
          status: 'pending'
        },
        status: 'logged',
        inviteUrl: `https://example.com/${data.email}`
      })
    })
  })

  it('distinguishes delivery from creation and never retries persisted invitations', async () => {
    const statuses = ['accepted', 'logged', 'skipped', 'failed']
    for (const status of statuses) {
      sendInvitation.mockResolvedValueOnce({
        invitation: { email: `${status}@example.com` },
        status,
        inviteUrl: `https://example.com/invite/${status}`
      })
    }
    await renderWithRouter(
      <InviteMemberForm roles={workspaceRoles} workspaceSlug="starter-lab" />
    )
    fireEvent.change(screen.getByLabelText('Email addresses'), {
      target: { value: statuses.map((status) => `${status}@example.com`).join(',') }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }))
    await screen.findByText('4 created, 0 failed')
    screen.getByText(
      'Invitation for accepted@example.com accepted by the email provider.'
    )
    screen.getByText('Invitation for logged@example.com logged locally.')
    screen.getByText(/Invitation created for skipped@example.com/)
    screen.getByText(/Invitation created for failed@example.com/)
    for (const status of statuses) {
      screen.getByText(`https://example.com/invite/${status}`)
    }
    expect(
      screen.queryByRole('button', { name: 'Retry failed invitations' })
    ).toBeNull()
  })

  it('sends addresses sequentially, reports partial failure, and retries only failures', async () => {
    await renderWithRouter(
      <InviteMemberForm roles={workspaceRoles} workspaceSlug="starter-lab" />
    )
    fireEvent.change(screen.getByLabelText('Email addresses'), {
      target: { value: 'one@example.com\nfail@example.com\ntwo@example.com' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send invitation' }))

    await waitFor(() => expect(screen.getByText('2 created, 1 failed')).not.toBeNull())
    expect(screen.getByText('Failed to send the invitation')).not.toBeNull()
    expect(sendInvitation.mock.calls.map(([call]) => call.data.email)).toEqual([
      'one@example.com',
      'fail@example.com',
      'two@example.com'
    ])

    fireEvent.click(screen.getByRole('radio', { name: 'admin' }))
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed invitations' }))
    await waitFor(() => expect(screen.getByText('3 created, 0 failed')).not.toBeNull())
    expect(sendInvitation).toHaveBeenCalledTimes(4)
    expect(sendInvitation.mock.calls[3]?.[0].data.email).toBe('fail@example.com')
    expect(sendInvitation.mock.calls[3]?.[0].data.role).toBe('member')
  })
})
