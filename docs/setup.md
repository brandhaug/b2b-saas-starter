# Setup

## Local development

Requires the [Vite+ CLI](https://viteplus.dev) (`vp`), which provides the
pinned Node 26 runtime and pnpm. `.node-version` selects the exact runtime for
local commands and CI; `package.json` requires Node 26.13.0 or a later 26.x release.

To use the same version outside the repo, run `vp env install 26.13.0` and
`vp env default 26.13.0`. Check resolution with `vp env current` and `node --version`.

```bash
git clone git@github.com:brandhaug/b2b-saas-starter.git
cd b2b-saas-starter
vp install
cp .env.example .env
pnpm run dev
```

Open <http://localhost:3071>. The `.env` defaults support provider-light local development. Optional providers stay inactive until configured. The [optional providers guide](../apps/web/content/docs/getting-started/optional-providers.mdx) covers each provider: exact variables, where the values come from, and how to verify activation.

`pnpm run dev` prepares translations and the initial demo SQL, then runs
`alchemy dev --stage local`. Alchemy starts the web, API and background Workers
on ports 3071, 8787 and 8788, with one shared local D1 and local queues and
Durable Objects. No Cloudflare credentials are required. Set `DEV_WEB_PORT`,
`DEV_API_PORT` and `DEV_BACKGROUND_PORT` to use other ports. State and emulator
data live in this checkout's `.alchemy` directory. Production still uses the
Cloudflare state backend and the `prod` stage.

Open `/demo` to browse the Reference Application without signing in. The preview
uses synthetic data and the same page components as the authenticated app.
Forms and dialogs let visitors inspect the flows; submitting explains that the
preview does not perform the action. Use `/sign-in` and the seeded accounts below
to exercise real actions. The preview uses guest language preferences even when
you have an active account session.

For customer support, configure the optional [support destinations](deploying.md)
for `/help`. With no contact configured, the page says contact information is
unavailable and still lets users copy support details.

For transactional email, complete the [delivery-event setup and smoke test](email-delivery.md)
after configuring the sender domain.

## Toolchain upgrades

Read the target release notes and [migration guide](https://viteplus.dev/guide/migrate)
before changing toolchain dependencies. Keep the current manifests, lockfile and
installed packages until the target migrator can identify the old test runner.
Run the target CLI from the workspace root, for example:

```bash
pnpm dlx --package=vite-plus@1.8.0 vp migrate --no-interactive
vp install
pnpm run validate
```

Review every migration warning and the catalog, overrides, test configuration and
lockfile diff. `vp upgrade` updates the global CLI only. Keep the CI installer in
`.github/actions/setup/action.yml` aligned with the project release, including its
immutable commit and checksum described in [CI security](ci-security.md).

The current toolchain is Vite+ 1.8.0, with the `vite` alias pointing to
`@voidzero-dev/vite-plus-core@8.3.8001` and Vitest/coverage at 5.1.1. This includes the fix for
[the bundled launch-editor advisory](https://github.com/advisories/GHSA-698v-4r3x-3vcv)
affecting Vite+ through 1.0.0 and the Vitest server file-deny fix shipped in Vite+ 1.3.0.
The bundled browser/UI packages now use patched versions without overrides.
Keep these versions coordinated through the target
migrator; the existing React plugin remains compatible.

Vite+ pins its own `tsrs` and `oxlint`, and `@effect/tsgo` ships patched builds
for specific versions of both. After the migrator, set the catalog's `tsrs` to the
version `vite-plus` depends on, then pick an `@effect/tsgo` release whose
supported-versions table lists that `tsrs` and the bundled `oxlint`. The catalog
updater skips all three for this reason.

## Type checking

`pnpm run typecheck` uses the Rust TypeScript compiler, `tsrs`, across the
workspace. The catalog pins the same `tsrs` build Vite+ bundles for type-aware
linting. TypeScript remains installed for tools that consume its compiler API.

Effect diagnostics run in `pnpm run lint`, which is `effect-tsgo vp lint`. The
`@effect/tsgo` wrapper starts Vite+ with Effect-patched oxlint and tsrs builds
without modifying `node_modules`. `lint.config.ts` extends the package's `strict`
preset, so every default-enabled Effect rule is an error. Plain `vp lint` fails
with an unknown `effecttsgo` plugin, so run lint through the script or
`pnpm exec effect-tsgo vp lint`. Rule options such as the allowed unstable Effect
modules live on the `@effect/language-service` plugin entry in
`tsconfig.base.json`.

Verify compiler upgrades with `vp install --frozen-lockfile` and `pnpm run check`.

## Validation

Install the three browser engines once, then run the final validation command:

```bash
pnpm -C apps/web exec playwright install chromium firefox webkit
pnpm run validate
```

Validation runs `check`, build, and E2E. It
migrates and seeds the local demo database and needs process/port access for
Workers D1. E2E builds the web app into `apps/web/dist-e2e` and starts a fresh
preview server on port 3097 against the seeded local database. Set `E2E_PORT`
to an unused port when validating several worktrees concurrently.

For browser debugging against Alchemy, use
`E2E_SERVER=dev pnpm run test:e2e`. Tests that inspect compiled assets still
require the compiled preview. The default compiled preview avoids Vite
transforms during tests. CI runs two file-level shards, each with its own local
D1 and two browser workers. Each shard uploads a JSON timing report at
`playwright-report/results.json` alongside failure traces. Login, passkey, and
session-revocation tests authenticate afresh; ordinary owner UI tests reuse a
qualified session per worker in fresh browser contexts.

Browser assertions and server startup run once, locally and in CI. Playwright
retains traces from the original failed attempt; `playwright-report/results.json`
records outcomes. Explicit diagnostic retries still fail the run if a test is
flaky. Fix the cause before rerunning instead of raising timeouts or hiding a
failure with suite retries. Playwright owns its web-server process tree and stops
only that tree. CI loads Playwright in-process with a small signal adapter that
routes SIGTERM through the runner's SIGINT cleanup path.
Tooling must retain spawned process handles or verified process
ownership, never use executable-name cleanup such as `pkill -f workerd`.
The optional registry audit, `node .github/scripts/run-check.ts audit`, separately
retains three attempts with a one-minute pause.

`pnpm run test:e2e:alchemy` runs the focused sign-in, workspace and persistent
conversation smoke tests against Alchemy. Validation and a dedicated CI job
run this too. Validation uses ports 3097, 8797 and 8798 for the Alchemy run;
override `E2E_PORT`, `DEV_API_PORT` and `DEV_BACKGROUND_PORT` when needed.

CI runs web, capabilities, and the remaining workspace tests in separate jobs.
Script tests run with the remaining packages. Test jobs cache their own task
results and Vitest result metadata for the current lockfile.
Capabilities and email-delivery exclude generated coverage files and pnpm's
generated install metadata from task inputs. They explicitly track the root
lockfile and workspace configuration, and retain automatic source and dependency
tracking. To inspect a
cache miss locally, run `vp run --last-details` immediately after the test task.

## Database

Alchemy applies migrations and imports the demo seed automatically on the first
`pnpm run dev`. It keeps `.alchemy/local-seed.sql` unchanged on later starts,
so restarting does not overwrite edited demo data. To reseed, stop development,
remove that seed file, and start again. Alchemy imports the regenerated SQL
when its content changes.

The app needs this database, but not a Cloudflare account. A Worker without a `DB`
binding still answers `/health` and public pages, while every capability call fails
with `CapabilityUnavailable`. Vitest suites use neither local database: they provision
their own migrated D1, and suites that need demo data load the same seed SQL into it.

The compiled E2E preview and database CLI tests use a separate Miniflare database:

```bash
pnpm run db:migrate:local  # apply migrations to the compiled-preview/test D1
pnpm run db:seed           # seed that database, not Alchemy development
```

Seeding also creates two credential accounts so the authenticated area is reachable:

| Email                  | Password                | Roles                                         |
| ---------------------- | ----------------------- | --------------------------------------------- |
| `demo@starter.local`   | `demo-starter-password` | System admin (`/admin`) + `starter-lab` owner |
| `engineer@example.com` | `demo-starter-password` | `starter-lab` member                          |

Use the member account to check permission-limited pages and the owner account
to manage workspace settings.

The demo owner must complete [privileged authentication](strong-authentication.md) before opening System Admin or Workspace pages. Confirm the password at `/verify-authentication`, enroll a factor in Account security, then verify it. Browser tests enroll a disposable virtual passkey through the real auth flow.

Sign in at `/sign-in` with these credentials. Alchemy supplies the real `DB`
and `ASSISTANT_CONVERSATIONS` bindings to the web Worker, including current
session checks. No model credentials are needed to create, list, read or delete
conversations; generation needs a configured provider. D1 and conversation data
survive restarts under `.alchemy/local`. The compiled E2E preview keeps its
separate native host and storage under `packages/db/.wrangler/state/v3`.

Schema changes: edit the owning file in `packages/db/src/schema/`, then `pnpm run db:generate` to emit a migration.

To discard disposable Alchemy development data after a schema reset or migration
squash, stop development, remove `.alchemy/local` and `.alchemy/state/b2b-saas-starter/local`,
then run `pnpm run dev`. Keep other stages' state intact.

To reset the separate compiled-preview/test database:

```bash
rm -rf packages/db/.wrangler/state/v3/d1
pnpm run db:migrate:local
pnpm run db:seed
```

Restart any compiled E2E preview afterwards so its host re-attaches the binding.

`db:migrate:local` / `db:migrate:remote` run `packages/db/scripts/migrate.ts`, which applies drizzle-kit's folder-style migrations (`packages/db/migrations/<timestamp_name>/migration.sql`) through `wrangler d1 execute` and records folder names in `d1_migrations` so re-runs skip already-applied migrations. This script originally addressed Wrangler's flat-only discovery. Current Wrangler supports nested migration patterns, but records relative SQL paths instead of the repo's folder names. Keep using the repository scripts to preserve bookkeeping identity.

The background Vitest pool uses the plugin's nested-pattern reader for SQL parsing. Its config-time adapter takes names and ordering from `packages/db/src/migrations-fs.ts`, as the migration, baseline and test-database tools do, and rejects discovery mismatches. The plugin remains a test-only dependency. To verify committed SQL equivalence and workerd bookkeeping, run `pnpm -C packages/i18n generate` then `pnpm -C apps/background exec vp test run src/migrations.test.ts src/migrations.pool.test.ts`.

`db:generate` reads the local TypeScript schema. Remote migration commands use
Wrangler credentials (`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, or an
authenticated Wrangler session). Drizzle Kit commands that connect directly to
remote D1 use the credentials in `packages/db/drizzle.config.ts`.

## Remove a feature

[`features.json`](../features.json) lists the features a fork can delete. To remove
workspace export, commit your work and run:

```sh
pnpm run feature:remove workspace-exports
pnpm run db:generate --name drop_workspace_exports
pnpm -C apps/web docs:generate
pnpm run format
pnpm run check
```

The second command writes the migration that drops the feature's tables. Applying
it deletes their rows.

The command does not edit prose. It lists the docs that link to a deleted file.
Search for other mentions with `git grep -iE 'workspace[ _-]?export'`, and drop the
feature's `exports` entry from `packages/capabilities/package.json`.
[ADR 0078](adr/0078-removable-features.md) explains the approach.

For a deployed app, removing workspace export also needs:

1. Deploy the removal before you rerun bootstrap. The deploy deletes the bucket
   and every stored archive, and needs the token's R2 access to do it. Bootstrap
   then drops that access.
2. [Approve retention again](retention.md#operator-commands). The export window is
   part of the approved policy, so cleanup stops until the new policy is approved.

## Agent skills

The `implement` workflow is included in the repo. Install its supporting skills
with `pnpm run skills:setup` using Node 26 and Git.
See [shared skills](./agents/skills.md) for discovery, licenses, and updates.

## Deploying

Follow [deploying.md](deploying.md) for Alchemy, Cloudflare credentials, GitHub
Actions, and deployment verification. Before customer use, configure
[monitoring and recovery](operations.md) and complete the isolated drill.
