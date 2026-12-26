export type TrustedOriginKind =
  /** Better Auth's scheme-less wildcard host, e.g. `*.example.com`. */
  | 'wildcard'
  | 'https'
  | 'http'
  /** An http(s) URL carrying userinfo — a credential in a config string. */
  | 'credentialed'
  | 'malformed'

function validWildcard(host: string): boolean {
  return (
    host.length <= 253 &&
    host.startsWith('*.') &&
    host
      .slice(2)
      .split('.')
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  )
}

export function classifyTrustedOrigin(entry: string): TrustedOriginKind {
  if (entry.startsWith('*.')) {
    if (validWildcard(entry)) {
      return 'wildcard'
    }
    return 'malformed'
  }
  // URL.parse repairs missing slashes and whitespace in malformed authorities.
  if (!/^https?:\/\/[^/\\]/i.test(entry) || /[\s\\]/.test(entry)) {
    return 'malformed'
  }
  const parsed = URL.parse(entry)
  if (parsed === null || (entry.includes('*') && !validWildcard(parsed.hostname))) {
    return 'malformed'
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return 'credentialed'
  }
  if (parsed.protocol === 'https:') {
    return 'https'
  }
  return 'http'
}

/** The comma-separated list, split and trimmed the way Better Auth reads it. */
export function trustedOriginEntries(value: string): ReadonlyArray<string> {
  return value.split(',').map((entry) => entry.trim())
}
