import { defineConfig } from 'vite-plus'

export default defineConfig({
  run: {
    tasks: {
      'test:coverage': {
        command: 'vp test run --coverage',
        cache: {
          // Coverage temp files and pnpm's fresh-install prunedAt timestamp
          // change between runs. Track dependency changes through the lockfile
          // and workspace configuration while retaining automatic source tracking.
          input: [
            { auto: true },
            { pattern: '!node_modules/.modules.yaml', base: 'workspace' },
            { pattern: 'pnpm-lock.yaml', base: 'workspace' },
            { pattern: 'pnpm-workspace.yaml', base: 'workspace' },
            '!coverage/**'
          ]
        }
      }
    }
  },
  test: {
    coverage: {
      provider: 'v8',
      reporter: ['text-summary'],
      include: ['src/**/*.ts'],
      // The service needs a database, so the capabilities package runs its
      // contract on D1 and measures these modules against its own thresholds.
      // Package-local coverage measures the pure delivery transitions.
      exclude: [
        'src/**/*.test.ts',
        'src/email-delivery.ts',
        'src/email-delivery.internal.ts',
        'src/email-delivery.live.ts',
        'src/email-delivery.contract.ts'
      ],
      thresholds: {
        lines: 86,
        statements: 85,
        functions: 82,
        branches: 74
      }
    }
  }
})
