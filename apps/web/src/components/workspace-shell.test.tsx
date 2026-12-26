import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { WorkspaceDirectoryContext } from '@/lib/workspace-directory'
import { WorkspaceSwitcher } from './workspace-switcher'
import { authClientDouble } from '@/test/fake-auth-client'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { WorkspaceShell, type StopImpersonating } from './workspace-shell'
import { PreviewProvider } from '@/components/preview-provider'
import { noWorkspaceFrame } from '@/lib/workspace-frame'

// The identity line reads the live Better Auth client, whose session hook
// fetches a relative URL no jsdom test can answer — the shared double's
// `useSession` answers the pre-hydration shape the shell must render anyway.
// The sign-out endpoint is the shell's own server call, read straight off
// the client module.

const signOut = authClientDouble.signOut
const stopImpersonating = vi.fn<StopImpersonating>()

/** What a gated route's `beforeLoad` puts on the context: the projected session. */
function sessionContext(impersonatedBy: string | null) {
  return {
    session: {
      user: {
        id: 'usr_dev',
        name: 'Product Engineer',
        email: 'engineer@example.com',
        emailVerified: true,
        role: 'user',
        twoFactorEnabled: false
      },
      impersonatedBy
    }
  }
}

async function renderShell(props?: {
  readonly workspaceSlug?: string | null
  /** The frame's unread count; `null` stands for a surface without a feed. */
  readonly unreadCount?: number | null
  /** The viewer's role; defaults to a member. */
  readonly role?: 'owner' | 'admin' | 'member'
  /** The Better Auth system role of the signed-in user. */
  readonly systemRole?: string | null
  /** The route context the shell is rendered under; gated routes carry `session`. */
  readonly routeContext?: Record<string, unknown>
  /** Router-level context the shell reads back — the remembered workspace. */
  readonly routerContext?: Record<string, unknown>
}) {
  return renderWithRouter(
    <WorkspaceShell
      stopImpersonating={stopImpersonating}
      workspaceSlug={
        props?.workspaceSlug === undefined ? 'starter-lab' : props.workspaceSlug
      }
      frame={
        props?.workspaceSlug === null
          ? noWorkspaceFrame
          : {
              viewer: { role: props?.role ?? 'member' },
              unreadCount: props?.unreadCount === undefined ? 0 : props.unreadCount
            }
      }
      {...(props?.systemRole === undefined ? {} : { systemRole: props.systemRole })}
    >
      <p>Dashboard content</p>
    </WorkspaceShell>,
    renderOptions(props?.routeContext, props?.routerContext)
  )
}

function renderOptions(
  routeContext: Record<string, unknown> | undefined,
  routerContext: Record<string, unknown> | undefined
) {
  return {
    path: '/workspaces/starter-lab',
    destinations: ['/sign-in', '/admin'],
    routeContext: routeContext ?? {},
    routerContext: routerContext ?? {}
  }
}

