import { PreviewProvider } from './preview-provider'
import { Schema } from 'effect'
import { deferred } from '@/test/deferred'
import { WebhookDeliveryId, WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import { type WebhookDelivery } from '@b2b-saas-starter/capabilities/developer-platform/webhook-delivery-plan'
import { type WebhookEndpoint } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  WebhooksPanel,
  type UpdateWebhookEndpoint,
  type RotateWebhookSecret
} from './webhooks-panel'
import { type ReplayDelivery, type SendTestEvent } from './webhook-deliveries-drawer'
import { renderWithRouter } from '@/test/router-harness'

const decodeTableViews = Schema.decodeUnknownSync(
  Schema.Struct({ webhooks: Schema.fromJsonString(Schema.Json) })
)

const delivery: WebhookDelivery = {
  id: WebhookDeliveryId.make('dlv_1'),
  endpointId: WebhookEndpointId.make('whe_1'),
  eventType: 'api_token.created',
  status: 'delivered',
  attempts: 1,
  lastAttemptAt: '2026-05-16T09:00:00.000Z',
  nextAttemptAt: null,
  responseStatus: 200,
  payload: { hello: 'world' },
  requestHeaders: { 'webhook-id': 'dlv_1' },
  responseBody: '',
  replayedFrom: null
}

const failedDelivery: WebhookDelivery = {
  ...delivery,
  id: WebhookDeliveryId.make('dlv_2'),
  status: 'failed',
  attempts: 3,
  responseStatus: 500,
  responseBody: 'upstream connect error'
}

const endpoint: WebhookEndpoint & {
  readonly deliveries: ReadonlyArray<WebhookDelivery>
} = {
  id: WebhookEndpointId.make('whe_1'),
  url: 'https://example.com/hooks/b2b-starter',
  enabled: true,
  events: ['api_token.created'],
  successRate: 100,
  deliveries: [delivery]
}

const updateEndpoint = vi.fn<UpdateWebhookEndpoint>()
const rotateSecret = vi.fn<RotateWebhookSecret>()
const replayDelivery = vi.fn<ReplayDelivery>()
const sendTestEvent = vi.fn<SendTestEvent>()

function renderPanel(input: {
  readonly role: 'owner' | 'member'
  readonly endpoints?: ReadonlyArray<typeof endpoint>
  readonly initialEntry?: string
}) {
  return renderWithRouter(
    <WebhooksPanel
      workspaceSlug="starter-lab"
      endpoints={input.endpoints ?? [endpoint]}
      viewer={{ role: input.role }}
      updateEndpoint={updateEndpoint}
      rotateSecret={rotateSecret}
      replayDelivery={replayDelivery}
      sendTestEvent={sendTestEvent}
    />,
    input.initialEntry === undefined ? undefined : { initialEntry: input.initialEntry }
  )
}

