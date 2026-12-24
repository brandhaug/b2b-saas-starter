import * as m from '@b2b-saas-starter/i18n/messages'
import { DEFAULT_LOCALE, type Locale } from '@b2b-saas-starter/i18n/locale'
// #region feature:workspace-exports
import { formatDateTime } from '@b2b-saas-starter/i18n/format'
// #endregion feature:workspace-exports
import { Schema } from 'effect'
import {
  isSecurityNotificationKind,
  type NotificationKind
} from './notification-kinds.ts'

/**
 * Durable data for a system notification. The event name is stable while its
 * parameters carry the values that made that occurrence different. A null
 * event on a notification means its title and message are user authored.
 */
const WebhookPermanentEvent = Schema.Struct({
  type: Schema.Literal('webhook.permanent'),
  endpointUrl: Schema.String,
  eventType: Schema.String
})
const WebhookDeadLetterEvent = Schema.Struct({
  type: Schema.Literal('webhook.dead_letter'),
  endpointUrl: Schema.String,
  eventType: Schema.String,
  attempts: Schema.Finite
})
const WebhookLadderThresholdEvent = Schema.Struct({
  type: Schema.Literal('webhook.ladder_threshold'),
  target: Schema.String,
  consecutiveFailures: Schema.Finite
})
const WebhookLadderWarningEvent = Schema.Struct({
  type: Schema.Literal('webhook.ladder_warning'),
  target: Schema.String,
  consecutiveFailures: Schema.Finite,
  disableAt: Schema.Finite
})
const AccountImpersonatedEvent = Schema.Struct({
  type: Schema.Literal('account.impersonated'),
  adminName: Schema.String,
  minutes: Schema.Finite
})
// #region feature:workspace-exports
const WorkspaceExportReadyEvent = Schema.Struct({
  type: Schema.Literal('workspace.export_ready'),
  workspaceName: Schema.String,
  expiresAt: Schema.String
})
// #endregion feature:workspace-exports
const BillingPlanChangedEvent = Schema.Struct({
  type: Schema.Literal('billing.plan_changed'),
  planName: Schema.String
})
const WorkspaceMemberJoinedEvent = Schema.Struct({
  type: Schema.Literal('workspace_member.joined'),
  memberName: Schema.String,
  workspaceName: Schema.String,
  role: Schema.String
})
const ApiTokenCreatedEvent = Schema.Struct({
  type: Schema.Literal('api_token.created'),
  actorName: Schema.String,
  tokenName: Schema.String,
  scopes: Schema.String
})
const SsoTestFailedEvent = Schema.Struct({
  type: Schema.Literal('sso.test_failed'),
  protocol: Schema.String,
  domain: Schema.String,
  reasonCode: Schema.String
})
const WorkspaceSuspensionChangedEvent = Schema.Struct({
  type: Schema.Literal('workspace.suspension_changed'),
  status: Schema.Literals(['active', 'suspended']),
  customerExplanation: Schema.NullOr(Schema.String)
})

/** Schema used at the JSON storage and HTTP boundary for durable events. */
export const NotificationEventSchema = Schema.Union([
  WebhookPermanentEvent,
  WebhookDeadLetterEvent,
  WebhookLadderThresholdEvent,
  WebhookLadderWarningEvent,
  AccountImpersonatedEvent,
  // #region feature:workspace-exports
  WorkspaceExportReadyEvent,
  // #endregion feature:workspace-exports
  BillingPlanChangedEvent,
  WorkspaceMemberJoinedEvent,
  ApiTokenCreatedEvent,
  SsoTestFailedEvent,
  WorkspaceSuspensionChangedEvent
]).pipe(Schema.toTaggedUnion('type'))
export type SystemNotificationEvent = typeof NotificationEventSchema.Type

export type RenderedNotificationEvent = {
  readonly title: string
  readonly message: string
}

export type NotificationCopyInput = {
  readonly title: string
  readonly message: string
  readonly event?: SystemNotificationEvent | undefined
}

/** Render stored user copy or the current localized copy for a system event. */
export function renderNotificationCopy(
  notification: NotificationCopyInput,
  locale: Locale = DEFAULT_LOCALE,
  timeZone = 'UTC'
): RenderedNotificationEvent {
  if (notification.event === undefined) {
    return { title: notification.title, message: notification.message }
  }
  return renderNotificationEvent(notification.event, { locale, timeZone })
}

/** Security and suspension state notices remain deliverable during suspension. */
export function isAllowedDuringWorkspaceSuspension(input: {
  readonly kind: NotificationKind
  readonly event?: SystemNotificationEvent | undefined
}): boolean {
  return (
    isSecurityNotificationKind(input.kind) ||
    input.event?.type === 'workspace.suspension_changed'
  )
}

