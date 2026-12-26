import { articleRequestMatcher } from './docs-articles'
import { AUDIT_EVENT_TYPES } from '@b2b-saas-starter/capabilities/governance/audit-event-taxonomy'
import { waitForHydration } from './hydration'
import { expect, test } from '@playwright/test'
import { signInAsOwner } from './authentication'
import { isolatedClientIp } from './test-isolation'
import { hasLocalD1State } from '../src/lib/local-d1-state'

test.beforeEach(async ({ context }, testInfo) => {
  await context.setExtraHTTPHeaders({
    'cf-connecting-ip': isolatedClientIp(testInfo.testId)
  })
})

test('public homepage exposes every request stage and optional caller evidence', async ({
  page
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: /from idea to production-ready saas/i })
  ).toBeVisible()
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Sign in', exact: true })
  ).toHaveAttribute('href', '/sign-in')
  await expect(
    page.getByRole('banner').getByRole('button', { name: 'Workspaces', exact: true })
  ).toHaveCount(0)
  await expect(
    page.getByRole('link', { name: 'Explore demo', exact: true }).first()
  ).toHaveAttribute('href', '/demo')
  const contract = page.getByRole('heading', {
    name: 'Check the inputs and errors.',
    exact: true
  })
  await expect(contract).toBeVisible()
  // Native anchor scrolling works before React attaches the current-step handler.
  await waitForHydration(page)
  await page
    .getByRole('navigation', { name: 'Follow the request' })
    .getByRole('link', { name: /Contract/ })
    .click()
  await expect(contract).toBeInViewport()
  await expect(
    page
      .getByRole('navigation', { name: 'Follow the request' })
      .getByRole('link', { name: /Contract/ })
  ).toHaveAttribute('aria-current', 'step')
  const caller = page.getByRole('region', { name: 'MCP tool, scrollable code' })
  await expect(caller).toBeHidden()
  await page
    .getByText('Compare the web, REST, and MCP callers', { exact: true })
    .click()
  await expect(caller).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Deploy to Cloudflare.', exact: true })
  ).toBeVisible()
})

test('the homepage renders the live seed numbers and the real overview payload', async ({
  page
}) => {
  await page.goto('/')
  // The demo strip counts event types in the taxonomy, regardless of the seeded history.
  const auditLabel = page.getByText('Audit event types', { exact: true })
  await expect(auditLabel).toBeVisible()
  await expect(auditLabel.locator('xpath=following-sibling::dd')).toHaveText(
    String(AUDIT_EVENT_TYPES.length)
  )
  // The REST snippet embeds the workspace the curl line targets — the seed
  // workspace's real name, not a hand-written placeholder.
  await expect(page.getByText(/"name": "Starter Lab"/).first()).toBeVisible()
})

for (const { entry, locale } of [
  { entry: '/docs', locale: 'en' },
  { entry: '/no/docs', locale: 'nb' }
]) {
  test(`${entry} redirects to Quickstart and preserves the public locale`, async ({
    page
  }) => {
    await page.goto(entry)
    await expect(page).toHaveURL(new RegExp(`${entry}/getting-started/quickstart$`))
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    await expect(
      page.getByRole('heading', { name: 'Quickstart', exact: true })
    ).toBeVisible()
  })
}

