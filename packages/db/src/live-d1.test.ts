import { ApiTokenId, UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
import { Effect } from 'effect'
import { count, eq, getTableName, is, Table } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from '@effect/vitest'
import { provisionTestD1, type TestD1 } from './testing.ts'
import { Database, layerFromD1, type RawD1, batch, DbBatchError } from './service.ts'
import { schema } from './schema.ts'

const {
  apiTokens,
  notifications,
  user,
  workspaceInvitations,
  workspaceMembers,
  workspaces
} = schema

// These tests run against a real local D1 (workerd) with all committed
// migrations applied. They validate the schema and D1 semantics: migration SQL
// correctness, column mode round-trips, cascade deletes, and batch atomicity.

let test: TestD1
let dbLayer: ReturnType<typeof layerFromD1>

// getPlatformProxy boots a workerd process (~seconds) that the whole suite
// shares and must dispose afterwards. The suite lifecycle stays vitest's:
// `@effect/vitest`'s `layer(...)` would own the process as a scoped Layer,
// but it hands its callback a tester with no `live` (`MethodsNonLive`), and
// these tests read the real clock over workerd — so the hook is the port.
// oxlint-disable-next-line effect/noTestLifecycleHooks -- owns the workerd process
beforeAll(
  () =>
    provisionTestD1().then((instance) => {
      test = instance
      dbLayer = layerFromD1(test.d1)
      return instance.dispose
    }),
  60_000
)

function run<A, E>(effect: Effect.Effect<A, E, Database | RawD1>) {
  return Effect.provide(effect, dbLayer)
}

// Derived from the schema module, not hand-listed: a table added to
// `schema.ts` but missing from a migration must fail here, and a list restated
// by hand silently stops covering new tables (it omitted `two_factor`).
const schemaTableNames = Object.values(schema)
  .filter((value) => is(value, Table))
  .map((table) => getTableName(table))

const iso = '2026-07-03T09:00:00.000Z'

// Fixed instants for the plugin-owned timestamp columns. `Clock`/`DateTime`
// buys nothing here: these are fixture literals asserted by value, and the
// contract under test is that the column stores them as epoch integers.
// oxlint-disable-next-line effect/noGlobals -- fixture literal, not runtime time
const createdAtFixture = new Date('2026-08-15T09:00:00.000Z')
// oxlint-disable-next-line effect/noGlobals -- fixture literal, not runtime time
const expiresAtFixture = new Date('2026-08-17T09:00:00.000Z')

describe('migrations', () => {
  describe.each([
    {
      lookup: 'account by provider identity',
      query: "SELECT userId FROM account WHERE providerId = 'google' AND accountId = ?"
    },
    {
      lookup: 'pending invitation by normalized email',
      query:
        "SELECT id FROM workspace_invitations WHERE workspaceId = 'workspace' AND lower(trim(email)) = ? AND status = 'pending'"
    },
    {
      lookup: 'notifications for an account',
      query: 'SELECT id FROM notifications WHERE user_id = ?'
    },
    {
      lookup: 'SSO connections for an account',
      query: 'SELECT id FROM workspace_sso_connections WHERE userId = ?'
    },
    {
      lookup: 'pending billing notices for a workspace',
      query:
        'SELECT * FROM billing_notices WHERE workspace_id = ? AND delivered_at IS NULL'
    },
    {
      lookup: 'resources for an OAuth client',
      query: 'SELECT id FROM oauth_client_resource WHERE clientId = ?'
    }
  ])('$lookup', ({ query }) => {
    it.live('uses an indexed search', () =>
      Effect.gen(function* () {
        const plan = yield* Effect.promise(() =>
          test.d1
            .prepare(`EXPLAIN QUERY PLAN ${query}`)
            .bind('lookup-id')
            .all<{ detail: string }>()
        )
        expect(plan.results.some((row) => row.detail.startsWith('SEARCH '))).toBe(true)
        expect(plan.results.some((row) => row.detail.startsWith('SCAN '))).toBe(false)
      })
    )
  })

  it.live('allows only one owner per provider identity without an issuer', () =>
    run(
      Effect.gen(function* () {
        const db = yield* Database
        const first = UserId.make('account-first')
        const second = UserId.make('account-second')
        yield* db.insert(user).values([
          { id: first, name: 'First', email: 'first@identity.test' },
          { id: second, name: 'Second', email: 'second@identity.test' }
        ])
        yield* db.insert(schema.account).values([
          {
            id: 'first-google',
            userId: first,
            providerId: 'google',
            accountId: 'shared'
          },
          {
            id: 'second-github',
            userId: second,
            providerId: 'github',
            accountId: 'shared'
          }
        ])
        yield* Effect.promise(() =>
          expect(
            test.d1
              .prepare(
                "INSERT INTO account (id,userId,providerId,accountId) VALUES ('second-google',?,'google','shared')"
              )
              .bind(second)
              .run()
          ).rejects.toThrow(
            'UNIQUE constraint failed: account.providerId, account.accountId'
          )
        )
      })
    )
  )

  it.live('rejects audit inserts that omit invocation provenance', () =>
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        expect(
          test.d1
            .prepare(
              "INSERT INTO audit_events (id, event_type, target_type, created_at) VALUES ('aud_missing_actor', 'api_token.created', 'api_token', '2026-09-06T12:00:00.000Z')"
            )
            .run()
        ).rejects.toThrow('NOT NULL constraint failed: audit_events.actor_type')
      )
      const row = yield* Effect.promise(() =>
        test.d1
          .prepare("SELECT id FROM audit_events WHERE id = 'aud_missing_actor'")
          .first()
      )
      expect(row).toBeNull()
    })
  )

  it.live('create every table the schema declares', () =>
    Effect.gen(function* () {
      const rows = yield* Effect.promise(() =>
        test.d1
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all<{ name: string }>()
      )
      const tables = new Set(rows.results.map((row) => row.name))
      expect(schemaTableNames.length).toBeGreaterThan(0)
      for (const table of schemaTableNames) {
        expect(tables, `missing table ${table}`).toContain(table)
      }
    })
  )

  // The organization plugin reads these tables by its own field names. A
  // column the plugin expects but the migration never created is invisible
  // until a plugin endpoint runs, so assert the contract here instead.
  describe.each([
    {
      table: 'workspaces',
      columns: [
        'id',
        'name',
        'slug',
        'logo',
        'metadata',
        'planId',
        'createdAt',
        'updatedAt'
      ]
    },
    {
      table: 'workspace_members',
      columns: ['id', 'workspaceId', 'userId', 'role', 'createdAt']
    },
    {
      table: 'workspace_invitations',
      columns: [
        'id',
        'workspaceId',
        'email',
        'role',
        'status',
        'expiresAt',
        'createdAt',
        'inviterId'
      ]
    },
    // The plugin declares this field on `session` unconditionally.
    { table: 'session', columns: ['activeOrganizationId'] }
  ])('$table', ({ table, columns }) => {
    it.live('has the columns the organization plugin expects', () =>
      Effect.gen(function* () {
        const rows = yield* Effect.promise(() =>
          test.d1.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()
        )
        const actual = new Set(rows.results.map((row) => row.name))
        for (const column of columns) {
          expect(actual, `${table} is missing ${column}`).toContain(column)
        }
      })
    )
  })
})

