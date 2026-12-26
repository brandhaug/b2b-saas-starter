import { type ConversationHistory } from '@/lib/server/assistant-conversations'
import { type PersistentAssistant } from './workspace-assistant-conversations'
import { m } from '@b2b-saas-starter/i18n/messages'
import { deferred } from '@/test/deferred'
import { WebhookDeliveryId, WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import { useLocation, useNavigate } from '@tanstack/react-router'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { WorkspaceAssistantPage } from './workspace-assistant-page'
import { type AssistantInvestigationPorts } from './workspace-assistant-investigation'
import { type WebhookInvestigationTask } from '@b2b-saas-starter/capabilities/developer-platform/webhook-investigation-tasks'

function task(
  overrides: Partial<WebhookInvestigationTask> = {}
): WebhookInvestigationTask {
  return {
    id: 'task_1',
    sourceDeliveryId: WebhookDeliveryId.make('whd_failed'),
    requestedBy: 'usr_demo',
    question: 'Investigate this delivery',
    status: 'proposed',
    diagnosis: 'receiver_unavailable',
    evidence: {
      endpointId: WebhookEndpointId.make('ep_1'),
      endpointUrl: 'https://example.test/hook',
      eventType: 'invoice.created',
      deliveryStatus: 'dead_lettered',
      lastResponseStatus: 503,
      attempts: [
        {
          id: 'attempt_1',
          attemptedAt: '2026-09-12T10:00:00Z',
          responseStatus: 503,
          status: 'failed'
        }
      ]
    },
    replayDeliveryId: null,
    outcome: null,
    createdAt: '2026-09-12T10:00:00Z',
    updatedAt: '2026-09-12T10:00:00Z',
    ...overrides
  }
}

function conversation(items: ConversationHistory['items'] = []) {
  const close = vi.fn()
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      readyState = 0
      close = close
    }
  )
  const persistent: PersistentAssistant = {
    actorId: 'usr_demo',
    conversationId: 'c1',
    onSelectConversation: vi.fn(),
    ports: {
      send: vi.fn(),
      create: vi.fn(),
      remove: vi.fn(),
      retry: vi.fn(),
      stop: vi.fn(),
      list: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { items: [], nextCursor: null } }),
      history: vi.fn().mockResolvedValue({
        ok: true,
        value: { items, nextCursor: null, policyRevision: 1 }
      })
    }
  }
  return { persistent, close }
}

