import { getSocialProviderIds } from './social-providers'
import { getTurnstileSiteKey } from './turnstile'

export async function loadAuthPageSettings() {
  // oxlint-disable-next-line effect/noNewPromise -- parallel client-safe server functions
  const [socialProviders, turnstileSiteKey] = await Promise.all([
    getSocialProviderIds(),
    getTurnstileSiteKey()
  ])
  return { socialProviders, turnstileSiteKey }
}
