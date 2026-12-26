import { deferred } from '../src/test/deferred'
import { expect, test, type Route } from '@playwright/test'

test('recovery excludes duplicate code requests and allows retry after failure', async ({
  page
}) => {
  const first = deferred<Route>()
  const retry = deferred<Route>()
  let requests = 0
  await page.route('**/api/auth/email-otp/request-password-reset', (route) => {
    requests += 1
    const pending = requests === 1 ? first : retry
    pending.resolve(route)
  })
  await page.goto('/forgot-password')
  await page.locator('form[data-hydrated="true"]').waitFor()
  await page.getByLabel('Email', { exact: true }).fill('recovery@example.invalid')
  const code = page.getByRole('button', { name: 'Use an email code instead' })
  await code.click()
  const initialRequest = await first.promise
  await expect(code).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Send reset link' })).toBeDisabled()
  await code.dispatchEvent('click')
  expect(requests).toBe(1)
  await initialRequest.fulfill({ status: 429, json: { code: 'rate_limited' } })
  await expect(page.getByRole('alert')).toContainText('Too many attempts')
  await expect(code).toBeEnabled()
  await code.click()
  await expect(code).toBeDisabled()
  const retryRequest = await retry.promise
  expect(requests).toBe(2)
  await retryRequest.fulfill({ status: 200, json: { status: true } })
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible()
  await expect(page).toHaveURL(/\/forgot-password$/u)
  expect(requests).toBe(2)
})

test('a delayed email-code verification cannot navigate after changing address', async ({
  page
}) => {
  await page.route('**/api/auth/email-otp/send-verification-otp', (route) =>
    route.fulfill({ status: 200, json: { success: true } })
  )
  const verification = deferred<Route>()
  let submissions = 0
  await page.route('**/api/auth/sign-in/email-otp', (route) => {
    submissions += 1
    verification.resolve(route)
  })
  await page.goto('/sign-in/email-code')
  await page.locator('form[data-hydrated="true"]').waitFor()
  await page.getByLabel('Email', { exact: true }).fill('first@example.invalid')
  await page.getByRole('button', { name: 'Email me a code', exact: true }).click()
  await page.getByLabel('Digit 1 of 6').fill('123456')
  await page.getByRole('button', { name: 'Verify and sign in' }).click()
  await expect(page.getByRole('button', { name: 'Verify and sign in' })).toBeDisabled()
  const stale = await verification.promise
  expect(submissions).toBe(1)
  await page.getByRole('button', { name: 'Use a different email' }).click()
  await page.getByLabel('Email', { exact: true }).fill('second@example.invalid')
  const response = page.waitForResponse(
    (result) => result.request() === stale.request()
  )
  await stale.fulfill({
    status: 200,
    json: { token: 'test-token', user: { id: 'old-attempt' } }
  })
  const delivered = await response
  await delivered.finished()
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(
    'second@example.invalid'
  )
  // Complete another exchange step so the old response has been processed.
  await page.getByRole('button', { name: 'Email me a code', exact: true }).click()
  await expect(page.getByLabel('Digit 1 of 6')).toBeVisible()
  await expect(
    page.getByText(/We emailed a six-digit code to second@example.invalid/)
  ).toBeVisible()
  await expect(page).toHaveURL(/\/sign-in\/email-code$/u)
  expect(submissions).toBe(1)
})
