import { UserId } from '@b2b-saas-starter/db/ids'
// oxlint-disable-next-line import/no-unassigned-import -- Installs the explicit authenticated-session test fixture.
import '@/test/qualified-session'
import { executeSql, seededDatabase, insertUser } from '@/test/seeded-worker-env'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vite-plus/test'

import { samlMetadata } from '@/test/saml-metadata'
import { seedMembers } from '@b2b-saas-starter/capabilities/seed-identity'
import { NotificationFeed } from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { Effect, Redacted } from 'effect'

import { actor } from '@/test/handler-session'
import { runWorkspaceCapabilities } from '../capabilities'
import {
  createSsoConnectionHandler,
  removeSsoConnectionHandler,
  testSsoConnectionHandler,
  updateSsoConnectionHandler
} from './workspace-sso.effects'

const ambient: { request?: Request } = vi.hoisted(() => ({}))
// oxlint-disable-next-line starter/no-vite-module-mocking -- Supply the request origin outside the Start server runtime.
vi.mock('@/lib/request-context', () => ({ currentRequest: () => ambient.request }))

afterEach(() => {
  vi.unstubAllGlobals()
  delete ambient.request
})

const issuer = 'https://1.1.1.1'
function offline() {
  const fetchSpy = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', fetchSpy)
  return fetchSpy
}

// oxlint-disable-next-line starter/no-vite-module-mocking -- The handler imports its Better Auth plugin adapter directly.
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
  // The plugin stand-in writes this creator as a foreign key.
  beforeAll(() => insertUser('usr_owner'))
  beforeEach(() => {
    actor.userId = OWNER
  })

  it('refuses an issuer whose discovery document cannot be fetched', async () => {
    const fetchSpy = offline()
    await expect(
      createSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        protocol: 'oidc',
        domain: 'northwind.test',
        issuer,
        clientId: 'client-x',
        clientSecret: Redacted.make('secret-x'),
        defaultWorkspaceRole: 'member'
      })
    ).rejects.toMatchObject({ code: 'discovery_unreachable' })
    expect(fetchSpy).toHaveBeenCalledOnce()
  })

  it.each([
    {
      domain: 'explicit.example',
      explicit: 'urn:custom',
      origin: 'https://sp.example',
      expected: 'urn:custom'
    },
    {
      domain: 'origin.example',
      explicit: '',
      origin: 'https://sp.example',
      expected: 'https://sp.example'
    },
    {
      domain: 'requestless.example',
      explicit: undefined,
      origin: undefined,
      expected: 'https://idp.acme.com/saml'
    }
  ])(
    'uses the SP issuer for $domain',
    async ({ domain, explicit, origin, expected }) => {
      if (origin) {
        ambient.request = new Request(`${origin}/workspace`)
      }
      const result = await createSsoConnectionHandler({
        workspaceSlug: 'starter-lab',
        protocol: 'saml',
        domain,
        issuer: explicit,
        metadataXml: samlMetadata,
        defaultWorkspaceRole: 'member'
      })
      expect(result.issuer).toBe(expected)
    }
  )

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
        redirect: 'manual',
        signal: expect.any(AbortSignal)
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('workspace SSO handlers — the test step', () => {
  const input = { workspaceSlug: 'starter-lab', providerId: 'sso_example_oidc' }
  beforeEach(async () => {
    actor.userId = OWNER
    // A public IP literal keeps the plugin's DNS check offline.
    await executeSql(
      'UPDATE workspace_sso_connections SET issuer=? WHERE providerId=?',
      issuer,
      input.providerId
    )
  })

  it('reports the discovery failure and notifies both owners only', async () => {
    const fetchSpy = offline()
    const result = await testSsoConnectionHandler(input)
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(result).toMatchObject({ outcome: 'failed', code: 'discovery_unreachable' })
    for (const member of seedMembers) {
      const rows = await runWorkspaceCapabilities(
        input.workspaceSlug,
        Effect.flatMap(NotificationFeed, (feed) => feed.list),
        WorkspaceCaller.user(member.id)
      )
      const notices = rows.filter((row) => row.event?.type === 'sso.test_failed')
      const expected = {
        event: {
          type: 'sso.test_failed',
          protocol: 'oidc',
          domain: 'acme-corp.example',
          reasonCode: 'discovery_unreachable'
        },
        message:
          'The OIDC connection for acme-corp.example failed: discovery_unreachable'
      }
      expect(notices).toMatchObject(member.role === 'owner' ? [expected] : [])
    }
  })

  it('keeps the original verdict when notification storage fails', async () => {
    offline()
    await executeSql(
      "CREATE TRIGGER reject_notice BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT,'notice unavailable'); END"
    )
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(await testSsoConnectionHandler(input)).toMatchObject({
        outcome: 'failed',
        code: 'discovery_unreachable'
      })
      expect(JSON.stringify(logs.mock.calls)).toContain(
        'SsoConnections.notifyOwnersOfFailedTest'
      )
    } finally {
      logs.mockRestore()
      await executeSql('DROP TRIGGER reject_notice')
    }
  })

  it('distinguishes changed endpoints from failed or unchanged discovery', async () => {
    const document = {
      issuer,
      authorization_endpoint: 'https://login.acme-corp.example/authorize',
      token_endpoint: 'https://login.acme-corp.example/token',
      jwks_uri: 'https://login.acme-corp.example/jwks',
      userinfo_endpoint: 'https://login.acme-corp.example/userinfo'
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(document)))
    expect(await testSsoConnectionHandler(input)).toEqual({ outcome: 'passed' })
    for (const field of [
      'authorization_endpoint',
      'token_endpoint',
      'jwks_uri',
      'userinfo_endpoint'
    ]) {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(
            Response.json({ ...document, [field]: 'https://changed.example/path' })
          )
      )
      expect(await testSsoConnectionHandler(input)).toEqual({
        outcome: 'endpoints_changed'
      })
    }
  })

  it('answers "failed" for an unknown connection without refusing', async () => {
    const result = await testSsoConnectionHandler({
      workspaceSlug: 'starter-lab',
      providerId: 'sso_missing'
    })
    expect(result).toMatchObject({ outcome: 'failed', code: 'connection_not_found' })
  })
})
