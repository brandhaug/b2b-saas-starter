# Seed workspace

A deterministic workspace that boots the reference application with realistic state.

Canonical: /en/docs/getting-started/seed-workspace
Source: apps/web/content/docs/getting-started/seed-workspace.mdx
Language: en

The Seed Workspace is plain data in `packages/capabilities/src`. `seed-identity.ts`
defines `starter-lab`, the demo identity, and the owners, admins, and members.
`seed-fixture.ts` defines the API tokens, webhook endpoints, audit history, and
notifications.

The workspace has an active Team subscription, billed for its four members. The
Stripe IDs are invented. An active subscription blocks deletion, so use a
workspace you created yourself to try deleting one.

Visit [/demo](/demo) to browse the Reference Application without signing in.
The preview shows synthetic data in the application pages. You can open forms
and dialogs, but actions explain that they are unavailable in the preview.
Sign in to exercise real actions against your local database.

`seed-statements.ts` turns the data into SQL. Development databases, pull-request
previews, and tests that need demo data all load those statements.
`scripts/seed.ts` adds only the credential passwords. `pnpm run dev` imports the result on its first start.

`pnpm run db:seed` writes to the separate local D1 used by the compiled
end-to-end preview. Re-running resets fixture records; do not use it on a
database whose demo records you need to preserve.

The audit history and notifications mention a finished export, `exp_seed_ready`.
The seed has no export row for it, because there is no matching bucket artifact.
Request an export through the normal queue flow to get a download.

Browser code can import `seed-identity.ts`; the client build refuses the other
seed modules. See [Quickstart](/agent-docs/getting-started/quickstart.md) for the sign-in
credentials.
