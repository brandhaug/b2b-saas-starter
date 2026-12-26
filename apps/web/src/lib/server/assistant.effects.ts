import { WebhookInvestigationTasks } from '@b2b-saas-starter/capabilities/developer-platform/webhook-investigation-tasks'
import { WebhookEndpoints } from '@b2b-saas-starter/capabilities/developer-platform/webhook-endpoints'
import { isAssistantConfigured } from '@b2b-saas-starter/ai'
import { WorkspaceCaller } from '@b2b-saas-starter/capabilities/workspace-context'
import { Effect } from 'effect'

import { env as cloudflareEnv } from 'cloudflare:workers'

import { runWorkspaceCapabilities } from '../capabilities'
import { requireRequestSession } from './auth'
import { whenPermitted } from './authorize'
import { workspacePage } from './page-frame'
import { type AssistantPageInput, type AssistantPagePayload } from './assistant'
import {
  WEBHOOK_DELIVERY_READ_CONCURRENCY,
  WebhookDeliveries
} from '@b2b-saas-starter/capabilities/developer-platform/webhook-deliveries'

const assistantPagePayload = workspacePage({ assistant: ['read'] }, () =>
  Effect.gen(function* () {
    const investigationsSegment = whenPermitted(
      { webhook: ['list'] },
      Effect.gen(function* () {
        const tasks = yield* WebhookInvestigationTasks
        const webhooks = yield* WebhookEndpoints
        const deliveryLog = yield* WebhookDeliveries
        const { tasks: recentTasks, deliveries } = yield* Effect.all(
          {
            tasks: tasks.list,
            deliveries: webhooks.list.pipe(
              Effect.flatMap((endpoints) =>
                Effect.forEach(
                  endpoints,
                  (endpoint) =>
                    deliveryLog.listDeliveries({ endpointId: endpoint.id }).pipe(
                      Effect.map((items) =>
                        items.map((delivery) => ({
                          id: delivery.id,
                          endpointId: endpoint.id,
                          endpointUrl: endpoint.url,
                          eventType: delivery.eventType,
                          status: delivery.status
                        }))
                      )
                    ),
                  { concurrency: WEBHOOK_DELIVERY_READ_CONCURRENCY }
                )
              )
            )
          },
          { concurrency: 'unbounded' }
        )
        return { tasks: recentTasks, deliveries: deliveries.flat() }
      })
    )
    const investigations = yield* investigationsSegment
    return { configured: isAssistantConfigured(cloudflareEnv), investigations }
  })
)

export async function loadAssistantPageHandler(
  input: AssistantPageInput
): Promise<AssistantPagePayload> {
  const session = await requireRequestSession()
  return runWorkspaceCapabilities(
    input.workspaceSlug,
    assistantPagePayload,
    WorkspaceCaller.user(session.user.id)
  )
}
