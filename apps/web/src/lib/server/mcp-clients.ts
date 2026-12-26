import { type McpClientConnection } from '@b2b-saas-starter/capabilities/developer-platform/mcp-client-connections'
import { createServerFn } from '@tanstack/react-start'
import { Schema } from 'effect'

const RevokeInput = Schema.Struct({ connectionId: Schema.NonEmptyString })

export type RevokeInput = typeof RevokeInput.Type

/** The account route's loader segment: the consents the signed-in user holds. */
export const loadMcpClientConnectionsServerFn = createServerFn({
  method: 'GET'
}).handler(async (): Promise<ReadonlyArray<McpClientConnection>> => {
  const { loadMcpClientConnectionsHandler } = await import('./mcp-clients.effects')
  return loadMcpClientConnectionsHandler()
})

export const revokeMcpClientServerFn = createServerFn({ method: 'POST' })
  .validator(Schema.decodeUnknownSync(RevokeInput))
  .handler(async ({ data }): Promise<boolean> => {
    const { revokeMcpClientHandler } = await import('./mcp-clients.effects')
    return revokeMcpClientHandler(data)
  })
