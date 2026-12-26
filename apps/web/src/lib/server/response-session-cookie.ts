/**
 * The session-token cookie(s) an auth response set, as a `cookie` header
 * value — the one reader for every post-handler step that must act on the
 * session the handler just minted (the two-factor gate reads and revokes it,
 * the SSO sign-in audit attributes it). Better Auth names it
 * `better-auth.session_token`, prefixed with `__Secure-` behind HTTPS.
 * Preserve response order when the plugin rotates the session.
 */
export function responseSessionCookies(response: Response): string | null {
  const pairs: Array<string> = []
  for (const cookie of response.headers.getSetCookie()) {
    const pair = cookie.split(';')[0]
    if (
      pair?.startsWith('better-auth.session_token=') ||
      pair?.startsWith('__Secure-better-auth.session_token=')
    ) {
      pairs.push(pair)
    }
  }
  if (pairs.length === 0) {
    return null
  }
  return pairs.join('; ')
}
