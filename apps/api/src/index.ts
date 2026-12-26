import { isMaintenanceMode } from '@b2b-saas-starter/env/server'
import { setDeploymentIdentity } from '@b2b-saas-starter/env/deployment'
import {
  enforceSecureEndpoints,
  minimumTlsResponse
} from '@b2b-saas-starter/env/transport'

import { type ApiEnv } from './env.ts'
import { getWebHandler } from './http.ts'

const worker = {
  fetch(request: Request, env: ApiEnv): Promise<Response> {
    enforceSecureEndpoints(env)
    const tlsResponse = minimumTlsResponse(request, env.ENVIRONMENT)
    if (tlsResponse !== undefined) {
      // oxlint-disable-next-line effect/noNewPromise -- the fetch entry point returns a promise; there is no Effect left to run
      return Promise.resolve(tlsResponse)
    }
    // Keep health and readiness probes available during database restores.
    if (
      isMaintenanceMode(env.MAINTENANCE_MODE) &&
      new URL(request.url).pathname !== '/health' &&
      new URL(request.url).pathname !== '/ready'
    ) {
      // oxlint-disable-next-line effect/noNewPromise -- the fetch entry point returns a promise; there is no Effect left to run
      return Promise.resolve(
        Response.json({ error: 'maintenance_mode' }, { status: 503 })
      )
    }
    return getWebHandler(env)(request).then((response) => {
      if (new URL(request.url).pathname === '/health') {
        return setDeploymentIdentity(response, env.GIT_COMMIT_SHA, env.SERVICE_VERSION)
      }
      return response
    })
  }
}

export default worker
