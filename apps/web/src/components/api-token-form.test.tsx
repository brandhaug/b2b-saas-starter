import { ApiTokenId } from '@b2b-saas-starter/db/ids'
import { type RevealedApiToken } from '@/lib/server/api-tokens'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithRouter } from '@/test/router-harness'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { ApiTokenForm, type CreateApiToken } from './api-token-form'

const createdToken: RevealedApiToken = {
  id: ApiTokenId.make('tok_test'),
  name: 'CI token',
  prefix: 'bsk_live_abcdefgh',
  scopes: ['read'],
  lastUsedAt: null,
  expiresAt: null,
  replacedByTokenId: null,
  createdAt: '2026-05-16T09:00:00.000Z',
  token: 'bsk_live_secret_value'
}

const createToken = vi.fn<CreateApiToken>()

function renderForm() {
  return renderWithRouter(
    <ApiTokenForm workspaceSlug="starter-lab" createToken={createToken} />
  )
}

describe('ApiTokenForm', () => {
  beforeEach(() => {
    createToken.mockReset()
    createToken.mockResolvedValue(createdToken)
  })

  it('retries only refresh after a successful token creation', async () => {
    const onCreated = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined)
    await renderWithRouter(
      <ApiTokenForm
        workspaceSlug="starter-lab"
        createToken={createToken}
        onCreated={onCreated}
      />
    )
    fireEvent.change(screen.getByLabelText('Token name'), {
      target: { value: 'CI token' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show API token' }))
    await screen.findByText('bsk_live_secret_value')
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await screen.findByRole('button', { name: 'Create token' })
    expect(screen.getByText('bsk_live_secret_value')).not.toBeNull()
    expect(screen.getByLabelText('Token name')).toHaveProperty('value', '')
    expect(onCreated).toHaveBeenCalledTimes(2)
    expect(createToken).toHaveBeenCalledTimes(1)
  })

  it('shows a validation error for an empty token name', async () => {
    await renderForm()
    const input = screen.getByLabelText('Token name')
    fireEvent.change(input, { target: { value: 'x' } })
    fireEvent.change(input, { target: { value: '' } })
    await screen.findByText('Token name is required')
    expect(createToken).not.toHaveBeenCalled()
  })

  it('shows a validation error when the name exceeds 100 characters', async () => {
    await renderForm()
    fireEvent.change(screen.getByLabelText('Token name'), {
      target: { value: 'a'.repeat(101) }
    })
    await screen.findByText('Token name must be at most 100 characters')
  })

  it('requires at least one scope', async () => {
    await renderForm()
    // "read" is checked by default — uncheck it.
    const [readCheckbox] = screen.getAllByRole('checkbox')
    expect(readCheckbox).toBeDefined()
    fireEvent.click(readCheckbox!)
    await screen.findByText('Pick at least one scope')
  })

  it('submits valid input and reveals the created token once', async () => {
    await renderForm()
    fireEvent.change(screen.getByLabelText('Token name'), {
      target: { value: 'CI token' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }))

    await waitFor(() => expect(createToken).toHaveBeenCalledTimes(1))
    expect(createToken).toHaveBeenCalledWith({
      data: { workspaceSlug: 'starter-lab', name: 'CI token', scopes: ['read'] }
    })
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Show API token' }))
    await screen.findByText('bsk_live_secret_value')
  })

  it('surfaces server errors from the server function', async () => {
    createToken.mockRejectedValueOnce(new Error('nope'))
    await renderForm()
    fireEvent.change(screen.getByLabelText('Token name'), {
      target: { value: 'CI token' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create token' }))
    await screen.findByRole('alert')
    expect(screen.getByRole('alert').textContent).toContain('Failed to create token')
  })
})

it('submits the chosen expiry as UTC', async () => {
  createToken.mockResolvedValue(createdToken)
  await renderForm()
  fireEvent.change(screen.getByLabelText('Token name'), {
    target: { value: 'Expiring' }
  })
  fireEvent.change(screen.getByLabelText('Expiry (UTC, optional)'), {
    target: { value: '2099-01-01T12:30' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Create token' }))
  await waitFor(() =>
    expect(createToken).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'starter-lab',
        name: 'Expiring',
        scopes: ['read'],
        expiresAt: '2099-01-01T12:30:00.000Z'
      }
    })
  )
})
