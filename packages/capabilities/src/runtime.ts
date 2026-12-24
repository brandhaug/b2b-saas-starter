import {
  conversationTransport,
  conversationLifecycleBinding,
  conversationInvalidationBinding,
  type ConversationNamespace
} from './developer-platform/assistant-conversation-transport.ts'
import { layerFromD1 } from '@b2b-saas-starter/db/service'
import { Layer } from 'effect'
import { type SeatSyncQueueBinding } from './billing/seat-sync.ts'
import { type WebhookQueueBinding } from './developer-platform/webhook-publisher.ts'
import { type NotificationEmailQueueBinding } from './notifications/notification-email-queue.ts'
// #region feature:workspace-exports
import {
  type WorkspaceExportBucketBinding,
  type WorkspaceExportQueueBinding
} from './exports/workspace-export.ts'
// #endregion feature:workspace-exports
import {
  type CapabilityBindings,
  makeLiveCapabilitiesLayer,
  type CapabilityServices
} from './layers.ts'
import {
  liveWorkspaceContext,
  type WorkspaceCaller,
  type WorkspaceContext
} from './workspace-context.ts'
import { type WorkspaceNotFound } from './errors.ts'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'

type D1Binding = Parameters<typeof layerFromD1>[0]

/**
 * A worker's env, as the selectors read it. The worker-binding fields keep
 * the env-var names the runtime hands over; the plugin-backed write adapters
 * and per-provider option bags are the shared {@link CapabilityBindings}
 * record, so a new optional binding is declared once there instead of once
 * per consumer of these options.
 */
export type StarterEnv = {
  readonly ASSISTANT_CONVERSATIONS?: ConversationNamespace | undefined
  readonly ASSISTANT_RESOURCE_URL?: string | undefined
  readonly DB?: D1Binding | undefined
  readonly WEBHOOK_QUEUE?: WebhookQueueBinding | undefined
  // #region feature:workspace-exports
  /** Export job queue (ADR 0055). Provisioned with the bucket by `WORKSPACE_EXPORTS_ENABLED`; absent, exports report unavailable. */
  readonly WORKSPACE_EXPORT_QUEUE?: WorkspaceExportQueueBinding | undefined
  /** Export artifact bucket (ADR 0055). Absent, exports report unavailable. */
  readonly WORKSPACE_EXPORT_BUCKET?: WorkspaceExportBucketBinding | undefined
  // #endregion feature:workspace-exports
  /** The instant notification-email producer binding; absent means no instant emails. */
  readonly NOTIFICATION_EMAIL_QUEUE?: NotificationEmailQueueBinding | undefined
  /**
   * The seat-sync queue the membership and invitation mutations enqueue onto;
   * the background worker consumes it. Absent (local dev, no queue binding),
   * those mutations publish nothing — seat sync heals on the next mutation.
   */
  readonly BILLING_QUEUE?: SeatSyncQueueBinding | undefined
} & CapabilityBindings

/**
 * The worker-bindings projection: the subset of a worker's env that builds the
 * capability layer. Canonical home is here beside `StarterEnv`; workers project their own
 * env type through it so the field set cannot drift between apps.
 */
export function starterEnv(
  env: Pick<
    StarterEnv,
    | 'ASSISTANT_CONVERSATIONS'
    | 'ASSISTANT_RESOURCE_URL'
    | 'DB'
    | 'WEBHOOK_QUEUE'
    | 'BILLING_QUEUE'
    // #region feature:workspace-exports
    | 'WORKSPACE_EXPORT_QUEUE'
    | 'WORKSPACE_EXPORT_BUCKET'
    // #endregion feature:workspace-exports
    | 'NOTIFICATION_EMAIL_QUEUE'
  >
): StarterEnv {
  return {
    DB: env.DB,
    ASSISTANT_CONVERSATIONS: env.ASSISTANT_CONVERSATIONS,
    ASSISTANT_RESOURCE_URL: env.ASSISTANT_RESOURCE_URL,
    WEBHOOK_QUEUE: env.WEBHOOK_QUEUE,
    BILLING_QUEUE: env.BILLING_QUEUE,
    // #region feature:workspace-exports
    WORKSPACE_EXPORT_QUEUE: env.WORKSPACE_EXPORT_QUEUE,
    WORKSPACE_EXPORT_BUCKET: env.WORKSPACE_EXPORT_BUCKET,
    // #endregion feature:workspace-exports
    NOTIFICATION_EMAIL_QUEUE: env.NOTIFICATION_EMAIL_QUEUE
  }
}