describe('WebhooksPanel', () => {
  beforeEach(() => {
    updateEndpoint.mockReset()
    updateEndpoint.mockResolvedValue(endpoint)
    rotateSecret.mockReset()
    rotateSecret.mockResolvedValue('whsec_rotated')
    replayDelivery.mockReset()
    sendTestEvent.mockReset()
  })

  it('offers the create form and the row controls to a role that holds them', async () => {
    await renderPanel({ role: 'owner' })
    fireEvent.click(
      screen.getByRole('button', { name: `More actions for ${endpoint.url}` })
    )
    expect(screen.getByRole('menuitem', { name: 'Disable' })).not.toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Rotate secret' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Register an endpoint' }))
    expect(screen.getByLabelText('Endpoint URL')).not.toBeNull()
  })

  it('replaces the form with its reason for a role that cannot register', async () => {
    await renderPanel({ role: 'member' })
    expect(screen.getByText('Your role cannot register endpoints.')).not.toBeNull()
    expect(screen.queryByLabelText('Endpoint URL')).toBeNull()
    expect(
      screen.queryByRole('button', { name: `More actions for ${endpoint.url}` })
    ).toBeNull()
  })

  it('filters endpoints by enabled status and URL', async () => {
    const tableViews = encodeURIComponent(
      JSON.stringify({
        webhooks: JSON.stringify({
          match: 'all',
          filters: [{ field: 'status', operator: 'is', value: 'disabled' }],
          sorts: []
        })
      })
    )
    await renderPanel({
      role: 'owner',
      initialEntry: `/?tableViews=${tableViews}`,
      endpoints: [
        endpoint,
        {
          ...endpoint,
          id: WebhookEndpointId.make('whe_disabled'),
          url: 'https://disabled.example/hooks',
          enabled: false
        }
      ]
    })
    expect(screen.getByText('https://disabled.example/hooks')).not.toBeNull()
    expect(screen.queryByText(endpoint.url)).toBeNull()
  })

  it('sorts before pagination and resets the page when searching', async () => {
    const endpoints = Array.from({ length: 21 }, (_, index) => ({
      ...endpoint,
      id: WebhookEndpointId.make(`row_${index}`),
      url: `https://example.com/${String(index).padStart(2, '0')}`
    }))
    const sorts = [
      { field: 'successRate', direction: 'desc' },
      { field: 'url', direction: 'desc' }
    ]
    const tableViews = encodeURIComponent(
      JSON.stringify({
        webhooks: JSON.stringify({
          match: 'all',
          filters: [],
          sorts
        })
      })
    )
    const { router } = await renderPanel({
      role: 'owner',
      endpoints,
      initialEntry: `/?page=2&tableViews=${tableViews}`
    })
    expect(screen.getByText('https://example.com/00')).not.toBeNull()
    expect(screen.queryByText('https://example.com/20')).toBeNull()
    const savedViews = router.state.location.search.tableViews
    fireEvent.change(screen.getByRole('textbox', { name: 'Search endpoints' }), {
      target: { value: '20' }
    })
    await waitFor(() => expect(router.state.location.search.page).toBeUndefined())
    expect(screen.getByText('https://example.com/20')).not.toBeNull()
    expect(router.state.location.search.tableViews).toEqual(savedViews)
    expect(router.state.location.search.query).toBe('20')
    const decoded = decodeTableViews(router.state.location.search.tableViews)
    expect(decoded.webhooks).toMatchObject({ sorts })
  })

  it('resets the page when changing a status filter', async () => {
    const endpoints = Array.from({ length: 21 }, (_, index) => ({
      ...endpoint,
      id: WebhookEndpointId.make(`row_${index}`),
      url: `https://example.com/${String(index).padStart(2, '0')}`
    }))
    const { router } = await renderPanel({
      role: 'owner',
      endpoints,
      initialEntry: '/?page=2'
    })
    fireEvent.click(screen.getAllByRole('button', { name: 'Status' })[0]!)
    fireEvent.click(screen.getByRole('radio', { name: 'Enabled' }))
    await waitFor(() => expect(router.state.location.search.page).toBeUndefined())
    expect(screen.getByText('https://example.com/00')).not.toBeNull()
    expect(screen.queryByText('https://example.com/20')).toBeNull()
  })

  it('clears this list without clearing another saved view or drawer state', async () => {
    const other = JSON.stringify({
      match: 'all',
      filters: [],
      sorts: [{ field: 'name', direction: 'asc' }]
    })
    const tableViews = encodeURIComponent(
      JSON.stringify({
        other,
        webhooks: JSON.stringify({
          match: 'all',
          filters: [{ field: 'status', operator: 'is', value: 'disabled' }],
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
    await waitFor(() => expect(screen.getByText(endpoint.url)).not.toBeNull())
    expect(router.state.location.search.query).toBeUndefined()
    expect(router.state.location.search.page).toBeUndefined()
    expect(router.state.location.search.record).toBe('keep')
    expect(router.state.location.search.tableViews).toBe(JSON.stringify({ other }))
  })

  it('reveals the rotated secret once', async () => {
    await renderPanel({ role: 'owner' })
    fireEvent.click(
      screen.getByRole('button', { name: `More actions for ${endpoint.url}` })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rotate secret' }))
    await screen.findByText('Secret rotated. Copy it now, it will not be shown again.')
    const row = within(
      screen.getByText(endpoint.url).closest<HTMLElement>('[role="listitem"]')!
    )
    fireEvent.click(row.getByRole('button', { name: 'Show Webhook secret' }))
    row.getByText('whsec_rotated')
    rotateSecret.mockResolvedValueOnce('whsec_next')
    fireEvent.click(
      row.getByRole('button', { name: `More actions for ${endpoint.url}` })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rotate secret' }))
    fireEvent.click(await row.findByRole('button', { name: 'Show Webhook secret' }))
    row.getByText('whsec_next')
    expect(row.queryByText('whsec_rotated')).toBeNull()
    expect(rotateSecret).toHaveBeenCalledTimes(2)
    expect(rotateSecret).toHaveBeenCalledWith({
      data: { workspaceSlug: 'starter-lab', endpointId: 'whe_1' }
    })
  })

  it('disables all endpoint actions while a rotation owns the secret slot', async () => {
    const pending = deferred<string>()
    rotateSecret.mockReturnValue(pending.promise)
    const other = {
      ...endpoint,
      id: WebhookEndpointId.make('whe_other'),
      url: 'https://other.test/hook'
    }
    await renderPanel({ role: 'owner', endpoints: [endpoint, other] })
    fireEvent.click(
      screen.getByRole('button', { name: `More actions for ${endpoint.url}` })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rotate secret' }))
    await waitFor(() => expect(rotateSecret).toHaveBeenCalledTimes(1))
    expect(
      screen
        .getByRole('button', { name: `More actions for ${other.url}` })
        .hasAttribute('disabled')
    ).toBe(true)
    pending.resolve('whsec_current')
    await screen.findByText('Secret rotated. Copy it now, it will not be shown again.')
    const row = within(
      screen.getByText(endpoint.url).closest<HTMLElement>('[role="listitem"]')!
    )
    fireEvent.click(row.getByRole('button', { name: 'Show Webhook secret' }))
    row.getByText('whsec_current')
  })

  it('surfaces a failure from either mutation on the row it happened on', async () => {
    updateEndpoint.mockRejectedValue(new Error('Endpoint already disabled'))
    await renderPanel({ role: 'owner' })
    fireEvent.click(
      screen.getByRole('button', { name: `More actions for ${endpoint.url}` })
    )
    fireEvent.click(screen.getByRole('menuitem', { name: 'Disable' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm disable' }))
    await waitFor(() => {
      expect(screen.getByText('Could not disable endpoint.')).not.toBeNull()
    })
    // The failure renders inside the endpoint's row, not at the panel foot.
    const row = screen
      .getByText('https://example.com/hooks/b2b-starter')
      .closest('[role="listitem"]')
    expect(row?.textContent).toContain('Could not disable endpoint.')
  })
})

describe('WebhookDeliveriesDrawer', () => {
  const endpointWithFailure = {
    ...endpoint,
    deliveries: [delivery, failedDelivery]
  }

  it('keeps synthetic delivery IDs out of authenticated assistant links', async () => {
    await renderWithRouter(
      <PreviewProvider workspace={{ name: 'Starter Lab', slug: 'starter-lab' }}>
        <WebhooksPanel
          workspaceSlug="starter-lab"
          endpoints={[endpointWithFailure]}
          viewer={{ role: 'owner' }}
        />
      </PreviewProvider>,
      { path: '/demo/webhooks', initialEntry: '/demo/webhooks?record=whe_1' }
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('Investigate')).toBeNull()
    expect(dialog.querySelector('a[href*="/workspaces/"]')).toBeNull()
  })

  it('does not replay an unknown delivery status', async () => {
    await renderPanel({
      role: 'owner',
      initialEntry: '/?record=whe_1',
      endpoints: [{ ...endpoint, deliveries: [{ ...delivery, status: 'unknown' }] }]
    })
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.queryByRole('button', { name: 'Replay' })).toBeNull()
  })

  it('serializes replays across delivery rows', async () => {
    const pending = deferred<{ readonly deliveryId: WebhookDeliveryId }>()
    replayDelivery.mockReturnValue(pending.promise)
    await renderPanel({
      role: 'owner',
      endpoints: [
        {
          ...endpoint,
          deliveries: [
            failedDelivery,
            { ...failedDelivery, id: WebhookDeliveryId.make('dlv_other') }
          ]
        }
      ]
    })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    const buttons = await screen.findAllByRole('button', { name: 'Replay' })
    fireEvent.click(buttons[0]!)
    await waitFor(() => expect(buttons[1]!.hasAttribute('disabled')).toBe(true))
    pending.resolve({ deliveryId: WebhookDeliveryId.make('new_delivery') })
  })

  it('opens per endpoint and shows the attempt timeline with evidence', async () => {
    await renderPanel({ role: 'owner', endpoints: [endpointWithFailure] })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    const drawer = within(await screen.findByRole('dialog'))
    drawer.getByText('delivered')
    drawer.getByText('failed')
    drawer.getByText('HTTP 500')
    expect(drawer.queryByText('upstream connect error')).toBeNull()
    expect(
      drawer.getAllByRole('button', { name: 'View attempt history' })
    ).toHaveLength(2)
    expect(drawer.getAllByRole('link', { name: 'Investigate' })).toHaveLength(2)
  })

  it('opens the drawer through the URL and browser Back closes it', async () => {
    const { router } = await renderPanel({
      role: 'owner',
      endpoints: [endpointWithFailure]
    })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    await screen.findByRole('dialog')
    expect(router.state.location.search.record).toBe('whe_1')
    router.history.back()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(router.state.location.search.record).toBeUndefined()
  })

  it('offers Replay on failed rows and queues it through the port', async () => {
    replayDelivery.mockResolvedValue({
      deliveryId: WebhookDeliveryId.make('dlv_replayed')
    })
    await renderPanel({ role: 'owner', endpoints: [endpointWithFailure] })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    const replayButton = await screen.findByRole('button', { name: 'Replay' })
    fireEvent.click(replayButton)
    await waitFor(() => {
      expect(replayDelivery).toHaveBeenCalledWith({
        data: { workspaceSlug: 'starter-lab', deliveryId: 'dlv_2' }
      })
    })
    // The delivered row never gets one.
    expect(screen.getAllByRole('button', { name: 'Replay' })).toHaveLength(1)
  })

  it('queues a test event from the drawer', async () => {
    sendTestEvent.mockResolvedValue({ deliveryId: WebhookDeliveryId.make('dlv_test') })
    await renderPanel({ role: 'owner', endpoints: [endpointWithFailure] })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    const testButton = await screen.findByRole('button', { name: 'Send test event' })
    fireEvent.click(testButton)
    await waitFor(() => {
      expect(sendTestEvent).toHaveBeenCalledWith({
        data: { workspaceSlug: 'starter-lab', endpointId: 'whe_1' }
      })
    })
  })

  it('hides the operator actions from a role that cannot replay or test', async () => {
    await renderPanel({ role: 'member', endpoints: [endpointWithFailure] })
    fireEvent.click(screen.getByRole('button', { name: /Deliveries \(2\)/ }))
    await screen.findByRole('dialog')
    expect(screen.queryByRole('button', { name: 'Replay' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send test event' })).toBeNull()
  })
})
