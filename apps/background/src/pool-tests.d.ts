/// <reference types="@cloudflare/vitest-plugin/types" />

// Ambient types for the workers-pool tests (`src/*.pool.test.ts`). The reference
// above declares `cloudflare:test`, including its queue message and result types.

// Keep import() inline. A top-level import would prevent this ambient Env merge.
type PoolEnv = {
 readonly WORKSPACE_EXPORT_BUCKET?: R2Bucket
  readonly TEST_MIGRATIONS: Array<{
    readonly name: string
    readonly queries: Array<string>
  }>
} & import('./queue-consumer.ts').Env

// Types the `env` binding from `cloudflare:workers` for the pool tests.
declare namespace Cloudflare {
  interface Env extends PoolEnv {}
}
