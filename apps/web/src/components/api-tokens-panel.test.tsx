import { deferred } from '@/test/deferred'
import { ApiTokenId } from '@b2b-saas-starter/db/ids'
import { type ApiToken } from '@b2b-saas-starter/capabilities/developer-platform/api-token-registry'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { ApiTokensPanel, type RevokeApiToken } from './api-tokens-panel'
import { type CreateApiToken } from './api-token-form'
import { renderWithRouter } from '@/test/router-harness'

const token: ApiToken = {
  id: ApiTokenId.make('tok_ci'),
  name: 'CI token',
  prefix: 'bsk_live_abcdefgh',
  scopes: ['read'],
  lastUsedAt: null,
  expiresAt: null,
  replacedByTokenId: null,
  createdAt: '2026-05-16T09:00:00.000Z'
}

const pagedTokens = Array.from({ length: 21 }, (_, index) => ({
  ...token,
  id: ApiTokenId.make(`tok_${index}`),
  name: `Token ${String(index).padStart(2, '0')}`,
  createdAt: `2026-05-${String(index + 1).padStart(2, '0')}T09:00:00.000Z`
}))

const revokeToken = vi.fn<RevokeApiToken>()
const createToken = vi.fn<CreateApiToken>()

function renderPanel(input: {
  readonly role: 'owner' | 'member'
  readonly tokens?: ReadonlyArray<ApiToken>
  readonly creation?: 'visible' | 'hidden'
  readonly initialEntry?: string
}) {
  return renderWithRouter(
    <ApiTokensPanel
      workspaceSlug="starter-lab"
      tokens={input.tokens ?? [token]}
      viewer={{ role: input.role }}
      revokeToken={revokeToken}
      createToken={createToken}
      {...(input.creation === undefined ? {} : { creation: input.creation })}
    />,
    input.initialEntry === undefined ? undefined : { initialEntry: input.initialEntry }
  )
}