describe('column modes over live D1', () => {
  it.live('round-trips JSON-mode text columns as parsed values', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_json_check'),
          slug: 'json-check',
          name: 'JSON check'
        })
        yield* database.insert(apiTokens).values({
          id: ApiTokenId.make('tok_json_check'),
          workspaceId: WorkspaceId.make('wrk_json_check'),
          name: 'JSON check',
          tokenPrefix: 'bsk_live_json',
          tokenHash: 'hash_json_check',
          scopes: ['read', 'write'],
          createdAt: iso
        })
        const rows = yield* database
          .select()
          .from(apiTokens)
          .where(eq(apiTokens.id, ApiTokenId.make('tok_json_check')))
        expect(rows[0]?.scopes).toEqual(['read', 'write'])
      })
    )
  )
})

// Workspace timestamps moved from ISO text to Better Auth's epoch integers.
// The column has to be an integer for the plugin's date handling to work, and
// a `Date` on the way back out for the starter's — assert both halves.
describe('workspace timestamps over live D1', () => {
  it.live('stores epoch integers and reads them back as Dates', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        const createdAt = createdAtFixture
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_epoch'),
          slug: 'epoch-check',
          name: 'Epoch check',
          createdAt,
          updatedAt: createdAt
        })
        const rows = yield* database
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_epoch')))
        expect(rows[0]?.createdAt).toEqual(createdAt)

        // Read around Drizzle to prove the stored value is a number, not text.
        const raw = yield* Effect.promise(() =>
          test.d1
            .prepare(
              'SELECT typeof(createdAt) AS kind, createdAt FROM workspaces WHERE id = ?'
            )
            .bind('wrk_epoch')
            .first<{ kind: string; createdAt: number }>()
        )
        expect(raw?.kind).toBe('integer')
        expect(raw?.createdAt).toBe(Math.floor(createdAt.getTime() / 1000))
      })
    )
  )

  it.live('defaults planId and stamps timestamps when the plugin omits them', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_default'),
          slug: 'default-check',
          name: 'Default check'
        })
        const rows = yield* database
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_default')))
        expect(rows[0]?.planId).toBe('starter')
        expect(rows[0]?.createdAt).toBeInstanceOf(Date)
      })
    )
  )
})

