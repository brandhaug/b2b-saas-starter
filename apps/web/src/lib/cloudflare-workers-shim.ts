// Local-dev stand-in for the `cloudflare:workers` module (aliased in
// vite.config.ts when B2B_STARTER_USE_WORKERS_SHIM=1 or in vitest).
// `DB` is intentionally undefined: capabilities fail with
// `CapabilityUnavailable`, and auth surfaces a descriptive error only if a
// query actually executes. Tests that read data bind a seeded D1 through
// `src/test/seeded-worker-env.ts`.
export const env = {
  BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET ?? 'local-dev-secret',
  BETTER_AUTH_URL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3071',
  BETTER_AUTH_TRUSTED_ORIGINS:
    process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? 'http://localhost:3071',
  // Optional provider env: passed through so local dev matches what a
  // deployed worker receives.
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  SECURITY_EVIDENCE_URL: process.env.SECURITY_EVIDENCE_URL,
  SECURITY_EVIDENCE_TOKEN: process.env.SECURITY_EVIDENCE_TOKEN,
  CLOUDFLARE_WEB_ANALYTICS_TOKEN: process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN,
  PRIVACY_CONTROLLER_NAME: process.env.PRIVACY_CONTROLLER_NAME,
  PRIVACY_CONTACT_EMAIL: process.env.PRIVACY_CONTACT_EMAIL,
  CLOUDFLARE_EMAIL_FROM: process.env.CLOUDFLARE_EMAIL_FROM,
  TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
  TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
  // Social sign-in provider env: passed through so local dev matches what a
  // deployed worker receives. Unset/absent keeps the provider out of the
  // Better Auth config and its button off the auth screens.
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
  GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
  // Assistant provider env: passed through so local dev matches what a
  // deployed worker receives. Unset/absent leaves the mock provider active.
  WORKERS_AI_ENABLED: process.env.WORKERS_AI_ENABLED,
  ASSISTANT_RESOURCE_URL: process.env.ASSISTANT_RESOURCE_URL,
  ASSISTANT_DEADLINE_MS: process.env.ASSISTANT_DEADLINE_MS,
  ASSISTANT_INPUT_TOKENS: process.env.ASSISTANT_INPUT_TOKENS,
  ASSISTANT_OUTPUT_TOKENS: process.env.ASSISTANT_OUTPUT_TOKENS,
  ASSISTANT_ACTIVE_LIMIT: process.env.ASSISTANT_ACTIVE_LIMIT,
  ASSISTANT_RATE_LIMIT: process.env.ASSISTANT_RATE_LIMIT,
  ASSISTANT_PROVIDER_CONTEXT_TOKENS: process.env.ASSISTANT_PROVIDER_CONTEXT_TOKENS,
  ASSISTANT_PROVIDER_OUTPUT_TOKENS: process.env.ASSISTANT_PROVIDER_OUTPUT_TOKENS,

  OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  OPENAI_MODEL_ID: process.env.OPENAI_MODEL_ID,
  // Observability: with an OTLP endpoint set, `pnpm run dev` exports traces,
  // metrics, and the canonical log records to a local collector exactly as a
  // deployed worker does. Unset, the console JSON event is the whole story.
  OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTEL_EXPORTER_OTLP_ENDPOINT,
  OTEL_EXPORTER_OTLP_HEADERS: process.env.OTEL_EXPORTER_OTLP_HEADERS,
  // MCP OAuth (ADR 0068): the API worker's `/mcp` URL access tokens are bound
  // to. Passed through raw — the local default lives in `auth-runtime.ts`
  // (`LOCAL_MCP_RESOURCE`), this shim's one owner for it; `MCP_OAUTH_ISSUER`
  // is the API worker's var, not this one's, and only rides along so the shim
  // mirrors the deployed env shape.
  MCP_RESOURCE_URL: process.env.MCP_RESOURCE_URL,
  MCP_OAUTH_ISSUER: process.env.MCP_OAUTH_ISSUER,
  SERVICE_VERSION: process.env.SERVICE_VERSION,
  GIT_COMMIT_SHA: process.env.GIT_COMMIT_SHA,
  ENVIRONMENT: process.env.ENVIRONMENT,
  MAINTENANCE_MODE: process.env.MAINTENANCE_MODE,
  // #region feature:workspace-exports
  // Workspace export (ADR 0055): where signed download links point. Unset,
  // the web app assumes the API worker's local dev port.
  API_PUBLIC_URL: process.env.API_PUBLIC_URL,
  // #endregion feature:workspace-exports
  SUPPORT_EMAIL: process.env.SUPPORT_EMAIL,
  SUPPORT_HELPDESK_URL: process.env.SUPPORT_HELPDESK_URL,
  SUPPORT_HELP_CENTER_URL: process.env.SUPPORT_HELP_CENTER_URL,
  // #region feature:workspace-exports
  WORKSPACE_EXPORT_BUCKET: process.env.WORKSPACE_EXPORT_BUCKET,
  // #endregion feature:workspace-exports
  // Seat-sync queue: unwired outside a real deployment — membership
  // mutations publish nothing and the provider webhook reconciles instead.
  BILLING_QUEUE: undefined,
  DB: undefined,
  NOTIFICATION_EMAIL_QUEUE: undefined
}
