import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vite-plus/test'
import { Toaster } from '@/components/ui/sonner'
import { type WorkspaceSettingsPayload } from '@/lib/server/workspace-settings'
import { renderWithRouter } from '@/test/router-harness'
import {
  WorkspaceGeneralSettings,
  type DeleteWorkspace,
  type RenameWorkspace
} from '@/components/workspace-general-settings'
// #region feature:workspace-exports
import { type RequestWorkspaceExport } from '@/components/workspace-export-panel'
// #endregion feature:workspace-exports
import { WorkspaceSettingsPage } from '@/components/workspace-settings-page'

// The page takes its params and loader projection as props, so the test renders
// it directly under a real router: no route tree, no loader, and no mocked
// module. The server calls its children make arrive as ports.

const settingsSummary: WorkspaceSettingsPayload = {
  viewer: { role: 'owner' },
  workspaceName: 'Starter Lab',
  unreadCount: 2,
  // The disabled seeded example connection — the populated state the demo
  // workspace shows (ADR 0069).
  ssoConnections: [
    {
      id: 'sso_example_oidc',
      protocol: 'oidc',
      domain: 'acme-corp.example',
      issuer: 'https://login.acme-corp.example',
      enabled: false,
      requireSso: false,
      defaultWorkspaceRole: 'member',
      clientIdLastFour: '7f2a',
      createdAt: '2026-05-15T09:30:00.000Z'
    }
  ],
  // #region feature:workspace-exports
  exports: {
    availability: { available: true },
    exports: [
      {
        id: 'exp_1',
        status: 'ready',
        requestedAt: '2026-05-16T07:30:00.000Z',
        completedAt: '2026-05-16T07:30:05.000Z',
        expiresAt: '2026-05-23T07:30:05.000Z',
        sizeBytes: 4096,
        failureReason: null
      }
    ]
  }
  // #endregion feature:workspace-exports
}

/**
 * What a `member` receives from the loader: settings carries only workspace
 * identity, so the payload is the same shape — only the viewer role differs.
 */
const memberSettings: WorkspaceSettingsPayload = {
  ...settingsSummary,
  viewer: { role: 'member' },
  // SSO connections are security posture: the member's payload carries no
  // connection list at all, not an empty one.
  ssoConnections: null,
  // #region feature:workspace-exports
  exports: null
  // #endregion feature:workspace-exports
}

async function renderPage(data: WorkspaceSettingsPayload = settingsSummary) {
  const rendered = await renderWithRouter(
    <WorkspaceSettingsPage workspaceSlug="starter-lab" data={data} ports={{}} />,
    { path: '/workspaces/starter-lab/settings', destinations: ['/sign-in'] }
  )
  await screen.findByRole('heading', { name: 'Workspace settings' })
  return rendered
}

describe('WorkspaceSettingsPage', () => {
  it('renders the rename and delete surface for an owner', async () => {
    await renderPage()
    screen.getByLabelText('Workspace name')
    screen.getByRole('button', { name: 'Save name' })
    screen.getByRole('button', { name: 'Delete workspace' })
    // Unread-notification badge in the shell header.
    screen.getByText('2')
    // The operational-settings card is gone: invitations live on the members
    // page and the token/webhook counts on their own pages.
    expect(screen.queryByText('Operational settings')).toBeNull()
    expect(screen.queryByRole('link', { name: 'API tokens page' })).toBeNull()
  })
})

describe('WorkspaceSettingsPage as a member', () => {
  it('hides both from a member and says why', async () => {
    await renderPage(memberSettings)
    expect(screen.queryByRole('button', { name: 'Delete workspace' })).toBeNull()
    expect(screen.getByText(/cannot change or delete the workspace/)).toBeTruthy()
  })
})

