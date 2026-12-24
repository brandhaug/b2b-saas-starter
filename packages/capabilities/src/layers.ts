import {
  AssistantTaskEvidenceLayer,
  type AssistantTaskEvidence
} from './developer-platform/assistant-task-evidence.ts'
import {
  type AssistantConversations,
  AssistantConversationsLayer
} from './developer-platform/assistant-conversations.ts'
import { type AssistantConversationTransport } from './developer-platform/assistant-conversation-transport.ts'
import {
  type AssistantAuthority,
  LiveAssistantAuthority
} from './developer-platform/assistant-authority.ts'
import {
  type AssistantDirectory,
  type ConversationInvalidationBinding
} from './assistant/directory.ts'
import { LiveAssistantDirectory } from './assistant/directory.live.ts'
import { type AssistantAdmission } from './assistant/admission.ts'
import { LiveAssistantAdmission } from './assistant/admission.live.ts'
import {
  AssistantConversationLifecycleLayer,
  type AssistantConversationLifecycle,
  type AssistantLifecycleBinding
} from './assistant/lifecycle.ts'
import { type WebhookInvestigationTasks } from './developer-platform/webhook-investigation-tasks.ts'
import { LiveWebhookInvestigationTasks } from './developer-platform/webhook-investigation-tasks.live.ts'
import {
  BillingAuditLayer,
  BillingNotificationLayer,
  BillingWebhookLayer
} from './billing-adapters.ts'
import { type Database, type RawD1 } from '@b2b-saas-starter/db/service'
import { Layer } from 'effect'
import { type EmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery'
import { LiveEmailDelivery } from '@b2b-saas-starter/email-delivery/email-delivery.live'

// developer-platform
import { LiveApiTokenRegistry } from './developer-platform/api-token-registry.live.ts'
import { type ApiTokenRegistry } from './developer-platform/api-token-registry.ts'
import { LiveMcpClientConnections } from './developer-platform/mcp-client-connections.live.ts'
import { type McpClientConnections } from './developer-platform/mcp-client-connections.ts'
import { LiveWebhookDeliveries } from './developer-platform/webhook-deliveries.live.ts'
import { type WebhookDeliveries } from './developer-platform/webhook-deliveries.ts'
import { LiveWebhookDeliveryAdmin } from './developer-platform/webhook-delivery-admin.live.ts'
import { type WebhookDeliveryAdmin } from './developer-platform/webhook-delivery-admin.ts'
import { LiveWebhookDispatch } from './developer-platform/webhook-dispatch.live.ts'
import { type WebhookDispatch } from './developer-platform/webhook-dispatch.ts'
import { LiveWebhookEndpoints } from './developer-platform/webhook-endpoints.live.ts'
import { type WebhookEndpoints } from './developer-platform/webhook-endpoints.ts'
import {
  LiveWebhookPublisher,
  type WebhookPublisher,
  type WebhookQueueBinding
} from './developer-platform/webhook-publisher.ts'

// governance
import {
  type AccountLifecycle,
  type AccountLifecycleBinding
} from './governance/account-lifecycle.ts'
import {
  type AccountPreferencesService,
  LiveAccountPreferences
} from './governance/account-preferences.ts'
import { LiveAccountLifecycle } from './governance/account-lifecycle.live.ts'
import { type AuditEventLog } from './governance/audit-event-log.ts'
import { LiveAuditEventLog } from './governance/audit-event-log.live.ts'
import { LiveWorkspaceInvitations } from './governance/workspace-invitations.live.ts'
import {
  type WorkspaceInvitationBinding,
  type WorkspaceInvitations
} from './governance/workspace-invitations.ts'
import {
  type WorkspaceMemberBinding,
  type WorkspaceMembership
} from './governance/workspace-membership.ts'
import { LiveWorkspaceMembership } from './governance/workspace-membership.live.ts'
import {
  LiveWorkspaceLifecycle,
  type WorkspaceLifecycle,
  type WorkspaceLifecycleBinding
} from './governance/workspace-lifecycle.ts'
import {
  LiveWorkspaceOnboarding,
  type WorkspaceOnboarding
} from './governance/workspace-onboarding.ts'
import { type SecurityEvidenceSink } from './governance/security-recovery-evidence.ts'
import {
  LiveStrongAuthentication,
  type StrongAuthentication
} from './governance/strong-authentication.ts'
import { type Retention } from './governance/retention.ts'
import { LiveRetention } from './governance/retention.live.ts'
import {
  type PlatformUserAdmin,
  type PlatformUserAdminBinding
} from './governance/platform-user-admin.ts'
import { LivePlatformUserAdmin } from './governance/platform-user-admin.live.ts'
import {
  LiveWorkspaceExports,
  type LiveWorkspaceExportsOptions
} from './governance/workspace-export.live.ts'
import { type WorkspaceExports } from './governance/workspace-export.ts'
import { type PersonalDataExports } from './governance/personal-data-export.ts'
import { LivePersonalDataExports } from './governance/personal-data-export.live.ts'
import { type WorkspaceSuspensionService } from './governance/workspace-suspension.ts'
import { LiveWorkspaceSuspension } from './governance/workspace-suspension.live.ts'
import { LiveSsoConnections } from './governance/workspace-sso-connections.live.ts'
import {
  type SsoConnections,
  type WorkspaceSsoBinding
} from './governance/workspace-sso-connections.ts'

// billing
import { type Billing } from '@b2b-saas-starter/billing/billing'
import { type ResourceEntitlements } from '@b2b-saas-starter/billing/resource-entitlements'
import { LiveResourceEntitlements } from '@b2b-saas-starter/billing/resource-entitlements.live'
import { type BillingOptions } from '@b2b-saas-starter/billing/billing-config'
import { LiveBilling } from '@b2b-saas-starter/billing/billing.live'
import { PlatformHttpClientLive } from '@b2b-saas-starter/failure/http-client'
import {
  LiveSeatSyncPublisher,
  type SeatSyncPublisher,
  type SeatSyncQueueBinding
} from '@b2b-saas-starter/billing/seat-sync'

// notifications
import { type NotificationEmailQueueBinding } from './notifications/notification-email-queue.ts'
import { LiveNotificationFeed } from './notifications/notification-feed.live.ts'
import { type NotificationFeed } from './notifications/notification-feed.ts'
import {
  type NotificationEmailEligibility,
  layerWithoutDependencies as NotificationEmailEligibilityLayer
} from './notifications/notification-email-eligibility.ts'
import {
  LiveNotificationPreferences,
  type NotificationPreferences
} from './notifications/notification-preferences.ts'

export type CapabilityServices =
  | AssistantConversations
  | AssistantTaskEvidence
  | AssistantAuthority
  | AssistantDirectory
  | AssistantAdmission
  | AssistantConversationLifecycle
  | WebhookInvestigationTasks
  | EmailDelivery
  | AccountLifecycle
  | AccountPreferencesService
  | ApiTokenRegistry
  | AuditEventLog
  | Billing
  | ResourceEntitlements
  | McpClientConnections
  | NotificationFeed
  | NotificationEmailEligibility
  | NotificationPreferences
  | PlatformUserAdmin
  | SeatSyncPublisher
  | SsoConnections
  | WebhookDeliveries
  | WebhookDeliveryAdmin
  | WebhookDispatch
  | WebhookEndpoints
  | WebhookPublisher
  | WorkspaceExports
  | PersonalDataExports
  | Retention
  | WorkspaceInvitations
  | WorkspaceLifecycle
  | WorkspaceMembership
  | WorkspaceOnboarding
  | WorkspaceSuspensionService
  | StrongAuthentication

/**
 * The optional provider ports and option bags `makeLiveCapabilitiesLayer`
 * consumes, declared once. Adding an optional binding means adding one field
 * here; `StarterEnv` composes this record beside its worker-binding names, and
 * the live-harness bag passes it straight through — no per-site field list to
 * keep in step.
 *
 * Every field is optional and explicitly `| undefined` (the repo runs with
 * `exactOptionalPropertyTypes`, so a bare `?:` would forbid passing a key
 * whose value is `undefined` — exactly what a worker env bag hands over for
 * an unset var).
 */
export type CapabilityBindings = {
  readonly assistantInvalidation?: ConversationInvalidationBinding | undefined
  readonly assistantTransport?: AssistantConversationTransport | undefined
  readonly assistantResource?: string | undefined
  readonly assistantLifecycle?: AssistantLifecycleBinding | undefined
  /** Independent append-only recovery evidence. Absent in local development. */
  readonly securityEvidence?: SecurityEvidenceSink | undefined
  readonly webhookQueue?: WebhookQueueBinding | undefined
  /**
   * The seat-sync queue the membership and invitation mutations enqueue onto.
   * Absent, those mutations publish nothing — the same provider-light posture
   * `webhookQueue` takes (CLAUDE.md rule 3).
   */
  readonly seatSyncQueue?: SeatSyncQueueBinding | undefined
  /**
   * The instant-email producer binding. Absent, Notifications persist and
   * show in the feed but no instant email is enqueued — the digest cron still
   * runs (CLAUDE.md rule 3).
   */
  readonly notificationEmailQueue?: NotificationEmailQueueBinding | undefined
  /**
   * Stripe checkout configuration (`STRIPE_SECRET_KEY` plus per-plan price
   * ids). Absent, checkout fails `provider_not_configured` and every other
   * surface keeps working — the same provider-light posture `webhookQueue`
   * takes (CLAUDE.md rule 3).
   */
  readonly billing?: BillingOptions | undefined
  /**
   * Adapter onto the organization plugin's member endpoints. Absent, membership
   * reads still work and mutations fail `CapabilityUnavailable` — the same
   * provider-light posture `webhookQueue` takes (CLAUDE.md rule 3).
   */
  readonly memberBinding?: WorkspaceMemberBinding | undefined
  /**
   * Adapter onto the organization plugin's invitation endpoints. Absent,
   * invitation reads still work and mutations fail `CapabilityUnavailable`.
   */
  readonly invitationBinding?: WorkspaceInvitationBinding | undefined
  /**
   * Adapter onto the organization plugin's workspace lifecycle endpoints
   * (create, rename, delete). Only create runs headerless; the other two need
   * the request's session headers, so the app supplies this per call.
   *
   * Absent, workspace reads work and lifecycle mutations fail
   * `CapabilityUnavailable`.
   */
  readonly lifecycleBinding?: WorkspaceLifecycleBinding | undefined
  /**
   * Adapter onto the admin plugin's user endpoints plus one organization-plugin
   * member call. Absent, `/admin` reads work and its mutations fail
   * `CapabilityUnavailable`.
   */
  readonly userAdminBinding?: PlatformUserAdminBinding | undefined
  /**
   * Adapter onto the organization plugin's leave/delete endpoints and the
   * core delete-user endpoint — all session-bound, so the app supplies it.
   * Absent, the deletion plan still reads and every teardown step fails
   * `CapabilityUnavailable`.
   */
  readonly accountLifecycleBinding?: AccountLifecycleBinding | undefined
  /**
   * The export queue and R2 bucket (ADR 0055). Absent, `WorkspaceExports`
   * reports unavailable and the settings page explains why — provider-light.
   */
  readonly workspaceExports?: LiveWorkspaceExportsOptions | undefined
  /**
   * Adapter onto the `sso` plugin's register/update/delete endpoints (ADR
   * 0055). Absent, connection reads and domain routing still work and the
   * settings mutations fail `CapabilityUnavailable` — the same provider-light
   * posture the other bindings take.
   */
  readonly ssoBinding?: WorkspaceSsoBinding | undefined
}

export function makeLiveCapabilitiesLayer(
  options: CapabilityBindings = {}
): Layer.Layer<CapabilityServices, never, Database | RawD1> {
  // One instance each: `LiveWebhookPublisher(options.webhookQueue)` called at
  // each use site would build distinct layers (Effect does not unify them), so
  // both the fan-out consumers and the merged layer share this value. The
  // seat-sync publisher follows the same rule for the same reason.
  const publisher = LiveWebhookPublisher(options.webhookQueue).pipe(
    Layer.provide(LiveAuditEventLog)
  )
  const seatSyncPublisher = LiveSeatSyncPublisher(options.seatSyncQueue)
  // Same one-instance rule for the preference store the feed resolves against.
  const preferences = LiveNotificationPreferences.pipe(Layer.provide(LiveAuditEventLog))
  const accountPreferences = LiveAccountPreferences.pipe(
    Layer.provide(LiveAuditEventLog)
  )
  const directory = LiveAssistantDirectory(
    options.securityEvidence,
    options.assistantInvalidation
  ).pipe(Layer.provide(LiveAuditEventLog))
  const membership = LiveWorkspaceMembership(
    options.memberBinding,
    options.securityEvidence
  ).pipe(Layer.provide(directory))
  // And for the feed: a service the shell reads AND the layer
  // `PlatformUserAdmin` is provided so its impersonation `notifyUser` lands in
  // the same instance every other consumer reads.
  const feed = LiveNotificationFeed({
    emailQueue: options.notificationEmailQueue
  }).pipe(Layer.provide(preferences), (notificationLayer) =>
    BillingNotificationLayer.pipe(Layer.provideMerge(notificationLayer))
  )
  const billing = LiveBilling(options.billing).pipe(
    Layer.provide(BillingWebhookLayer.pipe(Layer.provideMerge(publisher))),
    Layer.provide(PlatformHttpClientLive)
  )
  const entitlements = LiveResourceEntitlements.pipe(Layer.provide(billing))
  const suspension = LiveWorkspaceSuspension.pipe(
    Layer.provide(directory),
    Layer.provide(LiveAuditEventLog),
    Layer.provide(feed)
  )
  const emailEligibility = NotificationEmailEligibilityLayer.pipe(
    Layer.provide(feed),
    Layer.provide(preferences),
    Layer.provide(suspension),
    Layer.provide(LiveEmailDelivery)
  )
  // The four webhook services share D1 tables, not state, so each is built
  // from its own dependencies; only dispatch reads entitlements.
  const webhooks = Layer.mergeAll(
    LiveWebhookEndpoints.pipe(Layer.provide(billing)),
    LiveWebhookDeliveries,
    LiveWebhookDeliveryAdmin,
    LiveWebhookDispatch.pipe(Layer.provide(entitlements))
  )
  const tasks = LiveWebhookInvestigationTasks.pipe(Layer.provide(webhooks))
  const conversationLifecycle = AssistantConversationLifecycleLayer(
    options.assistantLifecycle
  ).pipe(Layer.provide(directory))
  return Layer.mergeAll(
    AssistantConversationsLayer(options.assistantTransport).pipe(
      Layer.provide(
        LiveAssistantAuthority(options.assistantResource).pipe(
          Layer.provide(LiveMcpClientConnections(options.securityEvidence))
        )
      )
    ),
    LiveAssistantAuthority(options.assistantResource).pipe(
      Layer.provide(LiveMcpClientConnections(options.securityEvidence))
    ),
    LiveAssistantAdmission.pipe(Layer.provide(LiveAuditEventLog)),
    tasks,
    AssistantTaskEvidenceLayer.pipe(Layer.provide(tasks)),
    LiveRetention,
    LiveEmailDelivery,
    LiveAccountLifecycle(
      options.accountLifecycleBinding,
      options.securityEvidence
    ).pipe(Layer.provide(billing)),
    LiveApiTokenRegistry(options.securityEvidence).pipe(
      Layer.provide(entitlements),
      Layer.provide(billing)
    ),
    billing,
    entitlements,
    LiveMcpClientConnections(options.securityEvidence),
    preferences,
    accountPreferences,
    emailEligibility,
    LiveSsoConnections(options.ssoBinding),
    webhooks,
    LiveWorkspaceInvitations(options.invitationBinding),
    membership,
    LiveWorkspaceLifecycle(options.lifecycleBinding, options.securityEvidence).pipe(
      Layer.provide(billing),
      Layer.provide(suspension)
    ),
    LivePlatformUserAdmin(options.userAdminBinding, options.securityEvidence),
    LiveWorkspaceOnboarding,
    LiveStrongAuthentication,
    LiveWorkspaceExports(options.workspaceExports).pipe(Layer.provide(suspension)),
    LivePersonalDataExports.pipe(
      Layer.provide(LiveEmailDelivery),
      Layer.provide(preferences),
      Layer.provide(accountPreferences),
      Layer.provide(membership),
      Layer.provide(LiveAuditEventLog)
    ),
    suspension
  ).pipe(
    Layer.provide(BillingAuditLayer),
    // The user-admin capability notifies the impersonated user below its
    // interface, the export adapter notifies the requester below its, and the
    // webhook capability's dead-letter notification rides the same provide —
    // the queue-wired `feed` is provided and exposed once, so one instance
    // serves all three.
    Layer.provideMerge(
      Layer.mergeAll(
        conversationLifecycle,
        LiveAuditEventLog,
        feed,
        publisher,
        seatSyncPublisher
      )
    ),
    // Outermost: conversation lifecycle and the merged members above all read
    // the one directory instance.
    Layer.provideMerge(directory)
  )
}
