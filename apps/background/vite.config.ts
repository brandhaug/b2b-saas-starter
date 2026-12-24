import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { configDefaults, defineConfig } from 'vite-plus'

import { readPoolMigrations } from './migrations.config.ts'
import {
  productionStage,
  stageResourceNames,
  workerCompatibility,
  queueBindingKeys
} from '../../infra/bindings.ts'

// Two projects, one file set each: the existing `*.test.ts` suites keep the
// plain Node runner they run under today, and only the `*.pool.test.ts`
// suites move into the workers pool (`@cloudflare/vitest-plugin`), so
// the pool's workerd startup cost never touches the rest of the suite.
//
// Plugin 1.2+ reads nested Drizzle SQL at config time. The adapter retains the
// shared loader's folder names/order for applyD1Migrations bookkeeping.
// oxlint-disable-next-line effect/noAsyncFunction -- Node config-time plugin API
const migrations = await readPoolMigrations()

export default defineConfig({
  run: {
    tasks: {
      'test:coverage': {
        command: 'vp test run --coverage',
        cache: {
          // Keep reports and pnpm install timestamps out of source inputs.
          input: [
            { auto: true },
            { pattern: '!node_modules/.modules.yaml', base: 'workspace' },
            { pattern: 'pnpm-lock.yaml', base: 'workspace' },
            { pattern: 'pnpm-workspace.yaml', base: 'workspace' },
            '!coverage/**'
          ],
          output: ['coverage/**']
        }
      }
    }
  },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts', 'src/test-pool.ts'],
      // Report-only baseline across Node and workerd. No coverage gate yet.
      reportsDirectory: 'coverage'
    },
    // Vitest v4 compatibility: keep separate Vite servers for inline projects.
    // Remove when plugins and config hooks can run once for shared projects.
    // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
    // https://vitest.dev/guide/migration/#inline-projects-share-the-vite-server-by-default
    sharedViteServer: false,
    projects: [
      {
        // Vitest v4 compatibility: keep this inline project independent of the root config.
        // Remove to inherit root options, including plugins and setup files.
        // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
        // https://vitest.dev/guide/migration/#inline-projects-inherit-the-root-config-by-default
        extends: false,
        test: {
          name: 'background',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.pool.test.ts', ...configDefaults.exclude]
        }
      },
      {
        // Vitest v4 compatibility: keep this inline project independent of the root config.
        // Remove to inherit root options, including plugins and setup files.
        // https://viteplus.dev/guide/vitest-v5#remove-unneeded-compatibility-settings
        // https://vitest.dev/guide/migration/#inline-projects-inherit-the-root-config-by-default
        extends: false,
        plugins: [
          cloudflareTest({
            // Isolated handler fixtures. Full-stack wiring belongs to Alchemy.
            miniflare: {
              compatibilityDate: workerCompatibility.date,
              compatibilityFlags: [...workerCompatibility.flags],
              d1Databases: ['DB'],
              // #region feature:workspace-exports
              r2Buckets: ['WORKSPACE_EXPORT_BUCKET'],
              // #endregion feature:workspace-exports
              queueProducers: {
                [queueBindingKeys.webhookQueue]:
                  stageResourceNames(productionStage).webhookQueue,
                [queueBindingKeys.billingQueue]:
                  stageResourceNames(productionStage).billingQueue,
                [queueBindingKeys.notificationEmailQueue]:
                  stageResourceNames(productionStage).notificationEmailQueue
              },
              durableObjects: {
                ASSISTANT_CONVERSATIONS: {
                  className: 'WorkspaceAssistantConversation',
                  scriptName: stageResourceNames(productionStage).worker('web')
                }
              },
              bindings: { TEST_MIGRATIONS: migrations },
              // These queue suites never access private conversations. Resolve the
              // cross-worker namespace and fail loudly if a queue path starts doing so;
              // the actual SQLite host has its own native tests in apps/web.
              workers: [
                {
                  name: stageResourceNames(productionStage).worker('web'),
                  modules: true,
                  script: `import { DurableObject } from 'cloudflare:workers';
                    export class WorkspaceAssistantConversation extends DurableObject {
                      fetch() { throw new Error('Unexpected conversation access in queue regression'); }
                    }`,
                  durableObjects: {
                    ASSISTANT_CONVERSATIONS: {
                      className: 'WorkspaceAssistantConversation',
                      useSQLite: true
                    }
                  }
                }
              ]
            }
          })
        ],
        test: {
          name: 'background-pool',
          include: ['src/**/*.pool.test.ts']
        }
      }
    ]
  }
})
