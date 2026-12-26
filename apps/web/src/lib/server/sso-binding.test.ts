import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { rejectionOf } from '@/test/binding-rejection'
import { describe, expect, it } from 'vite-plus/test'
import { Redacted } from 'effect'

import { webSsoBinding } from './sso-binding'

/**
 * The adapter's one behaviour that does not need Better Auth: what it does
 * with no in-flight request to take session headers from — the
 * `invitation-binding.test.ts` contract, applied to the `sso` plugin's
 * session-gated endpoints. The rejection has to reach the capability as
 * "the store is unreachable", never as "the workspace refused".
 */

const INPUT = {
  workspaceId: WorkspaceId.make('wrk_starter'),
  providerId: 'sso_x',
  protocol: 'oidc',
  domain: 'acme.com',
  issuer: 'https://login.acme.com',
  clientId: 'client-abcd',
  clientSecret: Redacted.make('sekrit'),
  endpoints: {
    authorizationEndpoint: 'https://login.acme.com/authorize',
    tokenEndpoint: 'https://login.acme.com/token',
    jwksEndpoint: 'https://login.acme.com/jwks'
  },
  defaultWorkspaceRole: 'member'
} satisfies Parameters<typeof webSsoBinding.create>[0]

describe('webSsoBinding with no in-flight request', () => {
  it('checks for request headers before reading registration or rotation secrets', async () => {
    const clientSecret = Redacted.make('unused')
    Redacted.wipeUnsafe(clientSecret)
    const registration = await rejectionOf(() =>
      webSsoBinding.create({ ...INPUT, clientSecret })
    )
    const rotation = await rejectionOf(() =>
      webSsoBinding.update({
        providerId: INPUT.providerId,
        oidcCredentials: { clientId: INPUT.clientId, clientSecret }
      })
    )
    expect(registration.tag).toBe('MissingRequestHeaders')
    expect(rotation.tag).toBe('MissingRequestHeaders')
  })

  it.each([
    {
      name: 'create classifies as unavailable',
      call: () => webSsoBinding.create(INPUT)
    },
    {
      name: 'update classifies as unavailable',
      call: () =>
        webSsoBinding.update({
          providerId: 'sso_x',
          enabled: true
        })
    },
    {
      name: 'remove classifies as unavailable',
      call: () => webSsoBinding.remove({ providerId: 'sso_x' })
    }
  ])('$name', async ({ call }) => {
    const rejection = await rejectionOf(call)
    expect(rejection.tag).toBe('MissingRequestHeaders')
    expect(rejection.failure.refusedByWorkspace).toBe(false)
  })
})
