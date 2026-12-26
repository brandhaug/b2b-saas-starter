import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { WorkspaceAssistantPage } from './workspace-assistant-page'
import {
  type ConversationPorts,
  type ConversationHistory
} from '@/lib/server/assistant-conversations'
import { m } from '@b2b-saas-starter/i18n/messages'
import { renderWithRouter } from '@/test/router-harness'

const createdAt = '2026-10-30T00:00:00.000Z'
const empty: ConversationHistory = { items: [], nextCursor: null, policyRevision: 1 }
function conversation() {
  vi.stubGlobal(
    'WebSocket',
    class extends EventTarget {
      readyState = 0
      close() {
        this.readyState = 3
      }
    }
  )
  let history = empty
  const send = vi
    .fn<ConversationPorts['send']>()
    .mockImplementation(async ({ data }) => {
      const question = {
        id: 'q',
        text: data.question,
        taskId: data.taskId ?? null,
        createdAt
      }
      const attempt = {
        id: 'a',
        questionId: question.id,
        createdAt,
        completedAt: createdAt,
        deadline: Date.parse(createdAt),
        status: 'Completed' as const,
        reason: null,
        omittedExchanges: 0,
        provider: 'workers-ai',
        modelId: 'llama',
        providerRequestId: null,
        inputTokens: null,
        outputTokens: null,
        evidence: null,
        finishReason: null
      }
      history = {
        ...empty,
        items: [
          {
            question,
            attempts: [
              {
                ...attempt,
                text: '## Webhooks\n\n- Two webhooks were updated this week.\n\n[Details](https://example.com/webhooks)'
              }
            ]
          }
        ]
      }
      return { ok: true, value: { question, attempt, joined: false } }
    })
  const ports: ConversationPorts = {
    send,
    list: vi
      .fn()
      .mockResolvedValue({ ok: true, value: { items: [], nextCursor: null } }),
    history: async () => ({ ok: true, value: history }),
    create: vi.fn(),
    stop: vi.fn(),
    remove: vi.fn(),
    retry: vi.fn()
  }
  return {
    ports,
    conversationId: 'c1',
    actorId: 'usr_dev',
    onSelectConversation: vi.fn()
  }
}

async function renderPage(
  persistent?: ReturnType<typeof conversation>,
  selectedTaskId?: string
) {
  await renderWithRouter(
    <WorkspaceAssistantPage
      workspaceSlug="starter-lab"
      data={{
        configured: persistent !== undefined,
        viewer: { role: 'member' },
        unreadCount: 0
      }}
      persistent={persistent}
      selectedTaskId={selectedTaskId}
    />,
    { path: '/workspaces/starter-lab/assistant' }
  )
  if (persistent) {
    await screen.findByText(m.assistant_question_empty())
  }
}
function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}
afterEach(() => {
  vi.unstubAllGlobals()
})
describe('WorkspaceAssistantPage', () => {
  it('hides the form and shows honest copy when no provider is configured', async () => {
    await renderPage()
    screen.getByText(m.assistant_chat_unavailable())
    screen.getByText(m.assistant_unavailable_description())
    expect(
      screen.getByRole('link', { name: m.assistant_setup_docs() }).getAttribute('href')
    ).toBe('/docs/getting-started/optional-providers')
    screen.getByText(m.assistant_example_prompt())
    expect(screen.queryByLabelText('Your question')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask' })).toBeNull()
  })

  it('sends the question and renders the answer with its provider', async () => {
    const persistent = conversation()
    await renderPage(persistent)
    ask('**What changed?**')
    await screen.findByText('Two webhooks were updated this week.')
    expect(persistent.ports.send).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'starter-lab',
        conversationId: 'c1',
        question: '**What changed?**',
        idempotencyKey: expect.any(String)
      }
    })
    screen.getByText('workers-ai · llama')
    screen.getByText('**What changed?**')
    expect(screen.getByRole('heading', { name: 'Webhooks' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Details' }).getAttribute('href')).toBe(
      'https://example.com/webhooks'
    )
  })

  it('clears the pending action after a transport failure', async () => {
    const persistent = conversation()
    vi.mocked(persistent.ports.send).mockRejectedValueOnce(new Error('offline'))
    await renderPage(persistent)
    ask('Hi')
    await screen.findByText(m.assistant_conversations_unavailable())
    expect(screen.getByLabelText('Your question')).toHaveProperty('disabled', false)
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveProperty(
      'disabled',
      false
    )
    ask('Try again')
    await screen.findByText('Two webhooks were updated this week.')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('includes the selected task and renders a provider refusal inline', async () => {
    const persistent = conversation()
    vi.mocked(persistent.ports.send).mockResolvedValueOnce({
      ok: false,
      reason: 'provider',
      message: 'The assistant could not answer right now.',
      retryAfterSeconds: null
    })
    await renderPage(persistent, 'task_selected')
    ask('Explain the evidence')
    await screen.findByText('The assistant could not answer right now.')
    expect(persistent.ports.send).toHaveBeenCalledWith({
      data: {
        workspaceSlug: 'starter-lab',
        conversationId: 'c1',
        question: 'Explain the evidence',
        taskId: 'task_selected',
        idempotencyKey: expect.any(String)
      }
    })
  })
})
