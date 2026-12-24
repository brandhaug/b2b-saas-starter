# Per-capability Effect services

Each capability exposes one Effect service with one adapter, Live, over Drizzle and D1. Consumers compose exported layers instead of reaching into storage. This keeps transport code independent of storage without hiding every use case behind one workspace service.

Development and tests run that same adapter against a local D1 filled with the [Seed Workspace](./0017-deterministic-seed-workspace.md). A missing `DB` binding never selects substitute data: every query fails, and capabilities return `CapabilityUnavailable`. Routes that do not query, such as `/health` and the public pages, still answer.

## Why one adapter

An earlier design paired each Live adapter with an in-memory one. Every rule, including errors, ordering, authorization inputs, and mutation effects, had two implementations that had to be kept in step by hand. The in-memory copy also hid real differences. Billing resolved the demo workspace to Starter on D1 while the in-memory adapter said Team, and a notification aimed at a user outside the workspace was emailed on D1 but dropped in memory. Tests passed against behavior no deployment had.

Rules that need no storage, such as transition tables and validators, are pure functions beside the service. The adapter uses them, and tests can call them without a database. Contract cases (`*.contract.ts`) are named lists of behavior that a D1 suite runs.

## Cost

The app cannot run without a local database. It needs no network or Cloudflare account, because `pnpm run dev` migrates and seeds one. D1-backed suites start a workerd process and apply every migration, so they are slower than in-memory suites.

Optional providers are unaffected: with their configuration unset they stay inactive.