describe('WorkspaceSettingsPage lifecycle ports', () => {
  it('renames through the port and reports success', async () => {
    const rename = vi.fn<RenameWorkspace>().mockImplementation(async ({ data }) => ({
      name: data.name
    }))
    await renderWithRouter(
      <>
        <WorkspaceGeneralSettings
          workspaceSlug="starter-lab"
          currentName="Starter Lab"
          canRename
          canDelete={false}
          ports={{ rename }}
        />
        {/* Success is a sonner toast; it only renders where a Toaster lives. */}
        <Toaster />
      </>,
      { path: '/workspaces/starter-lab/settings', destinations: ['/sign-in'] }
    )
    await screen.findByLabelText('Workspace name')
    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Renamed Lab' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() =>
      expect(rename).toHaveBeenCalledWith({
        data: { workspaceSlug: 'starter-lab', name: 'Renamed Lab' }
      })
    )
    expect(
      screen.getByRole('button', { name: 'Save name' }).hasAttribute('disabled')
    ).toBe(true)
    await screen.findByText(/Workspace renamed to “Renamed Lab”/)
    fireEvent.change(screen.getByLabelText('Workspace name'), {
      target: { value: 'Starter Lab' }
    })
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Save name' }).hasAttribute('disabled')
      ).toBe(false)
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save name' }))
    await waitFor(() => expect(rename).toHaveBeenCalledTimes(2))
    expect(rename).toHaveBeenLastCalledWith({
      data: { workspaceSlug: 'starter-lab', name: 'Starter Lab' }
    })
    expect(
      screen.getByRole('button', { name: 'Save name' }).hasAttribute('disabled')
    ).toBe(true)
  })

  it('deletes through the port after typing the slug to arm the dialog', async () => {
    const remove = vi.fn<DeleteWorkspace>().mockResolvedValue(undefined)
    // `window.location.assign` is how the page lands on /workspaces; stub the
    // one property the page reads instead of replacing the Location object.
    const assign = vi.fn()
    Object.defineProperty(window, 'location', {
      value: { assign },
      writable: true
    })
    await renderWithRouter(
      <WorkspaceSettingsPage
        workspaceSlug="starter-lab"
        data={settingsSummary}
        ports={{ deleteWorkspace: remove }}
      />,
      { path: '/workspaces/starter-lab/settings', destinations: ['/sign-in'] }
    )
    await screen.findByRole('heading', { name: 'Workspace settings' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete workspace' }))
    // The confirm button stays inert until the slug is typed exactly.
    const confirm = await screen.findByRole('button', {
      name: 'Delete this workspace permanently'
    })
    expect(confirm.hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('Type starter-lab to confirm'), {
      target: { value: 'starter-lab' }
    })
    expect(confirm.hasAttribute('disabled')).toBe(false)
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith({ data: { workspaceSlug: 'starter-lab' } })
    )
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/workspaces'))
  })
})

// #region feature:workspace-exports
describe('WorkspaceSettingsPage data export', () => {
  it('offers explicit export and download actions to an owner', async () => {
    await renderPage()
    fireEvent.click(screen.getByRole('tab', { name: 'Data export' }))
    screen.getByRole('button', { name: 'Request export' })
    expect(
      screen.getByRole('button', { name: 'Download archive' }).getAttribute('href')
    ).toBeNull()
  })

  it('hides the whole export card from a non-owner', async () => {
    await renderPage(memberSettings)
    expect(screen.queryByRole('heading', { name: 'Data export' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Request export' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Download archive' })).toBeNull()
  })

  it('explains an unconfigured deployment instead of offering the button', async () => {
    await renderPage({
      ...settingsSummary,
      exports: {
        availability: {
          available: false,
          reason: 'Set WORKSPACE_EXPORTS_ENABLED to enable.'
        },
        exports: []
      }
    })
    expect(screen.queryByRole('button', { name: 'Request export' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Data export' }))
    screen.getByText('Set WORKSPACE_EXPORTS_ENABLED to enable.')
    screen.getByText('No exports yet')
  })

  it('requests an export through the port', async () => {
    const requestExport = vi.fn<RequestWorkspaceExport>().mockResolvedValue({
      id: 'exp_2',
      status: 'pending',
      requestedAt: '2026-05-16T08:00:00.000Z',
      completedAt: null,
      expiresAt: null,
      sizeBytes: null,
      failureReason: null
    })
    await renderWithRouter(
      <WorkspaceSettingsPage
        workspaceSlug="starter-lab"
        data={settingsSummary}
        ports={{ requestExport }}
      />,
      { path: '/workspaces/starter-lab/settings', destinations: ['/sign-in'] }
    )
    await screen.findByRole('heading', { name: 'Workspace settings' })
    fireEvent.click(screen.getByRole('tab', { name: 'Data export' }))
    fireEvent.click(screen.getByRole('button', { name: 'Request export' }))
    await waitFor(() =>
      expect(requestExport).toHaveBeenCalledWith({
        data: { workspaceSlug: 'starter-lab' }
      })
    )
  })
})
// #endregion feature:workspace-exports
