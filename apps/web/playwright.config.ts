import { defineConfig, devices } from '@playwright/test'
import { previewAuthSecret } from './e2e/test-isolation'

const port = Number(process.env.E2E_PORT ?? 3071)
const baseURL = `http://localhost:${port}`
const devServer = process.env.E2E_SERVER === 'dev'
const serverEnv = {
  DEV_WEB_PORT: String(port),
  BETTER_AUTH_URL: baseURL,
  BETTER_AUTH_TRUSTED_ORIGINS: baseURL
}

export default defineConfig({
  testDir: './e2e',
  workers: process.env.CI ? 2 : '50%',
  reporter: [['list'], ['json', { outputFile: 'playwright-report/results.json' }]],
  // Multi-step authentication ceremonies and optional dev-server cold starts
  // share this budget. Built previews avoid transforms during browser tests.
  timeout: 90_000,
  // Hydration is setup: its Locator.waitFor calls use the test budget above.
  // Assertions after the page becomes interactive keep this shorter deadline.
  expect: { timeout: Number(process.env.E2E_EXPECT_TIMEOUT ?? 5000) },
  // Keep the original failure observable; diagnosis must not depend on a retry.
  retries: 0,
  failOnFlakyTests: true,
  use: {
    baseURL,
    trace: 'retain-on-failure'
  },
  webServer: {
    // --strictPort: without it Vite silently serves on 3072 when :3071 is
    // taken, and the readiness probe below polls :3071 until the webServer
    // timeout — a three-minute hang whose only symptom is a missing banner.
    // Fail fast instead so the cause is visible.
    command: devServer
      ? 'pnpm run dev'
      : `pnpm run build:e2e && pnpm run serve:e2e --port ${port} --strictPort`,
    url: baseURL,
    // Keep the preview and verification-token fixture on the same secret
    // even if Vite loads a different one from the repository's .env.
    env: devServer
      ? serverEnv
      : {
          ...serverEnv,
          BETTER_AUTH_SECRET: previewAuthSecret
        },
    // Locally a dev server on :3071 is usually already running and reusing it
    // saves a cold start. CI always starts its own: a process still holding
    // the port there is a leak from an earlier step, and silently testing
    // against it would hide the real state of the branch.
    reuseExistingServer: devServer && !process.env.CI,
    // Includes the build and local D1 proxy startup.
    timeout: Number(process.env.E2E_STARTUP_TIMEOUT ?? 180_000),
    // Vite writes its ready banner and the D1 attach notice to stdout, which
    // Playwright drops by default. Without them a startup timeout says only
    // that the URL never answered.
    stdout: 'pipe'
  },
  projects: [
    {
      name: 'authentication',
      testMatch: /authentication\.setup\.ts/,
      teardown: 'authentication-cleanup'
    },
    {
      name: 'authentication-cleanup',
      testMatch: /authentication\.teardown\.ts/
    },
    {
      name: 'chromium',
      dependencies: ['authentication'],
      use: { ...devices['Desktop Chrome'] }
    },
    {
      name: 'firefox',
      // Browser projects share the disposable demo account and passkey names.
      // Finish each browser before the next reuses its credentials/counters.
      // Playwright runs dependencies in full on every shard. In CI, Chromium
      // already ran against separate databases and must stay out of this job.
      dependencies:
        process.env.E2E_CROSS_BROWSER_ONLY === '1'
          ? ['authentication']
          : ['authentication', 'chromium'],
      testMatch:
        /(?:passkeys|strong-authentication|auth-request-ownership|toast-accessibility)\.spec\.ts/,
      use: { ...devices['Desktop Firefox'] }
    },
    {
      name: 'webkit',
      dependencies: ['authentication', 'firefox'],
      testMatch:
        /(?:passkeys|strong-authentication|auth-request-ownership|toast-accessibility)\.spec\.ts/,
      use: { ...devices['Desktop Safari'] }
    }
  ]
})