async function renderWorkbench(ports: AssistantInvestigationPorts) {
  await renderWithRouter(
    <WorkspaceAssistantPage
      workspaceSlug="starter-lab"
      investigation={ports}
      data={{ configured: false, viewer: { role: 'owner' }, unreadCount: 0 }}
    />,
    { path: '/workspaces/starter-lab/assistant' }
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('WorkspaceAssistantInvestigation', () => {
  it('does not attach another delivery task when opening a new investigation', async () => {
    const { persistent } = conversation()
    const send = vi.mocked(persistent.ports.send).mockResolvedValue({
      ok: false,
      reason: 'provider',
      message: 'Try later',
      retryAfterSeconds: null
    })
    const get = vi.fn().mockResolvedValue(task())
    await renderWithRouter(
      <WorkspaceAssistantPage
        workspaceSlug="starter-lab"
        data={{ configured: true, unreadCount: 0, viewer: { role: 'owner' } }}
        persistent={persistent}
        selectedDeliveryId={WebhookDeliveryId.make('whd_new')}
        investigation={{
          tasks: [task()],
          get,
          create: vi.fn(),
          approve: vi.fn(),
          cancel: vi.fn()
        }}
      />,
      { path: '/workspaces/starter-lab/assistant' }
    )
    expect(screen.queryByRole('button', { name: 'Approve replay' })).toBeNull()
    await screen.findByText(m.assistant_question_empty())
    expect(get).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Your question'), {
      target: { value: 'Investigate this delivery' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByText('Try later')
    expect(send).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'starter-lab',
        conversationId: 'c1',
        question: 'Investigate this delivery',
        idempotencyKey: expect.any(String)
      }
    })
  })

  it('creates a proposal and approves it while preserving pending outcome', async () => {
    const create = vi.fn().mockResolvedValue(task())
    const approve = vi.fn().mockResolvedValue(
      task({
        status: 'approved',
        outcome: 'pending',
        replayDeliveryId: WebhookDeliveryId.make('replay_1')
      })
    )
    const ports = {
      tasks: [],
      create,
      approve,
      cancel: vi.fn()
    } satisfies AssistantInvestigationPorts
    await renderWorkbench(ports)
    fireEvent.change(screen.getByLabelText('Delivery ID'), {
      target: { value: WebhookDeliveryId.make('whd_failed') }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Investigate delivery' }))
    await waitFor(() => screen.getByRole('button', { name: /invoice.created/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Approve replay' }))
    await waitFor(() => screen.getByText('Replay outcome: pending'))
    expect(approve).toHaveBeenCalledWith({
      data: { workspaceSlug: 'starter-lab', taskId: 'task_1' }
    })
  })

  it('keeps local selection and resets the action after a transport failure', async () => {
    const ports = {
      tasks: [
        task(),
        task({
          id: 'task_2',
          sourceDeliveryId: WebhookDeliveryId.make('whd_two'),
          evidence: { ...task().evidence, eventType: 'customer.updated' }
        })
      ],
      create: vi.fn().mockRejectedValue(new Error('offline')),
      approve: vi.fn(),
      cancel: vi.fn()
    } satisfies AssistantInvestigationPorts
    await renderWorkbench(ports)
    fireEvent.click(screen.getByRole('button', { name: /customer.updated/ }))
    expect(screen.getByText(WebhookDeliveryId.make('whd_two'))).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Delivery ID'), {
      target: { value: 'bad_delivery' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Investigate delivery' }))
    await waitFor(() => screen.getByText('The investigation action failed. Try again.'))
    expect(
      screen
        .getByRole('button', { name: /customer.updated/ })
        .getAttribute('aria-pressed')
    ).toBe('true')
    screen.getByText('whd_two')
    expect(screen.getByRole('button', { name: 'Investigate delivery' })).toHaveProperty(
      'disabled',
      false
    )
  })
})

function UrlWorkbench({
  ports,
  persistent
}: {
  readonly ports: AssistantInvestigationPorts
  readonly persistent?: PersistentAssistant
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const search = new URLSearchParams(location.searchStr)
  return (
    <WorkspaceAssistantPage
      workspaceSlug="starter-lab"
      investigation={ports}
      data={{ configured: true, viewer: { role: 'owner' }, unreadCount: 0 }}
      persistent={persistent}
      selectedDeliveryId={search.get('deliveryId') ?? undefined}
      selectedTaskId={search.get('taskId') ?? undefined}
      onSelectTask={(taskId) =>
        void navigate({
          to: '/workspaces/$workspaceSlug/assistant',
          params: { workspaceSlug: 'starter-lab' },
          search: { taskId, deliveryId: search.get('deliveryId') ?? undefined }
        })
      }
    />
  )
}

describe('saved investigations', () => {
  it('polls a restored pending replay until delivered, then stops', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const pending = task({
      status: 'approved',
      replayDeliveryId: WebhookDeliveryId.make('replay_1'),
      outcome: 'pending'
    })
    const get = vi
      .fn()
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(task({ ...pending, outcome: 'delivered' }))
    await renderWorkbench({
      tasks: [pending],
      get,
      create: vi.fn(),
      approve: vi.fn(),
      cancel: vi.fn()
    })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    screen.getByText('Replay outcome: pending')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    await waitFor(() => screen.getByText('Replay outcome: delivered'))
    expect(screen.queryByRole('button', { name: 'Retry replay' })).toBeNull()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })
    expect(get).toHaveBeenCalledTimes(2)
    get.mockRejectedValueOnce(new Error('offline'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh task' }))
    await screen.findByRole('alert')
    screen.getByText('Replay outcome: delivered')
    expect(screen.queryByRole('button', { name: 'Retry replay' })).toBeNull()
  })

  it('keeps saved tasks and retries a failed list refresh without leaking diagnostics', async () => {
    const list = vi
      .fn()
      .mockRejectedValueOnce(new Error('private'))
      .mockResolvedValue([task({ question: 'Updated task' })])
    await renderWorkbench({
      tasks: [task()],
      list,
      create: vi.fn(),
      approve: vi.fn(),
      cancel: vi.fn()
    })
    await screen.findByText('Could not refresh investigations.')
    expect(screen.queryByText('private')).toBeNull()
    screen.getByText('Investigate this delivery')
    fireEvent.click(screen.getByText('Try again'))
    await screen.findByText('Updated task')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows refresh failures and can retry a read without approving again', async () => {
    const get = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(task())
    const approve = vi.fn()
    await renderWorkbench({
      tasks: [task()],
      get,
      create: vi.fn(),
      approve,
      cancel: vi.fn()
    })
    await waitFor(() => screen.getByRole('alert'))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh task' }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(approve).not.toHaveBeenCalled()
  })

  it('recovers committed approval after queue failure and retries the saved task', async () => {
    const approved = task({
      status: 'approved',
      replayDeliveryId: WebhookDeliveryId.make('replay_task_1'),
      outcome: 'unavailable'
    })
    const get = vi.fn().mockResolvedValueOnce(task()).mockResolvedValue(approved)
    const approve = vi
      .fn()
      .mockRejectedValueOnce(new Error('queue unavailable'))
      .mockResolvedValue(approved)
    await renderWorkbench({
      tasks: [task()],
      get,
      create: vi.fn(),
      approve,
      cancel: vi.fn()
    })
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button', { name: 'Approve replay' }))
    await waitFor(() => screen.getByText('Replay outcome: unavailable'))
    screen.getByText('replay_task_1')
    expect(screen.queryByRole('button', { name: 'Approve replay' })).toBeNull()
    const retry = screen.getByRole('button', { name: 'Retry replay' })
    expect(retry).toHaveProperty('disabled', false)
    fireEvent.click(retry)
    await waitFor(() => expect(approve).toHaveBeenCalledTimes(2))
    expect(approve).toHaveBeenLastCalledWith({
      data: { workspaceSlug: 'starter-lab', taskId: 'task_1' }
    })
  })

  it('uses URL selection on back and forward and ignores an out-of-order task read', async () => {
    const first = deferred<WebhookInvestigationTask>()
    const second = task({
      id: 'task_2',
      sourceDeliveryId: WebhookDeliveryId.make('whd_two'),
      question: 'Second task',
      evidence: { ...task().evidence, eventType: 'customer.updated' }
    })
    const get = vi
      .fn()
      .mockImplementation(({ data }: { data: { taskId: string } }) =>
        data.taskId === 'task_1' ? first.promise : Promise.resolve(second)
      )
    const ports = {
      tasks: [task(), second],
      get,
      create: vi.fn(),
      approve: vi.fn(),
      cancel: vi.fn()
    }
    const { router } = await renderWithRouter(<UrlWorkbench ports={ports} />, {
      path: '/workspaces/starter-lab/assistant',
      initialEntry:
        '/workspaces/starter-lab/assistant?taskId=task_1&deliveryId=whd_failed'
    })
    fireEvent.click(screen.getByRole('button', { name: /customer.updated/ }))
    await waitFor(() => expect(router.state.location.searchStr).toContain('task_2'))
    await act(async () => {
      first.resolve(task())
    })
    expect(screen.getByLabelText('Delivery ID')).toHaveProperty('value', 'whd_two')
    expect(
      within(screen.getByRole('region', { name: 'Webhook investigation' })).getByText(
        WebhookDeliveryId.make('whd_two')
      )
    ).toBeTruthy()
    await act(async () => {
      router.history.back()
    })
    await waitFor(() =>
      within(screen.getByRole('region', { name: 'Webhook investigation' })).getByText(
        WebhookDeliveryId.make('whd_failed')
      )
    )
    expect(screen.getByLabelText('Delivery ID')).toHaveProperty('value', 'whd_failed')
    await act(async () => {
      router.history.forward()
    })
    await waitFor(() =>
      within(screen.getByRole('region', { name: 'Webhook investigation' })).getByText(
        WebhookDeliveryId.make('whd_two')
      )
    )
    expect(screen.getByLabelText('Delivery ID')).toHaveProperty('value', 'whd_two')
  })

  it('preserves a draft and observer while making a created task available to history', async () => {
    const ports = {
      tasks: [],
      create: vi.fn().mockResolvedValue(task()),
      approve: vi.fn(),
      cancel: vi.fn()
    }
    const { persistent, close } = conversation([
      {
        question: {
          id: 'q',
          text: 'Earlier question',
          createdAt: '2026-10-30T00:00:00.000Z',
          taskId: 'task_1'
        },
        attempts: []
      }
    ])
    const { router } = await renderWithRouter(
      <UrlWorkbench ports={ports} persistent={persistent} />,
      { path: '/workspaces/starter-lab/assistant' }
    )
    await screen.findByText('Earlier question')
    fireEvent.change(screen.getByLabelText('Your question'), {
      target: { value: 'Draft' }
    })
    fireEvent.change(screen.getByLabelText('Delivery ID'), {
      target: { value: 'whd_failed' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Investigate delivery' }))
    await waitFor(() => expect(router.state.location.searchStr).toContain('task_1'))
    await screen.findByRole('button', { name: 'Task context · task_1' })
    expect(screen.getByLabelText('Your question')).toHaveProperty('value', 'Draft')
    expect(close).not.toHaveBeenCalled()
    expect(persistent.ports.history).toHaveBeenCalledTimes(1)
  })

  it('persists the request and selects the created task in the URL', async () => {
    const create = vi
      .fn()
      .mockResolvedValue(task({ question: 'Why did billing stop?' }))
    const ports = { tasks: [], create, approve: vi.fn(), cancel: vi.fn() }
    const { router } = await renderWithRouter(<UrlWorkbench ports={ports} />, {
      path: '/workspaces/starter-lab/assistant'
    })
    fireEvent.change(screen.getByLabelText('Delivery ID'), {
      target: { value: WebhookDeliveryId.make('whd_failed') }
    })
    fireEvent.change(screen.getByLabelText('Investigation request'), {
      target: { value: 'Why did billing stop?' }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Investigate delivery' }))
    await waitFor(() => expect(router.state.location.searchStr).toContain('task_1'))
    expect(create).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'starter-lab',
        deliveryId: WebhookDeliveryId.make('whd_failed'),
        question: 'Why did billing stop?'
      }
    })
    screen.getByText('Why did billing stop?')
  })

  it('requires explicit replay permission and explains disabled approval', async () => {
    const approve = vi.fn()
    await renderWithRouter(
      <WorkspaceAssistantPage
        data={{ configured: false, viewer: { role: 'member' }, unreadCount: 0 }}
        workspaceSlug="starter-lab"
        investigation={{ tasks: [task()], create: vi.fn(), approve, cancel: vi.fn() }}
      />
    )
    expect(screen.getByRole('button', { name: 'Approve replay' })).toHaveProperty(
      'disabled',
      true
    )
    screen.getByText(/permission/i)
    fireEvent.click(screen.getByRole('button', { name: 'Approve replay' }))
    expect(approve).not.toHaveBeenCalled()
  })
})
