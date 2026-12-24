import { type WebhookQueueMessage } from '@b2b-saas-starter/capabilities/developer-platform/webhook-publisher'
// #region feature:workspace-exports
import { type WorkspaceExportQueueMessage } from '@b2b-saas-starter/capabilities/exports/workspace-export'
// #endregion feature:workspace-exports
import { TestD1 } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { SeedWorkspaceDatabase } from '@b2b-saas-starter/capabilities/testing/seed-workspace'
import { Database } from '@b2b-saas-starter/db/service'
import { env } from 'cloudflare:workers'
import { Effect, ManagedRuntime } from 'effect'
import { afterAll } from 'vite-plus/test'

/**
 * A provisioned Worker `env` for suites that drive server handlers: `DB` holds
 * the Seed Workspace on a local D1, and its queues record
 * what they are sent. Import it above the handler imports, because
 * `lib/capabilities.ts` reads its bindings once, at module scope. In a suite
 * that also imports `./qualified-session`, that import comes first: this one
 * loads the capability graph its mock has to intercept.
 *
 * One database per test file. Writes persist across the file's cases, so a case
 * that mutates needs a row no other case depends on.
 */
const runtime = ManagedRuntime.make(SeedWorkspaceDatabase)

export const { d1: seededD1, db: seededDatabase } = await runtime.runPromise(
  Effect.all({ d1: TestD1, db: Database })
)

export const webhookQueueMessages: Array<WebhookQueueMessage> = []
// #region feature:workspace-exports
export const exportQueueMessages: Array<WorkspaceExportQueueMessage> = []
// #endregion feature:workspace-exports

Object.assign(env, {
  DB: seededD1,
  WEBHOOK_QUEUE: {
    send: async (message: WebhookQueueMessage) => {
      webhookQueueMessages.push(message)
    },
    sendBatch: async (messages: Iterable<{ readonly body: WebhookQueueMessage }>) => {
      webhookQueueMessages.push(...Array.from(messages, ({ body }) => body))
    }
  },
  // #region feature:workspace-exports
  WORKSPACE_EXPORT_QUEUE: {
    send: async (message: WorkspaceExportQueueMessage) => {
      exportQueueMessages.push(message)
    }
  },
  // No suite here builds an archive; the binding only has to be present for
  // exports to report themselves available.
  WORKSPACE_EXPORT_BUCKET: { put: async () => {}, get: async () => null }
  // #endregion feature:workspace-exports
})

afterAll(() => runtime.dispose())

/** Runs one SQL statement against the suite's database, for fixture rows. */
export async function executeSql(
  sql: string,
  ...values: ReadonlyArray<string | number | null>
): Promise<void> {
  await seededD1
    .prepare(sql)
    .bind(...values)
    .run()
}

/** An account outside the Seed Workspace, for actors no fixture row names. */
export async function insertUser(id: string, role: 'user' | 'admin' = 'user') {
  await executeSql(
    'INSERT INTO user (id, name, email, role) VALUES (?, ?, ?, ?)',
    id,
    id,
    `${id}@fixture.test`,
    role
  )
}
