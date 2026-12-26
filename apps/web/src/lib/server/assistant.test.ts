// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
// oxlint-disable-next-line import/no-unassigned-import -- Binds the seeded D1 the handlers read.
import '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it } from 'vite-plus/test'
import { actor } from '@/test/handler-session'
import { loadAssistantPageHandler } from './assistant.effects'

describe('assistant handlers', () => {
  beforeEach(() => {
    actor.userId = 'usr_demo'
  })

  it('loads the page payload with configured false on an unconfigured deployment', async () => {
    const payload = await loadAssistantPageHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'owner' })
    // The page frame's badge count: the fixture's four unread workspace-wide
    // notices. This page once shipped without it.
    expect(payload.unreadCount).toBe(4)
    // The shim carries no WORKERS_AI_ENABLED / OPENAI_API_KEY, so the honest
    // not-enabled state is exactly what ships.
    expect(payload.configured).toBe(false)
  })

  it('permits member chat while withholding webhook investigations', async () => {
    actor.userId = 'usr_dev'
    const payload = await loadAssistantPageHandler({ workspaceSlug: 'starter-lab' })
    expect(payload.viewer).toEqual({ role: 'member' })
    expect(payload.investigations).toBeNull()
  })
})
