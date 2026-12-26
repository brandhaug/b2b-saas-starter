/* eslint-disable no-await-in-loop -- each navigation checks the same browser tab in sequence */
import { waitForHydration } from './hydration'
import { expect, test } from '@playwright/test'

test('visitors browse every workspace section without authentication', async ({
  page
}) => {
  const applicationRequests: Array<string> = []
  await page.route('**/api/auth/**', (route) => {
    applicationRequests.push(route.request().url())
    return route.abort()
  })
  await page.goto('/demo')
  await expect(
    page.getByRole('heading', { name: 'Starter Lab', exact: true })
  ).toBeVisible()
  await waitForHydration(page)
  const navigation = page.locator('aside').getByRole('navigation')
  for (const [name, segment, heading] of [
    ['Members', 'members', 'Members'],
    ['Billing', 'billing', 'Billing'],
    ['API tokens', 'api-tokens', 'API tokens'],
    ['Webhook endpoints', 'webhooks', 'Webhook endpoints'],
    ['Audit trail', 'audit', 'Audit trail'],
    ['Settings', 'settings', 'Workspace settings'],
    ['Assistant', 'assistant', 'AI assistant']
  ] as const) {
    await navigation.getByRole('link', { name, exact: true }).click()
    await expect(page).toHaveURL((url) => url.pathname === `/demo/${segment}`)
    await expect(
      page.getByRole('heading', { level: 1, name: heading, exact: true })
    ).toBeVisible()
    await expect(
      page.getByText('Preview with sample data. Actions do not make changes.')
    ).toBeVisible()
  }
  expect(applicationRequests).toEqual([])
})

test('preview forms and destructive dialogs explain refusal without sending or changing data', async ({
  page
}) => {
  const submittedRequests: Array<string> = []
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      !new URL(request.url()).pathname.startsWith('/__tsd/')
    ) {
      submittedRequests.push(request.url())
    }
  })
  await page.goto('/demo/members')
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Invite a member', exact: true }).click()
  await page.getByLabel('Email addresses', { exact: true }).fill('visitor@example.com')
  await page.getByRole('button', { name: 'Send invitation', exact: true }).click()
  await expect(
    page.getByText(/This preview is read-only. No changes were made./)
  ).toBeVisible()
  await expect(page).toHaveURL(/\/demo\/members\?/)

  await page.goto('/demo/settings')
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Delete workspace', exact: true }).click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(/Type starter-lab/).fill('starter-lab')
  await dialog
    .getByRole('button', { name: 'Delete this workspace permanently', exact: true })
    .click()
  await expect(
    page.getByText(/This preview is read-only. No changes were made./)
  ).toBeVisible()
  expect(submittedRequests).toEqual([])
})

test('unknown preview sections are not found', async ({ page }) => {
  await page.goto('/demo/does-not-exist')
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
})

test('token creation, replacement, and webhook creation refuse locally', async ({
  page
}) => {
  const writes: Array<string> = []
  await page.route('**/_serverFn/**', (route) => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().url())
      return route.abort()
    }
    return route.continue()
  })
  await page.goto('/demo/api-tokens')
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Create a token', exact: true }).click()
  await page.getByLabel('Token name', { exact: true }).fill('Visitor token')
  await page.getByRole('button', { name: 'Create token', exact: true }).click()
  await expect(
    page.getByText(/This preview is read-only. No changes were made./)
  ).toBeVisible()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Local admin token' })
    .getByRole('button', { name: 'More actions for Local admin token', exact: true })
    .click()
  await page.getByRole('menuitem', { name: 'Replace', exact: true }).click()
  const replacement = page.getByRole('form', {
    name: 'Replace Local admin token',
    exact: true
  })
  await replacement
    .getByRole('button', { name: 'Create replacement', exact: true })
    .click()
  await expect(
    replacement.getByText(/This preview is read-only. No changes were made./)
  ).toBeVisible()
  await page.goto('/demo/webhooks')
  await waitForHydration(page)
  await page.getByRole('button', { name: 'Register an endpoint', exact: true }).click()
  await page
    .getByLabel('Endpoint URL', { exact: true })
    .fill('https://example.com/visitor')
  await page.getByRole('button', { name: 'Create endpoint', exact: true }).click()
  await expect(
    page.getByText(/This preview is read-only. No changes were made./)
  ).toBeVisible()
  expect(writes).toEqual([])
})

test('workspace tabs and member lookup survive sharing and reload', async ({
  page
}) => {
  await page.goto('/demo/settings?tab=sso')
  await expect(page.getByRole('tab', { name: 'Single sign-on' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Single sign-on' })).toHaveAttribute(
    'aria-selected',
    'true'
  )
  await page.goto('/demo/members?query=engineer')
  await expect(page.getByText('engineer@example.com', { exact: true })).toBeVisible()
  await expect(page.getByText('martin@example.com', { exact: true })).not.toBeVisible()
  await page.reload()
  await expect(page.getByText('engineer@example.com', { exact: true })).toBeVisible()
  await page.locator('header [data-slot="select-trigger"]:enabled').waitFor()
  await page.getByRole('textbox', { name: 'Search members by name or email' }).fill('')
  await expect(page).not.toHaveURL(/query=/)
  await expect(page.getByText('martin@example.com', { exact: true })).toBeVisible()
})
