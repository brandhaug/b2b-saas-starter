import { UserId, WorkspaceId } from '@b2b-saas-starter/db/ids'
// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { executeSql, seededDatabase } from '@/test/seeded-worker-env'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'

import {
  type Member,
  type Workspace
} from '@b2b-saas-starter/capabilities/governance/workspace-identity'
import { NotificationFeed } from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import { WorkspaceContext } from '@b2b-saas-starter/capabilities/workspace-context'
import { Effect, Redacted } from 'effect'

import { fixtureAuthModule } from '@/test/fixture-session'
import { runCapabilities } from '../capabilities'
import {
  createSsoConnectionHandler,
  notifyOwnersOfFailedTest,
  removeSsoConnectionHandler,
  testSsoConnectionHandler,
  updateSsoConnectionHandler
} from './workspace-sso.effects'
import type * as AuthModule from './auth'

/**
 * The workspace-SSO server functions through their handlers: the session
 * gate is answered by the mock with the fixture identity under test, and the
 * rest is the real path over the seeded D1, with the SSO plugin's endpoints
 * standing in as row writes. The seed carries one disabled OIDC connection
 * (`sso_example_oidc`, issuer `login.acme-corp.example`) — unreachable from
 * a test run, which is exactly the failed-test state. `usr_demo` owns
 * `starter-lab`, `usr_ops` is its admin, `usr_dev` a plain member.
 *
 * Real clock, plain `it` + `await`: the effects read the wall clock through
 * the IdP fetch.
 */
const actor = vi.hoisted(() => ({ userId: 'usr_demo' }))

vi.mock('./auth', async (importOriginal) =>
  fixtureAuthModule(await importOriginal<typeof AuthModule>(), actor)
)

vi.mock('./sso-binding', async () => {
  const { fakeSsoBinding } =
    await import('@b2b-saas-starter/capabilities/testing/live-harness')
  return { webSsoBinding: fakeSsoBinding(seededDatabase).binding }
})

const OWNER = UserId.make('usr_demo')
const ADMIN = UserId.make('usr_ops')
const MEMBER = UserId.make('usr_dev')

describe('workspace SSO handlers — settings form permissions', () => {
  beforeEach(() => {
    actor.userId = OWNER
  })

  it('refuses create for a member with the guard’s denial', async () => {
    actor.userId = MEMBER
    await expect(
      createSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        protocol: 'oidc',
        domain: 'northwind.test',
        issuer: 'https://login.northwind.test',
        clientId: 'client-x',
        clientSecret: Redacted.make('secret-x'),
        defaultWorkspaceRole: 'member'
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })

  it('refuses update and remove for a member', async () => {
    actor.userId = MEMBER
    await expect(
      updateSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        providerId: 'sso_example_oidc',
        enabled: true
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
    await expect(
      removeSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        providerId: 'sso_example_oidc'
      })
    ).rejects.toMatchObject({ name: 'ForbiddenError' })
  })

  it('an admin may update — the matrix grants sso:update to admins', async () => {
    actor.userId = ADMIN
    const updated = await updateSsoConnectionHandler({
      workspaceSlug: 'starter-lab',
      providerId: 'sso_example_oidc',
      enabled: true
    })
    expect(updated).toMatchObject({ id: 'sso_example_oidc', enabled: true })
  })
})

