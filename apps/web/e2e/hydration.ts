import { type Page } from '@playwright/test'

export async function waitForHydration(page: Page): Promise<void> {
  // The shell renders before hydration. For example, SSR shows saved-history
  // loading before the client can start the conversation socket.
  await page
    .locator('header [data-slot="select-trigger"]:enabled')
    .waitFor({ state: 'attached' })
}