test('knowledge search loads metadata without downloading article bodies', async ({
  page
}) => {
  const articleRequests: Array<string> = []
  const articles = articleRequestMatcher()
  await page.route(articles, (route) => {
    articleRequests.push(route.request().url())
    return route.abort()
  })
  // Knowledge search belongs to the public header; credential entry has its
  // own focused shell. Wait for the header's hydration gate before clicking.
  await page.goto('/')
  await waitForHydration(page)
  await page
    .getByRole('button', { name: 'Search', exact: true })
    .filter({ visible: true })
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('combobox').fill('Quickstart')
  const quickstart = dialog.getByRole('option', { name: 'Quickstart', exact: true })
  await expect(quickstart).toBeVisible()
  expect(articleRequests).toEqual([])

  await page.unroute(articles)
  await quickstart.click()
  await expect(
    page.getByRole('heading', { name: 'Quickstart', exact: true })
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Install and run', exact: true })
  ).toBeVisible()
  const contents = page.getByRole('navigation', { name: 'On this page' })
  await expect(contents.getByRole('link', { name: 'Install and run' })).toBeVisible()
  await page
    .getByRole('article')
    .getByRole('link', { name: 'Seed workspace', exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Seed workspace', level: 1 })
  ).toBeVisible()
  await expect(contents).toHaveCount(0)
})

test('unauthenticated workspace visit redirects to sign-in', async ({ page }) => {
  await page.goto('/workspaces/starter-lab')
  await page.waitForURL(/\/sign-in/)
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  // The original location is preserved so sign-in can return the user.
  expect(new URL(page.url()).searchParams.get('redirect')).toContain(
    '/workspaces/starter-lab'
  )
})

test('sign-in page offers the account lifecycle affordances', async ({ page }) => {
  await page.goto('/sign-in')
  await expect(
    page.getByRole('link', { name: 'Forgot your password?' })
  ).toHaveAttribute('href', '/forgot-password')
  await page.getByRole('link', { name: 'Create one' }).click()
  await page.waitForURL(/\/sign-up/)
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
})

test('forgot-password page renders the request form', async ({ page }) => {
  await page.goto('/forgot-password')
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
  await expect(page.getByLabel('Email', { exact: true })).toBeVisible()
})

test('reset-password page shows the opaque failure state without a token', async ({
  page
}) => {
  await page.goto('/reset-password')
  await expect(
    page.getByRole('heading', { name: 'This link cannot be used' })
  ).toBeVisible()
})

test('an anonymous verification visit stays neutral without proof', async ({
  page
}) => {
  await page.goto('/verify-email')
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeHidden()
  await expect(page.getByLabel('Email', { exact: true })).toHaveCount(0)
})

test('failed email verification offers code recovery without claiming verification', async ({
  page
}) => {
  await page.goto('/verify-email?error=INVALID_TOKEN')
  await expect(
    page.getByRole('heading', { name: 'Email verification failed' })
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Verify with code' })).toBeVisible()
  await expect(page.getByLabel('Email', { exact: true })).toBeEnabled()
})

test('an unusable magic link leads back to credential entry', async ({ page }) => {
  await page.goto('/magic-link/verify?error=INVALID_TOKEN')
  await expect(
    page.getByRole('heading', { name: 'This sign-in link cannot be used' })
  ).toBeVisible()
  await expect(page.getByText(/expires ten minutes/)).toBeVisible()
  await page
    .getByRole('link', { name: 'Request a new link or use your password' })
    .click()
  await expect(page).toHaveURL(/\/sign-in$/)
  // The fieldset stays disabled until React hydrates; the dev server can take
  // longer than an assertion's timeout to compile a first-visited route.
  await page.locator('form[data-hydrated="true"]').waitFor()
  await expect(page.getByLabel('Password', { exact: true })).toBeEnabled()
})

test('seeded demo user signs in and reaches the workspace dashboard', async ({
  page
}) => {
  test.skip(
    !hasLocalD1State(),
    'requires a migrated + seeded local D1 (pnpm run db:migrate:local && pnpm run db:seed)'
  )
  await signInAsOwner(page, '/workspaces/starter-lab')
  // The seeded dashboard renders real capability data, not the auth screen.
  await expect(page.getByRole('heading', { name: /starter lab/i })).toBeVisible()
  await page.goto('/verify-email')
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible()
  await page.goto('/docs')
  const header = page.getByRole('banner')
  await expect(
    header.getByRole('button', { name: 'Sign in', exact: true })
  ).toHaveCount(0)
  await header.getByRole('button', { name: 'Workspaces', exact: true }).click()
  await expect(page).toHaveURL(/\/workspaces$/)
  await page.getByRole('link', { name: /Starter Lab/ }).click()
  await expect(page.getByRole('heading', { name: /starter lab/i })).toBeVisible()
})

test('seeded demo user can request a magic link', async ({ page }) => {
  test.skip(
    !hasLocalD1State(),
    'requires a migrated + seeded local D1 (pnpm run db:migrate:local && pnpm run db:seed)'
  )
  await page.goto('/sign-in')
  await page.locator('form[data-hydrated="true"]').waitFor()
  // The second Local Auth Path: switch the form to email-only and send.
  await page.getByRole('button', { name: 'Email link', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: 'Sign in with an email link' })
  ).toBeVisible()
  await page.getByLabel('Email', { exact: true }).fill('demo@starter.local')
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click()
  // Non-disclosing confirmation: the link itself lands in the dev console log
  // (log-mode email dispatch), which the browser cannot reach — the send
  // succeeding is what this flow asserts.
  await expect(page.getByRole('alert')).toContainText(
    'check your inbox for a sign-in link'
  )
})