describe('workspace SSO handlers — create-time IdP validation', () => {
  beforeEach(() => {
    actor.userId = OWNER
  })

  it('refuses an issuer whose discovery document cannot be fetched', async () => {
    // No network in tests: `login.northwind.test` does not resolve, which is
    // exactly the refused state the form should see for a typo'd issuer.
    await expect(
      createSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        protocol: 'oidc',
        domain: 'northwind.test',
        issuer: 'https://login.northwind.test',
        clientId: 'client-x',
        clientSecret: Redacted.make('secret-x'),
        defaultWorkspaceRole: 'member'
      })
    ).rejects.toMatchObject({ code: 'discovery_unreachable' })
  })

  it('refuses an insecure metadata URL before making a request', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await expect(
        createSsoConnectionHandler({
          workspaceSlug: 'starter-lab',
          protocol: 'saml',
          domain: 'northwind.test',
          metadataUrl: 'http://127.0.0.1/metadata',
          defaultWorkspaceRole: 'member'
        })
      ).rejects.toMatchObject({ code: 'saml_metadata_invalid' })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '[::1]',
    'localhost',
    'localhost.',
    'box.internal.'
  ])('refuses a private SAML metadata host before fetch: %s', async (host) => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response('fixture')))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await expect(
        createSsoConnectionHandler({
          workspaceSlug: 'starter-lab',
          protocol: 'saml',
          domain: 'northwind.test',
          metadataUrl: `https://${host}/metadata`,
          defaultWorkspaceRole: 'member'
        })
      ).rejects.toMatchObject({ code: 'saml_metadata_invalid' })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('treats a metadata redirect as a failed fetch', async () => {
    const fetchSpy = vi.fn(() =>
      Promise.resolve(Response.redirect('https://target.example/metadata', 307))
    )
    vi.stubGlobal('fetch', fetchSpy)
    try {
      await expect(
        createSsoConnectionHandler({
          workspaceSlug: 'starter-lab',
          protocol: 'saml',
          domain: 'northwind.test',
          metadataUrl: 'https://idp.example.com/metadata',
          defaultWorkspaceRole: 'member'
        })
      ).rejects.toMatchObject({ code: 'saml_metadata_invalid' })
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(fetchSpy).toHaveBeenCalledWith('https://idp.example.com/metadata', {
        redirect: 'manual'
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('workspace SSO handlers — the test step', () => {
  beforeEach(() => {
    actor.userId = OWNER
  })

  it('reports a failed test without refusing the request', async () => {
    const result = await testSsoConnectionHandler({
      workspaceSlug: 'starter-lab',
      providerId: 'sso_example_oidc'
    })
    // The stored issuer is unreachable from a test run — the verdict is the
    // answer, not an error.
    expect(result).toMatchObject({ outcome: 'failed', code: 'discovery_unreachable' })
  })

  it('answers "failed" for an unknown connection without refusing', async () => {
    const result = await testSsoConnectionHandler({
      workspaceSlug: 'starter-lab',
      providerId: 'sso_missing'
    })
    expect(result).toMatchObject({
      outcome: 'failed',
      code: 'connection_not_found'
    })
  })
})

describe('notifyOwnersOfFailedTest — the owner fan-out rule', () => {
  // The rule itself — every owner hears about a failed connection, nobody else
  // does, and the notification names the domain — is driven directly, on a
  // workspace whose roster holds one member of each role.
  const workspace: Workspace = {
    id: WorkspaceId.make('wrk_sso_notify'),
    slug: 'sso-lab',
    name: 'SSO Lab',
    planId: 'team'
  }

  const members: ReadonlyArray<Member> = [
    {
      id: UserId.make('usr_notify_owner'),
      name: 'Owner',
      email: 'owner@sso.test',
      role: 'owner',
      systemRole: 'user',
      banned: false
    },
    {
      id: UserId.make('usr_notify_admin'),
      name: 'Admin',
      email: 'admin@sso.test',
      role: 'admin',
      systemRole: 'user',
      banned: false
    },
    {
      id: UserId.make('usr_notify_member'),
      name: 'Member',
      email: 'member@sso.test',
      role: 'member',
      systemRole: 'user',
      banned: false
    }
  ]

  const connection = {
    id: 'sso_notify_oidc',
    protocol: 'oidc',
    domain: 'acme.test',
    issuer: 'https://login.acme.test',
    enabled: true,
    requireSso: false,
    defaultWorkspaceRole: 'member',
    clientIdLastFour: '-x',
    createdAt: '2026-01-01T00:00:00.000Z'
  } satisfies Parameters<typeof notifyOwnersOfFailedTest>[0]

  const REASON = 'issuer unreachable'

  it('notifies every owner, only the owners, with the domain and reason', async () => {
    await executeSql(
      'INSERT INTO workspaces (id, slug, name) VALUES (?, ?, ?)',
      workspace.id,
      workspace.slug,
      workspace.name
    )
    for (const member of members) {
      await executeSql(
        'INSERT INTO user (id, name, email) VALUES (?, ?, ?)',
        member.id,
        member.name,
        member.email
      )
      await executeSql(
        'INSERT INTO workspace_members (id, workspaceId, userId, role) VALUES (?, ?, ?, ?)',
        `mem_${member.id}`,
        workspace.id,
        member.id,
        member.role
      )
    }
    await runCapabilities(
      notifyOwnersOfFailedTest(connection, REASON).pipe(
        Effect.provideService(WorkspaceContext, {
          workspace,
          actor: null,
          actorType: 'system'
        })
      )
    )
    const visibleTo = await runCapabilities(
      Effect.gen(function* () {
        const feed = yield* NotificationFeed
        const counts: Record<string, number> = {}
        const samples: Record<string, string | undefined> = {}
        for (const member of members) {
          const rows = yield* feed.list.pipe(
            Effect.provideService(WorkspaceContext, {
              workspace,
              actorType: 'user',
              actor: {
                userId: member.id,
                role: member.role,
                systemRole: 'user',
                banned: member.banned
              }
            })
          )
          counts[member.id] = rows.length
          samples[member.id] = rows[0]?.message
        }
        return { counts, samples }
      })
    )
    expect(visibleTo.counts).toEqual({
      usr_notify_owner: 1,
      usr_notify_admin: 0,
      usr_notify_member: 0
    })
    expect(visibleTo.samples.usr_notify_owner).toBe(
      'The OIDC connection for acme.test failed: issuer unreachable'
    )
  })
})
