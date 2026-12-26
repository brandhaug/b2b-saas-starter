import { pageTitle } from '@/components/page/page-title'
import { createFileRoute } from '@tanstack/react-router'
import { SignInPage } from '@/components/auth/sign-in-page'
import { loadAuthPageSettings } from '@/lib/server/auth-page-settings'
import { pickOptionalStrings } from '@/lib/utils'
import { m } from '@b2b-saas-starter/i18n/messages'

export const Route = createFileRoute('/sign-in')({
  // `redirect` rides every hop; `error` arrives once — the TOTP gate's
  // magic-link refusal redirects the browser here with
  // `two_factor_required`, and that landing owes the visitor the notice that
  // says why the link did not sign them in.
  validateSearch: (search) => pickOptionalStrings(search, ['redirect', 'error']),
  loader: loadAuthPageSettings,
  component: SignInRoute,
  head: () => ({ meta: [{ title: pageTitle(m.public_meta_sign_in()) }] })
})

function SignInRoute() {
  const { redirect, error } = Route.useSearch()
  const { socialProviders, turnstileSiteKey } = Route.useLoaderData()
  return (
    <SignInPage
      redirect={redirect}
      searchError={error}
      socialProviders={socialProviders}
      turnstileSiteKey={turnstileSiteKey}
    />
  )
}