describe('ApiTokensPanel', () => {
  beforeEach(() => {
    revokeToken.mockReset()
    revokeToken.mockResolvedValue(true)
    createToken.mockReset()
  })

  it('restores replacement selection from the URL', async () => {
    await renderPanel({ role: 'owner', initialEntry: '/?record=tok_ci' })
    expect(screen.getByRole('form', { name: 'Replace CI token' })).not.toBeNull()
  })

  it('disables other row menus while revocation is pending', async () => {
    const pending = deferred<boolean>()
    revokeToken.mockReturnValue(pending.promise)
    await renderPanel({
      role: 'owner',
      tokens: [
        token,
        { ...token, id: ApiTokenId.make('tok_other'), name: 'Other token' }
      ]
    })
    fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revoke' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }))
    await waitFor(() =>
      expect(
        screen
          .getByRole('button', { name: 'More actions for Other token' })
          .hasAttribute('disabled')
      ).toBe(true)
    )
    pending.resolve(true)
  })

  it('offers the create form and the revoke control to a role that holds both', async () => {
    await renderPanel({ role: 'owner' })
    fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
    expect(screen.getByRole('menuitem', { name: 'Revoke' })).not.toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Replace' })).not.toBeNull()
    expect(screen.queryByText('Your role cannot mint tokens.')).toBeNull()
    expect(screen.queryByText('Your role cannot revoke tokens.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Create a token' }))
    expect(screen.getByLabelText('Token name')).not.toBeNull()
  })

  it('keeps revoke but removes mint and replacement controls in recovery mode', async () => {
    await renderPanel({
      role: 'owner',
      creation: 'hidden',
      initialEntry: '/?record=tok_ci'
    })
    expect(screen.queryByRole('button', { name: 'Create a token' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Replace CI token' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
    expect(screen.getByRole('menuitem', { name: 'Revoke' })).not.toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Replace' })).toBeNull()
  })

  it('replaces each control with its reason for a role that holds neither', async () => {
    await renderPanel({ role: 'member' })
    expect(screen.getByText('Your role cannot mint tokens.')).not.toBeNull()
    expect(screen.getByText('Your role cannot revoke tokens.')).not.toBeNull()
    expect(screen.queryByLabelText('Token name')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
    expect(screen.getByRole('menu')).not.toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Revoke' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Replace' })).toBeNull()
  })

  it.each(['deploy', 'release'])(
    'filters tokens by name or prefix with %s',
    async (query) => {
      await renderPanel({
        role: 'owner',
        tokens: [
          token,
          {
            ...token,
            id: ApiTokenId.make('tok_deploy'),
            name: 'Deploy token',
            prefix: 'bsk_test_release'
          }
        ]
      })
      fireEvent.change(screen.getByRole('textbox', { name: 'Search tokens' }), {
        target: { value: query }
      })
      expect(screen.getByText('Deploy token')).not.toBeNull()
      expect(screen.queryByText('CI token')).toBeNull()
    }
  )

  it('reads a status table view from the URL', async () => {
    const tableViews = encodeURIComponent(
      JSON.stringify({
        'api-tokens': JSON.stringify({
          match: 'all',
          filters: [{ field: 'status', operator: 'is', value: 'expired' }],
          sorts: []
        })
      })
    )
    await renderPanel({
      role: 'owner',
      initialEntry: `/?tableViews=${tableViews}`,
      tokens: [
        token,
        {
          ...token,
          id: ApiTokenId.make('tok_expired'),
          name: 'Expired token',
          expiresAt: '2000-01-01T00:00:00.000Z'
        }
      ]
    })
    expect(screen.getByText('Expired token')).not.toBeNull()
    expect(screen.queryByText('CI token')).toBeNull()
  })

  it('pages through URL state and clamps an out-of-range page', async () => {
    const { router } = await renderPanel({
      role: 'owner',
      tokens: pagedTokens,
      initialEntry: '/?page=99'
    })
    expect(screen.getByText('Token 20')).not.toBeNull()
    expect(screen.queryByText('Token 00')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
    await waitFor(() => {
      expect(router.state.location.search.page).toBeUndefined()
    })
    expect(screen.getByText('Token 00')).not.toBeNull()
  })

  it('clears this list without clearing another saved view', async () => {
    const other = JSON.stringify({
      match: 'all',
      filters: [{ field: 'name', operator: 'contains', value: 'keep' }],
      sorts: []
    })
    const tableViews = encodeURIComponent(
      JSON.stringify({
        other,
        'api-tokens': JSON.stringify({
          match: 'all',
          filters: [{ field: 'status', operator: 'is', value: 'expired' }],
          sorts: []
        })
      })
    )
    const { router } = await renderPanel({
      role: 'owner',
      initialEntry: `/?query=missing&page=3&record=keep&tableViews=${tableViews}`
    })
    fireEvent.click(
      screen
        .getAllByRole('button', { name: 'Clear all' })
        .find((button) => button.closest('[data-slot="empty"]'))!
    )
    await waitFor(() => expect(screen.getByText('CI token')).not.toBeNull())
    expect(router.state.location.search.query).toBeUndefined()
    expect(router.state.location.search.page).toBeUndefined()
    expect(router.state.location.search.record).toBe('keep')
    expect(router.state.location.search.tableViews).toBe(JSON.stringify({ other }))
  })

  it('sorts before pagination and resets the page when searching', async () => {
    const tableViews = encodeURIComponent(
      JSON.stringify({
        'api-tokens': JSON.stringify({
          match: 'all',
          filters: [],
          sorts: [{ field: 'name', direction: 'desc' }]
        })
      })
    )
    const { router } = await renderPanel({
      role: 'owner',
      tokens: pagedTokens,
      initialEntry: `/?page=2&tableViews=${tableViews}`
    })
    expect(screen.getByText('Token 00')).not.toBeNull()
    expect(screen.queryByText('Token 20')).toBeNull()
    const savedViews = router.state.location.search.tableViews
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tokens' }), {
      target: { value: '20' }
    })
    await waitFor(() => expect(router.state.location.search.page).toBeUndefined())
    expect(screen.getByText('Token 20')).not.toBeNull()
    expect(router.state.location.search.tableViews).toEqual(savedViews)
  })

  it('resets the page when changing a status filter', async () => {
    const { router } = await renderPanel({
      role: 'owner',
      tokens: pagedTokens,
      initialEntry: '/?page=2'
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Status' })[0]!)
    fireEvent.click(screen.getByRole('radio', { name: 'Active' }))
    await waitFor(() => expect(router.state.location.search.page).toBeUndefined())
    expect(screen.getByText('Token 00')).not.toBeNull()
    expect(screen.queryByText('Token 20')).toBeNull()
  })

  it('finds never-used tokens independently of active, expired, and replaced status', async () => {
    const tableViews = encodeURIComponent(
      JSON.stringify({
        'api-tokens': JSON.stringify({
          match: 'all',
          filters: [{ field: 'lastUsedAt', operator: 'isEmpty', value: '' }],
          sorts: []
        })
      })
    )
    await renderPanel({
      role: 'owner',
      initialEntry: `/?tableViews=${tableViews}`,
      tokens: [
        token,
        {
          ...token,
          id: ApiTokenId.make('expired'),
          name: 'Expired unused',
          expiresAt: '2000-01-01T00:00:00.000Z'
        },
        {
          ...token,
          id: ApiTokenId.make('replaced'),
          name: 'Replaced unused',
          replacedByTokenId: ApiTokenId.make('replacement')
        },
        {
          ...token,
          id: ApiTokenId.make('used'),
          name: 'Used token',
          lastUsedAt: token.createdAt
        }
      ]
    })
    expect(screen.getByText('CI token')).not.toBeNull()
    expect(screen.getByText('Expired unused')).not.toBeNull()
    expect(screen.getByText('Replaced unused')).not.toBeNull()
    expect(screen.queryByText('Used token')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Status' })[0]!)
    expect(screen.queryByRole('radio', { name: 'Unused' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Active' }))
    await waitFor(() => expect(screen.queryByText('Expired unused')).toBeNull())
    expect(screen.queryByText('Replaced unused')).toBeNull()
    expect(screen.getByText('CI token')).not.toBeNull()
  })

  it('revokes on the second click and reports a failure once', async () => {
    revokeToken.mockRejectedValue(new Error('Token already revoked'))
    await renderPanel({ role: 'owner' })
    fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Revoke' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }))
    await waitFor(() => {
      expect(screen.getByText('Failed to revoke token')).not.toBeNull()
    })
    expect(revokeToken).toHaveBeenCalledWith({
      data: { workspaceSlug: 'starter-lab', tokenId: ApiTokenId.make('tok_ci') }
    })
  })
})

it('shows expired and replaced tokens without offering another replacement', async () => {
  await renderPanel({
    role: 'owner',
    tokens: [
      {
        ...token,
        expiresAt: '2000-01-01T00:00:00.000Z',
        replacedByTokenId: ApiTokenId.make('tok_new')
      }
    ]
  })
  expect(screen.getByText(/Expired.*Replacement issued/)).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'More actions for CI token' }))
  expect(screen.getByRole('menuitem', { name: 'Revoke' })).not.toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Replace' })).toBeNull()
})