describe('referential integrity over live D1', () => {
  it.live('cascade-deletes workspace children when the workspace is removed', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_cascade'),
          slug: 'cascade-check',
          name: 'Cascade check'
        })
        yield* database.insert(user).values({
          id: UserId.make('usr_cascade'),
          email: 'cascade@live.test',
          name: 'Cascade'
        })
        yield* database.insert(workspaceMembers).values({
          id: UserId.make('mem_cascade'),
          workspaceId: WorkspaceId.make('wrk_cascade'),
          userId: UserId.make('usr_cascade'),
          role: 'owner'
        })
        yield* database.insert(workspaceInvitations).values({
          id: 'inv_cascade',
          workspaceId: WorkspaceId.make('wrk_cascade'),
          email: 'invitee@live.test',
          role: 'member',
          expiresAt: expiresAtFixture,
          inviterId: UserId.make('usr_cascade')
        })
        yield* database.insert(apiTokens).values({
          id: ApiTokenId.make('tok_cascade'),
          workspaceId: WorkspaceId.make('wrk_cascade'),
          name: 'Cascade token',
          tokenPrefix: 'bsk_live_casc',
          tokenHash: 'hash_cascade',
          scopes: ['read'],
          createdAt: iso
        })
        yield* database.insert(notifications).values({
          id: 'not_cascade',
          workspaceId: WorkspaceId.make('wrk_cascade'),
          title: 'Cascade notification',
          message: 'gone with the workspace',
          createdAt: iso
        })
        yield* database
          .delete(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_cascade')))
        const tokens = yield* database
          .select({ value: count() })
          .from(apiTokens)
          .where(eq(apiTokens.workspaceId, WorkspaceId.make('wrk_cascade')))
        const feed = yield* database
          .select({ value: count() })
          .from(notifications)
          .where(eq(notifications.workspaceId, WorkspaceId.make('wrk_cascade')))
        const members = yield* database
          .select({ value: count() })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, WorkspaceId.make('wrk_cascade')))
        const invitations = yield* database
          .select({ value: count() })
          .from(workspaceInvitations)
          .where(eq(workspaceInvitations.workspaceId, WorkspaceId.make('wrk_cascade')))
        expect({
          tokens: tokens[0]?.value,
          notifications: feed[0]?.value,
          members: members[0]?.value,
          invitations: invitations[0]?.value
        }).toEqual({ tokens: 0, notifications: 0, members: 0, invitations: 0 })
      })
    )
  )
})

