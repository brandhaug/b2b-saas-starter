import { UserId } from '@b2b-saas-starter/db/ids'
import { screen } from '@testing-library/react'
import { it, expect, vi } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { AccountConversationsPanel } from './account-conversations-panel'

it('shows the failed load without claiming the user has no conversations', async () => {
  await renderWithRouter(
    <AccountConversationsPanel
      userId={UserId.make('usr_user')}
      initial={{
        ok: false,
        reason: 'unavailable',
        message: 'Failed to load',
        retryAfterSeconds: null
      }}
      remove={vi.fn()}
      load={vi.fn()}
    />
  )
  expect(screen.getByText('Failed to load')).not.toBeNull()
  expect(screen.queryByText('No conversations yet.')).toBeNull()
})
