import { waitForHydration } from './hydration'
import { expect, test } from '@playwright/test'

// Local provider-free evidence: annual totals must stay visibly illustrative.
test('public pricing labels annual example totals without a discount claim', async ({
  page
}, testInfo) => {
  await page.goto('/pricing')
  await waitForHydration(page)
  const heading = page.getByRole('heading', { name: 'Team', exact: true })
  await expect(heading).toBeVisible()
  const team = heading.locator('../..')
  await page.getByRole('button', { name: 'Annual', exact: true }).click()
  await expect(team.getByText('$144.00/seat/year', { exact: true })).toBeVisible()
  await expect(team.getByText('Catalog example price', { exact: true })).toBeVisible()
  await expect(page.getByRole('main')).not.toContainText(
    /\b(?:save|saves|saving|savings|discount|discounted|cheaper)\b|% (?:off|less)|months? free/i
  )
  await page.screenshot({
    path: testInfo.outputPath('annual-pricing-desktop.png'),
    fullPage: true
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({
    path: testInfo.outputPath('annual-pricing-mobile.png'),
    fullPage: true
  })
  await page.getByRole('button', { name: 'Monthly', exact: true }).click()
  await expect(team.getByText('$12.00/seat/mo', { exact: true })).toBeVisible()
})
