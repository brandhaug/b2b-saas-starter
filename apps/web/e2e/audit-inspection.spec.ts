import { waitForHydration } from './hydration'
import { Deferred, Effect } from 'effect'
import { type Page } from '@playwright/test'
import { expect, signInWithPassword, test } from './authentication'
import { hasLocalD1State } from '../src/lib/local-d1-state'
import { isolatedClientIp } from './test-isolation'

function auditRequest(url: URL) {
  return (
    url.pathname.startsWith('/_serverFn/') &&
    url.searchParams.get('payload')?.includes('aud_token') === true
  )
}

const auditPath = '/workspaces/starter-lab/audit'

// Failure modes: SSR drops the allowlisted refusal, recovery keeps the invalid
// date/cursor, or hydration replaces translated guidance with a generic crash.
test('invalid calendar filters offer safe recovery after a full-page load', async ({
  ownerPage: page
}, testInfo) => {
  await page.goto(`${auditPath}?since=2026-02-30&cursor=invalid&actor=usr_ops`)
  await expect(page.getByRole('heading', { name: 'Choose another date' })).toBeVisible()
  await expect(
    page.getByText(
      'A date filter is invalid or does not exist in your time zone. Clear the filters and choose another date.'
    )
  ).toBeVisible()
  await page.screenshot({
    path: testInfo.outputPath('calendar-filter-refusal.png'),
    fullPage: true
  })
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click()
  await expect(page).toHaveURL(`${auditPath}?actor=usr_ops`)
  await expect(
    page.getByRole('link', { name: /^Inspect API token created/ }).first()
  ).toBeVisible()
  await page.reload()
  await expect(
    page.getByRole('link', { name: /^Inspect API token created/ }).first()
  ).toBeVisible()
  await testInfo.attach('calendar-filter-reproduction', {
    body: 'Run: pnpm -C apps/web exec playwright test e2e/audit-inspection.spec.ts -g "invalid calendar filters"\nObserved: SSR renders safe date refusal; Clear filters removes invalid date and cursor, preserves actor, and restores audit records after reload.',
    contentType: 'text/plain'
  })
})

async function signIn(page: Page, email: string) {
  await signInWithPassword(page, email, auditPath)
  await expect(page.getByRole('heading', { name: 'Audit access denied' })).toBeVisible()
}

test.beforeEach(async ({ context }, testInfo) => {
  test.skip(!hasLocalD1State(), 'requires migrated and seeded local D1')
  await context.setExtraHTTPHeaders({
    'cf-connecting-ip': isolatedClientIp(testInfo.testId)
  })
})

test('event links preserve filters, keyboard focus, and back/forward history', async ({
  ownerPage
}) => {
  const page = ownerPage
  await page.goto(auditPath)
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Actor', exact: true }).click()
  const filters = page.getByRole('dialog', { name: 'Actor', exact: true })
  await filters.getByRole('radio', { name: 'Ops Lead', exact: true }).click()
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('view')?.includes('usr_ops') === true
  )
  await page.keyboard.press('Escape')
  const filteredUrl = page.url()
  const serializedView = new URL(filteredUrl).searchParams.get('view')
  expect(serializedView).toBeTruthy()
  const link = page.getByRole('link', { name: /^Inspect API token created/ }).first()
  await expect(link).toHaveAttribute('href', /event=aud_token/)
  const eventUrl = new URL((await link.getAttribute('href')) ?? '', filteredUrl)
  expect(eventUrl.searchParams.get('view')).toBe(serializedView)
  await expect(page.getByRole('button', { name: /^Sort by/ })).toHaveCount(0)
  await link.focus()
  await link.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Audit event' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('aud_token', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(filteredUrl)
  await expect(link).toBeFocused()
  // History changes the URL before the blocking event loader has returned.
  const eventRead = page.waitForResponse((response) =>
    auditRequest(new URL(response.url()))
  )
  await page.goForward()
  const eventResponse = await eventRead
  expect(eventResponse.ok()).toBe(true)
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeFocused()
  await link.click()
  await expect(dialog).toBeVisible()
  await page.reload()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page).toHaveURL(filteredUrl)
  await expect(link).toBeFocused()
})

test('a direct link resolves outside the visible list and closes in place on mobile', async ({
  ownerPage
}, testInfo) => {
  const page = ownerPage
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${auditPath}?eventType=no.such.event&cursor=invalid&event=aud_token`)
  const dialog = page.getByRole('dialog', { name: 'Audit event' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('tok_ops', { exact: true })).toBeVisible()
  await expect(dialog.getByText('usr_ops', { exact: true })).toBeVisible()
  await expect(dialog.getByText('No permitted metadata recorded.')).toBeVisible()
  const dimensions = await dialog.evaluate((element) => ({
    scroll: element.scrollWidth,
    client: element.clientWidth,
    width: element.getBoundingClientRect().width
  }))
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.client)
  expect(dimensions.width).toBeLessThanOrEqual(390)
  await page.screenshot({ path: testInfo.outputPath('audit-mobile.png') })
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page).toHaveURL(`${auditPath}?eventType=no.such.event&cursor=invalid`)
  await expect(page.getByRole('button', { name: 'Event', exact: true })).toBeFocused()
})

test('missing and foreign-workspace events have the same unavailable result', async ({
  ownerPage
}) => {
  const page = ownerPage
  // oxlint-disable no-await-in-loop -- each navigation replaces the same browser page
  for (const event of ['missing', 'aud_admin']) {
    await page.goto(`${auditPath}?event=${event}`)
    const dialog = page.getByRole('dialog', { name: 'Audit event' })
    await expect(dialog.getByText('Event not found', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Event ID', { exact: true })).toHaveCount(0)
  }
  // oxlint-enable no-await-in-loop
})

test('a member cannot inspect an event by direct link', async ({ page }) => {
  await signIn(page, 'engineer@example.com')
  await page.goto(`${auditPath}?event=aud_token`)
  await expect(page.getByRole('dialog', { name: 'Audit event' })).toHaveCount(0)
  await expect(page.getByText('aud_token', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Audit access denied' })).toBeVisible()
})

test('a failed detail request shows a retryable error instead of a missing event', async ({
  ownerPage
}) => {
  const page = ownerPage
  await page.goto(auditPath)
  await waitForHydration(page)
  await expect(
    page.getByRole('link', { name: /^Inspect API token created/ })
  ).toBeVisible()
  const release = Deferred.makeUnsafe<boolean>()
  await page.route(auditRequest, async (route) => {
    await Effect.runPromise(Deferred.await(release))
    await route.abort('failed')
  })
  await page.getByRole('link', { name: /^Inspect API token created/ }).click()
  await expect(page.getByText('Loading…', { exact: true })).toBeAttached()
  await Effect.runPromise(Deferred.succeed(release, true))
  await expect(
    page.getByRole('heading', { name: 'Audit trail unavailable' })
  ).toBeVisible()
  await expect(page.getByText('Event not found', { exact: true })).toHaveCount(0)
  await page.unroute(auditRequest)
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Audit event' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(auditPath)
  await expect(
    page.getByRole('link', { name: /^Inspect API token created/ })
  ).toBeFocused()
})
