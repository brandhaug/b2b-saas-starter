import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { deferred } from '@/test/deferred'
import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { act, fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { WorkspaceAssistantConversations } from './workspace-assistant-conversations'
import { type ConversationPorts } from '@/lib/server/assistant-conversations'

const conversation = {
  id: 'conversation_new',
  workspaceId: WorkspaceId.make('workspace_1'),
  createdAt: '2026-10-30T00:00:00Z',
  title: 'New topic',
  activeAttempt: null,
  policyRevision: 1
}

it('recovers an initial directory refusal and retains rows when loading more fails', async () => {
  const ports: ConversationPorts = {
    list: vi
      .fn()
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValueOnce({
        ok: true,
        value: { items: [conversation], nextCursor: 'next' }
      })
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValue({
        ok: true,
        value: {
          items: [{ ...conversation, id: 'older', title: 'Older' }],
          nextCursor: null
        }
      }),
    create: vi.fn(),
    history: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn()
  }
  await renderWithRouter(
    <WorkspaceAssistantConversations
      workspaceSlug="starter-lab"
      configured
      taskIds={[]}
      onSelectTask={vi.fn()}
      persistent={{ ports, onSelectConversation: vi.fn() }}
    />
  )
  await screen.findByRole('alert')
  expect(screen.queryByText('No conversations yet.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByText('New topic')
  fireEvent.click(screen.getByText('More conversations'))
  await screen.findByRole('alert')
  screen.getByText('New topic')
  fireEvent.click(screen.getByText('More conversations'))
  await screen.findByText('Older')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('excludes simultaneous creates and ignores completion after leaving the directory', async () => {
  const completion = deferred<Awaited<ReturnType<ConversationPorts['create']>>>()
  const entered = deferred<undefined>()
  const create = vi.fn(() => {
    entered.resolve(undefined)
    return completion.promise
  })
  const select = vi.fn()
  const ports: ConversationPorts = {
    list: vi
      .fn()
      .mockResolvedValue({ ok: true, value: { items: [], nextCursor: null } }),
    create,
    history: vi.fn(),
    send: vi.fn(),
    retry: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn()
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = await renderWithRouter(
    <QueryClientProvider client={client}>
      <WorkspaceAssistantConversations
        workspaceSlug="starter-lab"
        configured
        taskIds={[]}
        onSelectTask={vi.fn()}
        persistent={{ ports, onSelectConversation: select }}
      />
    </QueryClientProvider>
  )
  const settled = deferred<undefined>()
  const unsubscribe = client.getMutationCache().subscribe((event) => {
    if (event.type === 'updated' && event.mutation.state.status === 'success') {
      settled.resolve(undefined)
    }
  })
  const button = screen.getByRole('button', { name: 'New conversation' })
  act(() => {
    fireEvent.click(button)
    fireEvent.click(button)
  })
  await entered.promise
  expect(create).toHaveBeenCalledTimes(1)
  view.unmount()
  await act(async () => {
    completion.resolve({ ok: true, value: conversation })
    await settled.promise
    unsubscribe()
  })
  expect(select).not.toHaveBeenCalled()
})
