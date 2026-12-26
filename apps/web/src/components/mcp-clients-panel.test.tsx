import { fireEvent, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vite-plus/test'
import { deferred } from '@/test/deferred'
import { renderWithRouter } from '@/test/router-harness'
import { McpClientsPanel } from './mcp-clients-panel'

it('blocks revocation of a second connection while the first is pending', async () => {
  const connections = ['Alpha', 'Beta'].map((name) => ({
    id: name,
    client: { name, clientId: name, uri: null },
    workspace: null,
    scopes: ['read'],
    grantedAt: '2026-05-16T08:10:00.000Z'
  }))
  const started = deferred<undefined>()
  const result = deferred<boolean>()
  const revoke = vi.fn(() => {
    started.resolve(undefined)
    return result.promise
  })
  await renderWithRouter(<McpClientsPanel connections={connections} revoke={revoke} />)
  const first = screen.getByRole('button', { name: 'Revoke Alpha' })
  const second = screen.getByRole('button', { name: 'Revoke Beta' })
  fireEvent.click(first)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke access' }))
  await started.promise
  await waitFor(() => expect(first.hasAttribute('disabled')).toBe(true))
  expect(second.hasAttribute('disabled')).toBe(true)
  fireEvent.click(second)
  expect(screen.queryByRole('alertdialog')).toBeNull()
  expect(revoke).toHaveBeenCalledExactlyOnceWith({ data: { connectionId: 'Alpha' } })
  result.resolve(true)
  await waitFor(() => expect(second.hasAttribute('disabled')).toBe(false))
})