describe('WorkspaceShell', () => {
  beforeEach(() => {
    signOut.mockReset()
    stopImpersonating.mockReset()
    stopImpersonating.mockResolvedValue(undefined)
  })

  it('keeps preview navigation public and leaves the signed-in workspace memory alone', async () => {
    const remembered = { slug: 'private-workspace', name: 'Private workspace' }
    const { router } = await renderWithRouter(
      <PreviewProvider workspace={{ slug: 'starter-lab', name: 'Starter Lab' }}>
        <WorkspaceShell
          workspaceSlug="starter-lab"
          frame={{ viewer: { role: 'owner' }, unreadCount: 2 }}
        >
          <p>Preview content</p>
        </WorkspaceShell>
      </PreviewProvider>,
      {
        path: '/demo',
        destinations: ['/demo/members', '/sign-in'],
        routerContext: { lastWorkspace: remembered },
        routeContext: sessionContext('usr_admin')
      }
    )
    expect(screen.queryByRole('button', { name: 'Open user menu' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop impersonating' })).toBeNull()
    expect(router.options.context.lastWorkspace).toEqual(remembered)
    const members = screen.getByRole('link', { name: /^Members$/ })
    expect(members.getAttribute('href')).toBe('/demo/members')
    fireEvent.click(members)
    await waitFor(() => expect(router.state.location.pathname).toBe('/demo/members'))
  })

  it('shows no impersonation banner for an ordinary session or a public page', async () => {
    const { unmount } = await renderShell({ routeContext: sessionContext(null) })
    expect(screen.queryByRole('button', { name: 'Stop impersonating' })).toBeNull()
    unmount()
    await renderShell()
    expect(screen.queryByRole('button', { name: 'Stop impersonating' })).toBeNull()
  })

  it('shows who is impersonated on an impersonation session, and Stop returns to /admin', async () => {
    // The banner reads the route's `session` context (what `requireSession`
    // puts there), so the test renders under a route carrying one.
    const { router } = await renderShell({ routeContext: sessionContext('usr_admin') })
    const banner = screen
      .getAllByRole('status')
      .find((status) => status.textContent.includes('Product Engineer'))
    expect(banner?.textContent).toContain('Product Engineer')
    expect(banner?.textContent).toContain('engineer@example.com')
    fireEvent.click(screen.getByRole('button', { name: 'Stop impersonating' }))
    await waitFor(() => expect(stopImpersonating).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'))
  })

  it('keeps the workspace and shows a safe error when sign-out is refused', async () => {
    signOut.mockResolvedValue({ data: null, error: { message: 'private diagnostic' } })
    const { router } = await renderShell()
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }))
    fireEvent.click(screen.getByText('Sign out'))
    await screen.findByText('Sign-out failed')
    expect(screen.queryByText('private diagnostic')).toBeNull()
    expect(router.state.location.pathname).toBe('/workspaces/starter-lab')
    expect(router.options.context.lastWorkspace).toEqual({
      slug: 'starter-lab',
      name: 'starter-lab'
    })
  })

  it('marks only the current workspace and lets the user return to its overview', async () => {
    const { router } = await renderWithRouter(
      <WorkspaceDirectoryContext
        value={['starter-lab', 'another'].map((slug) => ({
          workspace: {
            id: WorkspaceId.make(slug),
            slug,
            name: slug,
            planId: 'starter'
          },
          memberCount: 1,
          notificationCount: 0
        }))}
      >
        <WorkspaceSwitcher workspaceSlug="starter-lab" />
      </WorkspaceDirectoryContext>,
      {
        path: '/workspaces/starter-lab/settings',
        destinations: ['/workspaces/$workspaceSlug']
      }
    )
    fireEvent.click(screen.getByRole('button', { name: 'Switch workspace' }))
    const current = await screen.findByRole('menuitem', {
      name: 'starter-lab',
      current: true
    })
    expect(
      screen.getByRole('menuitem', { name: 'another', current: false })
    ).toBeTruthy()
    fireEvent.click(current)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/workspaces/starter-lab')
    )
  })

  it('renders the user menu with sign out, and signs out through the port', async () => {
    const { router } = await renderShell()
    signOut.mockResolvedValue({ data: { success: true }, error: null })
    // The visit is remembered before it is forgotten.
    await waitFor(() =>
      expect(router.options.context.lastWorkspace).toEqual({
        slug: 'starter-lab',
        name: 'starter-lab'
      })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open user menu' }))
    screen.getByText('Sign out')
    fireEvent.click(screen.getByText('Sign out'))
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
    // Where the user ended up, read off the real router, rather than whether a
    // `navigate` double was called with the right argument.
    await waitFor(() => expect(router.state.location.pathname).toBe('/sign-in'))
    // Session memory does not outlive the session that earned it.
    await waitFor(() => expect(router.options.context.lastWorkspace).toBeNull())
  })

  it('shows the System admin link only to a system admin', async () => {
    // Every other role meets a 404 behind /admin, so the link is a dead end
    // for them — presentation mirrors the route's `requireAdmin` gate.
    await renderShell({ systemRole: 'user' })
    expect(screen.queryByRole('link', { name: 'System admin' })).toBeNull()
    await renderShell()
    expect(screen.queryByRole('link', { name: 'System admin' })).toBeNull()
  })

  it('groups the nav Workspace, then Developer, then You — never inherited', async () => {
    // Owner: both Developer rows are permission-gated, and the group's label
    // only prints when one of its rows survives the filter.
    await renderShell({ role: 'owner', systemRole: 'admin' })
    const workspaceLabel = screen.getByText('Workspace')
    const developerLabel = screen.getByText('Developer')
    const youLabel = screen.getByText('You')
    // The old bug appended Account and System admin after the group loop,
    // under whatever label printed last. Now they follow their own.
    expect(
      workspaceLabel.compareDocumentPosition(developerLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      developerLabel.compareDocumentPosition(youLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    for (const link of [
      screen.getByRole('link', { name: 'Account' }),
      screen.getByRole('link', { name: 'System admin' })
    ]) {
      expect(
        youLabel.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
    expect(screen.getByText('Administration')).toBeTruthy()
  })

  it('keeps the sidebar column but not its workspace rows when no workspace is in play', async () => {
    await renderShell({ workspaceSlug: null, systemRole: 'admin' })
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull()
    // The degenerate column stays honest: the picker's doorway stands in for
    // the switcher, the user rows render under their own label.
    screen.getByRole('link', { name: 'Choose a workspace…' })
    screen.getByText('You')
    screen.getByRole('link', { name: 'Account' })
    screen.getByRole('link', { name: 'System admin' })
  })

  it('anchors a system surface to the last visited workspace', async () => {
    await renderShell({
      workspaceSlug: null,
      systemRole: 'admin',
      routerContext: {
        lastWorkspace: { slug: 'starter-lab', name: 'Starter Lab' }
      }
    })
    const overview = screen.getByRole('link', { name: 'Overview' })
    expect(overview.getAttribute('href')).toBe('/workspaces/starter-lab')
    screen.getByRole('link', { name: 'Settings' })
    // The switcher names the remembered workspace even with no directory in
    // context to look it up in.
    screen.getByText('Starter Lab')
    screen.getByRole('link', { name: 'Account' })
    screen.getByRole('link', { name: 'System admin' })
  })

  it('hides permission-gated entries from a member and shows them to an owner', async () => {
    // Same nav, same page: the gated rows ask `viewerCan` on the shell's one
    // `viewer` prop, not per-page booleans that flicker between routes.
    await renderShell({ role: 'member' })
    expect(screen.queryByRole('link', { name: 'API tokens' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Webhook endpoints' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Audit trail' })).toBeNull()
    screen.getByRole('link', { name: 'Overview' })

    const { unmount } = await renderShell({ role: 'owner' })
    screen.getByRole('link', { name: 'API tokens' })
    screen.getByRole('link', { name: 'Webhook endpoints' })
    screen.getByRole('link', { name: 'Audit trail' })
    unmount()
  })

  it('renders the unread badge as a link to the notifications route', async () => {
    const { unmount } = await renderShell({ unreadCount: 4 })
    const badge = screen.getByRole('link', { name: '4 unread notifications' })
    expect(badge.getAttribute('href')).toBe('/account/notifications')
    screen.getByText('4')
    unmount()
    await renderShell({ unreadCount: null })
    expect(screen.queryByRole('link', { name: /unread notifications/ })).toBeNull()
  })
})