/** Render an event with the recipient's current locale, including old rows. */
export function renderNotificationEvent(
  input: SystemNotificationEvent,
  recipient: { readonly locale?: Locale; readonly timeZone?: string } = {}
): RenderedNotificationEvent {
  const options = { locale: recipient.locale ?? DEFAULT_LOCALE }
  return NotificationEventSchema.match(input, {
    'workspace.suspension_changed': (event) => {
      let customerExplanation = ''
      if (event.customerExplanation !== null) {
        customerExplanation = ` ${event.customerExplanation}`
      }
      let title =
        m.backend_email_notification_event_workspace_suspension_changed_active_title(
          {},
          options
        )
      let message =
        m.backend_email_notification_event_workspace_suspension_changed_active_message(
          {},
          options
        )
      if (event.status === 'suspended') {
        title =
          m.backend_email_notification_event_workspace_suspension_changed_suspended_title(
            {},
            options
          )
        message =
          m.backend_email_notification_event_workspace_suspension_changed_suspended_message(
            { customerExplanation },
            options
          )
      }
      return {
        title,
        message
      }
    },
    'webhook.permanent': (event) => {
      return {
        title: m.backend_email_notification_event_webhook_permanent_title({}, options),
        message: m.backend_email_notification_event_webhook_permanent_message(
          { endpointUrl: event.endpointUrl, eventType: event.eventType },
          options
        )
      }
    },
    'webhook.dead_letter': (event) => {
      return {
        title: m.backend_email_notification_event_webhook_dead_letter_title(
          {},
          options
        ),
        message: m.backend_email_notification_event_webhook_dead_letter_message(
          {
            endpointUrl: event.endpointUrl,
            eventType: event.eventType,
            attempts: event.attempts
          },
          options
        )
      }
    },
    'webhook.ladder_threshold': (event) => {
      return {
        title: m.backend_email_notification_event_webhook_ladder_threshold_title(
          {},
          options
        ),
        message: m.backend_email_notification_event_webhook_ladder_threshold_message(
          {
            target: event.target,
            consecutiveFailures: event.consecutiveFailures
          },
          options
        )
      }
    },
    'webhook.ladder_warning': (event) => {
      return {
        title: m.backend_email_notification_event_webhook_ladder_warning_title(
          {},
          options
        ),
        message: m.backend_email_notification_event_webhook_ladder_warning_message(
          {
            target: event.target,
            consecutiveFailures: event.consecutiveFailures,
            disableAt: event.disableAt
          },
          options
        )
      }
    },
    'account.impersonated': (event) => {
      return {
        title: m.backend_email_notification_event_impersonation_title({}, options),
        message: m.backend_email_notification_event_impersonation_message(
          { adminName: event.adminName, minutes: event.minutes },
          options
        )
      }
    },
    // #region feature:workspace-exports
    'workspace.export_ready': (event) => {
      return {
        title: m.backend_email_notification_event_export_ready_title({}, options),
        message: m.backend_email_notification_event_export_ready_message(
          {
            workspaceName: event.workspaceName,
            expiresAt: formatDateTime(
              event.expiresAt,
              options.locale,
              { dateStyle: 'medium', timeStyle: 'short' },
              recipient.timeZone ?? 'UTC'
            )
          },
          options
        )
      }
    },
    // #endregion feature:workspace-exports
    'billing.plan_changed': (event) => {
      return {
        title: m.backend_email_notification_event_plan_changed_title(
          { planName: event.planName },
          options
        ),
        message: m.backend_email_notification_event_plan_changed_message(
          { planName: event.planName },
          options
        )
      }
    },
    'workspace_member.joined': (event) => {
      let role = event.role
      if (event.role === 'owner') {
        role = m.backend_email_notification_event_member_role_owner({}, options)
      } else if (event.role === 'admin') {
        role = m.backend_email_notification_event_member_role_admin({}, options)
      } else if (event.role === 'member') {
        role = m.backend_email_notification_event_member_role_member({}, options)
      }
      return {
        title: m.backend_email_notification_event_member_joined_title({}, options),
        message: m.backend_email_notification_event_member_joined_message(
          {
            memberName: event.memberName,
            workspaceName: event.workspaceName,
            role
          },
          options
        )
      }
    },
    'api_token.created': (event) => {
      return {
        title: m.backend_email_notification_event_token_created_title({}, options),
        message: m.backend_email_notification_event_token_created_message(
          {
            actorName: event.actorName,
            tokenName: event.tokenName,
            scopes: event.scopes
          },
          options
        )
      }
    },
    'sso.test_failed': (event) => {
      let reason = m.backend_email_notification_event_sso_reason_unknown({}, options)
      switch (event.reasonCode) {
        case 'discovery_unreachable': {
          reason = m.backend_email_notification_event_sso_reason_discovery_unreachable(
            {},
            options
          )
          break
        }
        case 'discovery_invalid': {
          reason = m.backend_email_notification_event_sso_reason_discovery_invalid(
            {},
            options
          )
          break
        }
        case 'saml_metadata_invalid': {
          reason = m.backend_email_notification_event_sso_reason_saml_metadata_invalid(
            {},
            options
          )
          break
        }
        case 'saml_metadata_missing_entry_point': {
          reason =
            m.backend_email_notification_event_sso_reason_saml_metadata_missing_entry_point(
              {},
              options
            )
          break
        }
      }
      return {
        title: m.backend_email_notification_event_sso_failed_title({}, options),
        message: m.backend_email_notification_event_sso_failed_message(
          {
            protocol: event.protocol.toUpperCase(),
            domain: event.domain,
            reason
          },
          options
        )
      }
    }
  })
}
