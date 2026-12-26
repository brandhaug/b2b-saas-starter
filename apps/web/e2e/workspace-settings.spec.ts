import { waitForHydration } from './hydration'
import { type Page } from '@playwright/test'
import { expect, signInWithPassword, test } from './authentication'
import { hasLocalD1State } from '../src/lib/local-d1-state'
import { isolatedClientIp } from './test-isolation'

// The member case intentionally keeps a real credential round trip; the owner
// case uses the worker-scoped qualified session fixture.
async function signIn(page: Page, email: string, redirect: string): Promise<void> {
  await signInWithPassword(page, email, redirect)
  await waitForHydration(page)
}

test.beforeEach(async ({ context }, testInfo) => {
  test.skip(
    !hasLocalD1State(),
    'requires a migrated + seeded local D1 (pnpm run db:migrate:local && pnpm run db:seed)'
  )
  await context.setExtraHTTPHeaders({
    'cf-connecting-ip': isolatedClientIp(testInfo.testId)
  })
})

// The badge comes from the page frame every workspace loader shares; Audit
// and Assistant once shipped without it.
for (const segment of [
  '',
  '/members',
  '/api-tokens',
  '/webhooks',
  '/audit',
  '/billing',
  '/settings',
  '/assistant'
]) {
  test(`the workspace page at "${segment || '/'}" badges unread notifications`, async ({
    ownerPage
  }) => {
    await ownerPage.goto(`/workspaces/starter-lab${segment}`)
    await expect(
      ownerPage.getByRole('link', { name: /unread notification/ })
    ).toHaveAttribute('href', '/account/notifications')
  })
}

test('an owner opening workspace settings gets the settings page', async ({
  ownerPage
}) => {
  await ownerPage.goto('/workspaces/starter-lab/settings')
  await expect(
    ownerPage.getByRole('heading', { name: 'Workspace settings' })
  ).toBeVisible()
})

test('a member cannot navigate to or directly open token and webhook management', async ({
  page
}) => {
  await signIn(page, 'engineer@example.com', '/workspaces/starter-lab/settings')
  await expect(page.getByRole('heading', { name: 'Workspace settings' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'API tokens', exact: true })).toHaveCount(
    0
  )
  await expect(
    page.getByRole('link', { name: 'Webhook endpoints', exact: true })
  ).toHaveCount(0)

  await page.goto('/workspaces/starter-lab/api-tokens?action=create')
  await expect(
    page.getByRole('heading', { name: 'API tokens access denied' })
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create token' })).toHaveCount(0)
  await expect(page.getByLabel('Token name', { exact: true })).toHaveCount(0)

  await page.goto('/workspaces/starter-lab/webhooks')
  await expect(
    page.getByRole('heading', { name: 'Webhooks access denied' })
  ).toBeVisible()
  await expect(page.getByText('Webhook delivery', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Create endpoint' })).toHaveCount(0)
})
