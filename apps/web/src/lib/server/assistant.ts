import { type WebhookEndpointId } from '@b2b-saas-starter/db/ids'
import { type WebhookInvestigationTask } from '@b2b-saas-starter/capabilities/developer-platform/webhook-investigation-tasks'
import { createServerFn } from '@tanstack/react-start'
import { Schema } from 'effect'
import { type WorkspacePagePayload } from '@/lib/workspace-frame'

/**
 * The assistant page payload: who is viewing and whether a real provider is
 * configured. `assistant: ['read']` is the page's own read permission and a
 * hard gate — every role holds it today, so all members get the page; the gate
 * is what keeps the statement table as the single place that decides.
 */
export type AssistantPagePayload = WorkspacePagePayload<{
  readonly configured: boolean
  readonly investigations?: {
    readonly tasks: ReadonlyArray<WebhookInvestigationTask>
    readonly deliveries: ReadonlyArray<{
      readonly id: string
      readonly endpointId: WebhookEndpointId
      readonly endpointUrl: string
      readonly eventType: string
      readonly status: string
    }>
  } | null
}>

const AssistantPageInput = Schema.Struct({
  workspaceSlug: Schema.NonEmptyString
})

export type AssistantPageInput = typeof AssistantPageInput.Type

/** The assistant route's loader. */
export const loadAssistantPageServerFn = createServerFn({ method: 'GET' })
  .validator(Schema.decodeUnknownSync(AssistantPageInput))
  .handler(async ({ data }): Promise<AssistantPagePayload> => {
    const { loadAssistantPageHandler } = await import('./assistant.effects')
    return loadAssistantPageHandler(data)
  })
