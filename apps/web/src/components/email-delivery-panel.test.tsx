import { fireEvent, screen, waitFor } from '@testing-library/react'
import { it, expect } from 'vite-plus/test'
import { renderWithRouter } from '@/test/router-harness'
import { type EmailDeliveryRow } from '@/lib/server/email-delivery'
import { EmailDeliveryPanel } from './email-delivery-panel'

const time = '2026-01-01T00:00:00.000Z'
const failed = {
  id: 'render',
  purpose: 'notification',
  recipient: 'user@example.com',
  userId: null,
  workspaceId: null,
  referenceId: null,
  status: 'failed',
  providerMessageId: null,
  lastEventId: null,
  lastEventAt: null,
  acceptedAt: null,
  reason: 'render_failed',
  createdAt: time,
  updatedAt: time,
  retryUntil: time,
  nextAttemptAt: time,
  attemptCount: 1,
  uncertain: false,
  unconfirmed: false,
  resendAllowed: false
} satisfies EmailDeliveryRow

it('distinguishes a template failure from a send with unknown acceptance', async () => {
  await renderWithRouter(
    <EmailDeliveryPanel
      records={[
        failed,
        {
          ...failed,
          id: 'uncertain',
          reason: 'acceptance_unknown',
          uncertain: true,
          status: 'ambiguous',
          unconfirmed: true
        }
      ]}
    />
  )
  expect(
    screen.getByText('The email could not be prepared. It was never sent.')
  ).toBeDefined()
  expect(
    screen.getByText(
      'The email provider did not confirm whether it accepted the message.'
    )
  ).toBeDefined()
})

it.each([
  { label: 'Temporarily delayed', matches: ['delayed', 'temporary'] },
  { label: 'Delivery unconfirmed', matches: ['unconfirmed'] }
])('filters on the displayed status $label', async ({ label, matches }) => {
  await renderWithRouter(
    <EmailDeliveryPanel
      records={[
        { ...failed, status: 'delayed', id: 'delayed', reason: null },
        { ...failed, status: 'temporary_failure', id: 'temporary', reason: null },
        {
          ...failed,
          status: 'delayed',
          id: 'unconfirmed',
          reason: null,
          unconfirmed: true
        }
      ]}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Status' }))
  fireEvent.click(screen.getByRole('radio', { name: label }))
  await waitFor(() =>
    expect(
      screen
        .getAllByText(/^(delayed|temporary|unconfirmed)$/)
        .map((cell) => cell.textContent)
    ).toEqual(matches)
  )
  expect(screen.getAllByText(label, { selector: 'td span' })).toHaveLength(
    matches.length
  )
})

it('clamps a stale saved page after filtering and steps back from the displayed page', async () => {
  const view = {
    pageIndex: 4,
    match: 'all',
    filters: [{ field: 'status', operator: 'is', value: 'failed' }],
    sorts: []
  }
  const tableViews = encodeURIComponent(
    JSON.stringify({ 'email-deliveries': JSON.stringify(view) })
  )
  const records = Array.from({ length: 32 }, (_, index): EmailDeliveryRow => ({
    ...failed,
    id: `delivery-${index}`,
    status: index < 11 ? 'failed' : 'delivered'
  }))
  await renderWithRouter(<EmailDeliveryPanel records={records} />, {
    initialEntry: `/?tableViews=${tableViews}`
  })
  expect(screen.getByText('Page 2 of 2 · 11 rows')).not.toBeNull()
  expect(screen.getByText('delivery-10')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
  await screen.findByText('delivery-0')
  expect(screen.getByText('Page 1 of 2 · 11 rows')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty(
    'disabled',
    true
  )
})