/**
 * The env fields `makeLiveCapabilitiesLayer` consumes, projected once so both
 * selectors forward the same set and none can drift out of one of them.
 *
 * The plugin bindings and option bags ride on `StarterEnv` under their option
 * names (they are the shared `CapabilityBindings`), so they flow through the
 * spread untouched. Only the ports whose worker env names differ have a line
 * here — that mapping is the env-name seam, not a second field list.
 */
function liveCapabilitiesOptions(env: StarterEnv): CapabilityBindings {
  const bindings: CapabilityBindings = env
  const options: CapabilityBindings = {
    ...bindings,
    assistantResource: env.ASSISTANT_RESOURCE_URL ?? bindings.assistantResource,
    webhookQueue: env.WEBHOOK_QUEUE,
    seatSyncQueue: env.BILLING_QUEUE,
    notificationEmailQueue: env.NOTIFICATION_EMAIL_QUEUE,
    // #region feature:workspace-exports
    workspaceExports: {
      queue: env.WORKSPACE_EXPORT_QUEUE,
      bucket: env.WORKSPACE_EXPORT_BUCKET
    }
    // #endregion feature:workspace-exports
  }
  if (env.ASSISTANT_CONVERSATIONS !== undefined) {
    Object.assign(options, {
      assistantInvalidation: conversationInvalidationBinding(
        env.ASSISTANT_CONVERSATIONS
      ),
      assistantLifecycle: conversationLifecycleBinding(env.ASSISTANT_CONVERSATIONS),
      assistantTransport: conversationTransport(env.ASSISTANT_CONVERSATIONS)
    })
  }
  return options
}

export function selectCapabilitiesLayer(
  env: StarterEnv
): Layer.Layer<CapabilityServices> {
  return makeLiveCapabilitiesLayer(liveCapabilitiesOptions(env)).pipe(
    Layer.provide(layerFromD1(env.DB))
  )
}

/**
 * The per-request half of {@link selectWorkspaceLayer}: only `WorkspaceContext`,
 * the one service that genuinely depends on the request (its workspace slug and
 * actor). Every other capability service is request-independent and belongs at
 * the isolate level via {@link selectCapabilitiesLayer} — rebuilding the whole
 * capability graph per request only to resolve a slug is waste.
 */
export function selectWorkspaceContextLayer(
  env: StarterEnv,
  slug: string,
  caller: WorkspaceCaller
): Layer.Layer<WorkspaceContext, WorkspaceNotFound | CapabilityUnavailable> {
  return liveWorkspaceContext(slug, caller).pipe(Layer.provide(layerFromD1(env.DB)))
}

/**
 * Capability services *and* `WorkspaceContext` in one layer, for callers that
 * hold no isolate-level capability layer to ride on: the web app's per-request
 * runtime. A worker that already provides capabilities once per isolate wants
 * {@link selectWorkspaceContextLayer} instead.
 */
export function selectWorkspaceLayer(
  env: StarterEnv,
  slug: string,
  caller: WorkspaceCaller
): Layer.Layer<
  CapabilityServices | WorkspaceContext,
  WorkspaceNotFound | CapabilityUnavailable
> {
  return Layer.mergeAll(
    makeLiveCapabilitiesLayer(liveCapabilitiesOptions(env)),
    liveWorkspaceContext(slug, caller)
  ).pipe(Layer.provide(layerFromD1(env.DB)))
}
