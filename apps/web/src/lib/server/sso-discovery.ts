import {
  deriveSAMLIdentityProviderEntityID,
  fetchDiscoveryDocument,
  validateDiscoveryDocument
} from '@better-auth/sso'
import { Effect, Option, Schema } from 'effect'
import { DOMParser, onWarningStopParsing } from '@xmldom/xmldom'
import { attempt, attemptPromise } from '@b2b-saas-starter/failure/narrowing'
import { m } from '@b2b-saas-starter/i18n/messages'
import { isSecureEndpoint } from '@b2b-saas-starter/env/transport'

import { type OidcEndpoints } from '@b2b-saas-starter/capabilities/governance/workspace-sso-connections'

/**
 * The live IdP checks behind the settings form's "Test" step and the OIDC
 * create flow (ADR 0069).
 *
 * Both halves run here, in the app, rather than inside the capability: the
 * discovery client is a vendor API call like billing's Stripe client, and the
 * capability's contract stays free of protocol knowledge beyond the endpoints
 * this module resolves. Registration then stores a fully hydrated OIDC config
 * (`skipDiscovery`), so no sign-in path ever re-runs discovery — whose strict
 * `trustedOrigins` check inside the plugin would otherwise make every new IdP
 * an operator env change instead of an owner's settings form.
 */

/** Why a test or a create-time validation refused a connection. */
// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a curried factory.
export class SsoValidationError extends Schema.TaggedError<SsoValidationError>()(
  'SsoValidationError',
  {
    code: Schema.Literals([
      'discovery_unreachable',
      'discovery_invalid',
      'saml_metadata_invalid',
      'saml_metadata_missing_entry_point'
    ]),
    message: Schema.String
  }
) {}

/** The endpoints an issuer's discovery document resolves to. */
const DiscoveryEndpoints = Schema.Struct({
  issuer: Schema.String,
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  jwks_uri: Schema.String,
  userinfo_endpoint: Schema.optional(Schema.String)
})

const decodeDiscoveryEndpoints = Schema.decodeUnknownOption(DiscoveryEndpoints)

/**
 * Resolves and validates an OIDC issuer: fetches its discovery document,
 * checks the issuer matches and the required endpoints exist. The plugin's
 * own SSRF guards (public-routable hosts, or a `trustedOrigins` entry for an
 * internal IdP) apply inside `fetchDiscoveryDocument`.
 */
export const resolveOidcIssuer = Effect.fn('SsoDiscovery.resolveOidcIssuer')(function* (
  issuer: string
): Effect.fn.Return<OidcEndpoints, SsoValidationError> {
  if (!isSecureEndpoint(issuer)) {
    return yield* invalidDiscovery()
  }
  const document = yield* attemptPromise({
    try: () => fetchDiscoveryDocument(discoveryUrl(issuer)),
    narrow: () =>
      new SsoValidationError({
        code: 'discovery_unreachable',
        message: m.server_discovery_unreachable()
      })
  })
  yield* attempt({
    try: () => validateDiscoveryDocument(document, issuer),
    narrow: invalidDiscovery
  })
  const endpoints = decodeDiscoveryEndpoints(document)
  if (Option.isNone(endpoints)) {
    return yield* new SsoValidationError({
      code: 'discovery_invalid',
      message: m.server_discovery_endpoints_missing()
    })
  }
  const discoveredUrls = [
    endpoints.value.authorization_endpoint,
    endpoints.value.token_endpoint,
    endpoints.value.jwks_uri,
    endpoints.value.userinfo_endpoint
  ]
  if (
    discoveredUrls.some(
      (endpoint) => endpoint !== undefined && !isSecureEndpoint(endpoint)
    )
  ) {
    return yield* invalidDiscovery()
  }
  const resolved: OidcEndpoints = {
    authorizationEndpoint: endpoints.value.authorization_endpoint,
    tokenEndpoint: endpoints.value.token_endpoint,
    jwksEndpoint: endpoints.value.jwks_uri
  }
  if (endpoints.value.userinfo_endpoint !== undefined) {
    return { ...resolved, userInfoEndpoint: endpoints.value.userinfo_endpoint }
  }
  return resolved
})

/** The IdP half a SAML connection needs, extracted from its metadata XML. */
export type SamlMetadataSummary = {
  readonly entityId: string
  /** The HTTP-Redirect SSO URL — the plugin's register body requires it. */
  readonly entryPoint: string
}

/**
 * Validates SAML IdP metadata: the plugin's own parser (samlify) accepts it,
 * and the SSO redirect binding's URL is present.
 */
export const validateSamlMetadata = Effect.fn('SsoDiscovery.validateSamlMetadata')(
  function* (
    metadataXml: string
  ): Effect.fn.Return<SamlMetadataSummary, SsoValidationError> {
    // Neither parser needs document types or entity declarations to read IdP metadata.
    if (metadataXml.includes('<!DOCTYPE') || metadataXml.includes('<!ENTITY')) {
      return yield* invalidSamlMetadata()
    }
    const entryPoint = yield* attempt({
      try: () => extractRedirectBindingUrl(metadataXml),
      narrow: invalidSamlMetadata
    })
    if (!entryPoint) {
      return yield* new SsoValidationError({
        code: 'saml_metadata_missing_entry_point',
        message: m.server_metadata_binding_missing()
      })
    }
    if (!isSecureEndpoint(entryPoint)) {
      return yield* invalidSamlMetadata()
    }
    // Only idpMetadata is consulted by the plugin's entity ID parser.
    const entityId = yield* attempt({
      try: () =>
        deriveSAMLIdentityProviderEntityID({
          issuer: 'sp-entity-id',
          entryPoint,
          idpMetadata: { metadata: metadataXml }
        }),
      narrow: invalidSamlMetadata
    })
    if (!entityId) {
      return yield* invalidSamlMetadata()
    }
    return { entityId, entryPoint }
  }
)

function invalidDiscovery() {
  return new SsoValidationError({
    code: 'discovery_invalid',
    message: m.server_discovery_invalid()
  })
}

function invalidSamlMetadata() {
  return new SsoValidationError({
    code: 'saml_metadata_invalid',
    message: m.server_metadata_invalid()
  })
}

function discoveryUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
}

const SAML_METADATA = 'urn:oasis:names:tc:SAML:2.0:metadata'
const REDIRECT_BINDING = 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect'

function extractRedirectBindingUrl(metadataXml: string): string | null {
  const document = new DOMParser({ onError: onWarningStopParsing }).parseFromString(
    metadataXml,
    'application/xml'
  )
  const services = document.getElementsByTagNameNS(SAML_METADATA, 'SingleSignOnService')
  for (const service of services) {
    const descriptor = service.parentNode
    if (
      descriptor?.namespaceURI === SAML_METADATA &&
      descriptor.localName === 'IDPSSODescriptor' &&
      descriptor.parentNode === document.documentElement &&
      service.getAttribute('Binding') === REDIRECT_BINDING
    ) {
      return service.getAttribute('Location')
    }
  }
  return null
}
