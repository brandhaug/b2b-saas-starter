# B2B SaaS Starter

Cloudflare-first B2B SaaS starter. Public site explains the repo; app demonstrates workspaces.

[CONTEXT.md](./CONTEXT.md) holds the domain language, [ARCHITECTURE.md](./ARCHITECTURE.md) the system map and security model, [DESIGN.md](./DESIGN.md) the visual identity, [docs/adr](./docs/adr) the decisions.

## Project posture

No production users. Refactor freely, rename, and drop stored shapes. No backwards compatibility, deprecation paths, or old-data shims.

For issue/spec implementation, follow the [implement skill](.agents/skills/implement/SKILL.md). For ticket context, read [issue-tracker.md](docs/agents/issue-tracker.md).

## Intent Node Index

| Area              | Intent Node                                                                                              |
| ----------------- | -------------------------------------------------------------------------------------------------------- |
| Web app           | [apps/web/AGENTS.md](apps/web/AGENTS.md)                                                                 |
| API worker        | [apps/api/AGENTS.md](apps/api/AGENTS.md)                                                                 |
| Background worker | [apps/background/AGENTS.md](apps/background/AGENTS.md)                                                   |
| HTTP contract     | [packages/api/AGENTS.md](packages/api/AGENTS.md)                                                         |
| Billing           | [packages/capabilities/src/billing/AGENTS.md](packages/capabilities/src/billing/AGENTS.md)               |
| Email delivery    | [packages/capabilities/src/email-delivery/AGENTS.md](packages/capabilities/src/email-delivery/AGENTS.md) |
| Capabilities      | [packages/capabilities/AGENTS.md](packages/capabilities/AGENTS.md)                                       |
| Database          | [packages/db/AGENTS.md](packages/db/AGENTS.md)                                                           |
| Authentication    | [packages/auth/AGENTS.md](packages/auth/AGENTS.md)                                                       |
| Authorization     | [packages/authz/AGENTS.md](packages/authz/AGENTS.md)                                                     |
| Email             | [packages/email/AGENTS.md](packages/email/AGENTS.md)                                                     |
| Assistant         | [packages/ai/AGENTS.md](packages/ai/AGENTS.md)                                                           |
| Environment       | [packages/env/AGENTS.md](packages/env/AGENTS.md)                                                         |
| Observability     | [packages/logger/AGENTS.md](packages/logger/AGENTS.md)                                                   |
| Failures          | [packages/failure/AGENTS.md](packages/failure/AGENTS.md)                                                 |
| Rate limiting     | [packages/rate-limit/AGENTS.md](packages/rate-limit/AGENTS.md)                                           |
| Localization      | [packages/i18n/AGENTS.md](packages/i18n/AGENTS.md)                                                       |
| Lint rules        | [packages/oxlint-plugin/AGENTS.md](packages/oxlint-plugin/AGENTS.md)                                     |

## Setup

Use [Vite+](https://viteplus.dev) for pinned Node and pnpm. Install with `vp install`; use `vp run`, `vp fmt`, and `pnpm run lint` (`effect-tsgo vp lint`). For toolchain updates, follow [the upgrade procedure](docs/setup.md#toolchain-upgrades); `vp upgrade` updates only the global CLI.

Run `pnpm run check` before committing and after `check:fix`; the pre-commit hook only formats. Run `pnpm run validate` before PR handoff; see [prerequisites](docs/setup.md#validation). For Codex, Claude Code, or OpenCode skills, follow [shared skills setup](docs/agents/skills.md).

## Rules

Read [code conventions](docs/agents/code-conventions.md) when writing or reviewing source.

1. Effect v4 typed errors, services, schemas, and HTTP API contracts for application behavior.
2. Business use cases live in `packages/capabilities`, including billing and transactional email evidence. Route handlers and UI components do not duplicate behavior.
3. Provider-light local development: an optional provider whose env vars are unset stays inactive instead of failing the app. D1 is not optional: without a `DB` binding, capabilities fail with `CapabilityUnavailable`.
4. Cloudflare-first primitives: Workers, D1, Queues, Email, Turnstile, Workers AI, Alchemy.
5. Borrow interaction patterns from other products, never their domain language.
6. No new architecture (games, PWA, realtime, Durable Objects) without a starter use case.
7. Declaration merges belong in `.d.ts`; module declarations need a top-level import.
8. The Seed Workspace is plain data. In `packages/capabilities/src`, `seed-identity.ts` owns `usr_demo` / `starter-lab` and the members, `seed-fixture.ts` owns the remaining rows, and `seed-statements.ts` is the one path into a database, for development and tests alike. `scripts/seed.ts` adds only the password.

## Testing

- After a change, run `pnpm run test:affected` (Vitest `--since-last-run`). Before opening a PR, run `pnpm run test:changed` (tests affected by changes against `origin/master`). Run the full `pnpm run test` once before finishing; `pnpm run check` includes it.
- NEVER write unit tests after you write code.
- Highly prefer E2E tests as the sole testing mechanism. Use them to verify complex features work. At the end of E2E tests, produce a verifiable and repeatable artifact with the reproduction command and observed results.
- If you must test a system in isolation, FIRST write all the ways it could fail, THEN write the code.
- Prefer tests that verify observable behavior across real boundaries. Avoid tests that merely repeat implementation details or assert mocked delegation. Before removing a test, map its meaningful assertions to retained or replacement coverage. Keep focused security, concurrency, failure-injection, and capability contract tests when E2E cannot cover them reliably.
- Synchronize concurrent tests with `Deferred`, `Queue`, explicit events, or worker drains. Gate the contested boundary and await completion; sleeps, repeated `yieldNow`, and elapsed-time assertions do not prove ordering. Use `TestClock` for time-dependent behavior, and scope forked fibers so failures release them.
- Browser tests wait for observable readiness and assert visible state with Playwright locators. SSR visibility alone does not prove hydration. Diagnose flakes from first-attempt evidence; do not repair them by adding retries or increasing timeouts. Existing runner deadlines remain failure bounds.

## Agent execution

Read only the intent nodes and skill branches needed for the task. Save verbose command output to a log and inspect summaries and failures.

Update docs and ADRs in place; follow [documentation maintenance](CONTRIBUTING.md#keep-documentation-current).

## Commit & Release Conventions

- Create/update PR bodies from [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md), the final diff, and observed validation. Remove prompts and unused optional sections; pass the completed body via `--body-file`.
- Commits and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/) (`type(scope): subject`); PR Gate rejects non-conforming titles. Breaking changes use `!` or a `BREAKING CHANGE:` footer.