describe('workspace membership over live D1', () => {
  // The plugin addresses members by a surrogate id, so `workspace_members` no
  // longer has a composite primary key. One membership per user per workspace
  // is the invariant that key used to carry, and it must survive the swap.
  it.live('refuses a second membership row for the same user and workspace', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(user).values({
          id: UserId.make('usr_dup'),
          email: 'dup@live.test',
          name: 'Duplicate'
        })
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_dup'),
          slug: 'dup-check',
          name: 'Duplicate check'
        })
        yield* database.insert(workspaceMembers).values({
          id: UserId.make('mem_dup_first'),
          workspaceId: WorkspaceId.make('wrk_dup'),
          userId: UserId.make('usr_dup'),
          role: 'owner'
        })
        // A different surrogate id, so only the unique index can refuse it.
        const error = yield* Effect.flip(
          database.insert(workspaceMembers).values({
            id: 'mem_dup_second',
            workspaceId: WorkspaceId.make('wrk_dup'),
            userId: UserId.make('usr_dup'),
            role: 'member'
          })
        )
        const rows = yield* database
          .select({ value: count() })
          .from(workspaceMembers)
          .where(eq(workspaceMembers.workspaceId, WorkspaceId.make('wrk_dup')))
        expect(error).toBeDefined()
        expect(rows[0]?.value).toBe(1)
      })
    )
  )
})

describe('workspace invitations over live D1', () => {
  // The plugin omits status when creating an invitation.
  it.live('defaults a new invitation to pending', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(user).values({
          id: UserId.make('usr_inviter'),
          email: 'inviter@live.test',
          name: 'Inviter'
        })
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_invite'),
          slug: 'invite-check',
          name: 'Invite check'
        })
        const expiresAt = expiresAtFixture
        yield* database.insert(workspaceInvitations).values({
          id: UserId.make('inv_pending'),
          workspaceId: WorkspaceId.make('wrk_invite'),
          email: 'invitee@live.test',
          role: 'member',
          expiresAt,
          inviterId: UserId.make('usr_inviter')
        })
        const rows = yield* database
          .select()
          .from(workspaceInvitations)
          .where(eq(workspaceInvitations.id, 'inv_pending'))
        expect(rows[0]?.status).toBe('pending')
        expect(rows[0]?.expiresAt).toEqual(expiresAt)
      })
    )
  )

  it.live('cascade-deletes an invitation when its inviter is removed', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(user).values({
          id: UserId.make('usr_gone'),
          email: 'gone@live.test',
          name: 'Gone'
        })
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_gone'),
          slug: 'gone-check',
          name: 'Gone check'
        })
        yield* database.insert(workspaceInvitations).values({
          id: UserId.make('inv_orphan'),
          workspaceId: WorkspaceId.make('wrk_gone'),
          email: 'orphan@live.test',
          role: 'member',
          expiresAt: expiresAtFixture,
          inviterId: UserId.make('usr_gone')
        })
        yield* database.delete(user).where(eq(user.id, UserId.make('usr_gone')))
        const rows = yield* database
          .select({ value: count() })
          .from(workspaceInvitations)
          .where(eq(workspaceInvitations.id, 'inv_orphan'))
        expect(rows[0]?.value).toBe(0)
      })
    )
  )
})

describe('batch atomicity over live D1', () => {
  it.live('rolls back every statement when one fails', () =>
    run(
      Effect.gen(function* () {
        const database = yield* Database
        yield* database.insert(workspaces).values({
          id: WorkspaceId.make('wrk_batch_existing'),
          slug: 'batch-existing',
          name: 'Batch existing'
        })
        // Second statement violates the primary key, so the whole batch —
        // including the valid first insert — must roll back.
        const error = yield* Effect.flip(
          batch([
            database.insert(workspaces).values({
              id: WorkspaceId.make('wrk_batch_new'),
              slug: 'batch-new',
              name: 'Batch new'
            }),
            database.insert(workspaces).values({
              id: WorkspaceId.make('wrk_batch_existing'),
              slug: 'batch-duplicate',
              name: 'Batch duplicate'
            })
          ])
        )
        const rows = yield* database
          .select()
          .from(workspaces)
          .where(eq(workspaces.id, WorkspaceId.make('wrk_batch_new')))
        expect(error).toBeInstanceOf(DbBatchError)
        expect(rows).toHaveLength(0)
      })
    )
  )
})
