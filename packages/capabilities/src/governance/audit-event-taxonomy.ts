/**
 * The audit event vocabulary (ADR 0025's taxonomy decision): the single source
 * every producer, the seed fixture, and the capability write boundary import
 * from.
 *
 * Naming is `<namespace>.<past_tense_verb>`, snake_case, with a `_failed`
 * suffix for the failure half of a success/failure pair. Namespaces follow the
 * bounded contexts: `auth.` (account lifecycle over the auth catchall,
 * including SSO sign-in), `api_token.` / `webhook_endpoint.` / `mcp_client.`
 * (developer platform), `workspace.` / `workspace_member.` /
 * `workspace_invitation.` / `workspace_sso.` (governance), `system_admin.`
 * (Better Auth admin endpoints — system-level, no workspace), `account.`
 * (self-service account deletion — system-level, actorless because the actor
 * row is gone by the time it records).
 *
 * The unions are enforced at the WRITE boundary (`AuditEventLog.record` /
 * `prepareRecord` input). The read path stays lenient (`Schema.String` on the
 * wire) so legacy or unknown rows never break listing; UI owns a human label
 * map keyed off these constants and prettifies anything unknown.
 */

/** Every audit event type, for UI dropdowns; the union derives from it. */
export const AUDIT_EVENT_TYPES = [
  // developer-platform
  'api_token.created',
  'api_token.revoked',
  'api_token.replaced',
  'webhook_endpoint.created',
  'webhook_endpoint.updated',
  'webhook_endpoint.deleted',
  'webhook_endpoint.secret_rotated',
  // The failure ladder's terminal rung (ADR 0062 addendum): the background
  // worker disabled the endpoint after 20 consecutive failed deliveries.
  'webhook_endpoint.auto_disabled',
  'webhook.delivery_failed',
  'webhook.delivery_dead_lettered',
  'webhook.delivery_replayed',
  'assistant_conversation.created',
  'assistant_conversation.policy_changed',
  'assistant_conversation.deleted',
  'assistant_attempt.reserved',
  'assistant_attempt.committed',
  'assistant_attempt.released',
  'assistant_attempt.finished',
  'assistant_task.created',
  'assistant_task.approved',
  'assistant_task.cancelled',
  // developer-platform — MCP Clients connected through OAuth (ADR 0068)
  'mcp_client.consent_granted',
  'mcp_client.consent_revoked',
  // governance — workspace lifecycle
  'workspace.created',
  'workspace.renamed',
  'workspace.deleted',
  'workspace.suspended',
  'workspace.unsuspended',
  'workspace.onboarding_dismissed',
  // #region feature:workspace-exports
  // governance — workspace data export (ADR 0055)
  'workspace.export_requested',
  'workspace.export_completed',
  'workspace.export_failed',
  'workspace.export_downloaded',
  // #endregion feature:workspace-exports
  'auth.personal_data_exported',
  // governance — membership
  'workspace_member.added',
  'workspace_member.removed',
  'workspace_member.role_changed',
  // governance — invitations
  'workspace_invitation.sent',
  'workspace_invitation.canceled',
  'workspace_invitation.accepted',
  // governance — SSO connections (ADR 0069). The sign-in pair is `auth.`: it
  // records over the auth catchall, next to the credential sign-in events.
  'workspace_sso.connection_created',
  'workspace_sso.connection_updated',
  'workspace_sso.connection_removed',
  'auth.sso_sign_in',
  'auth.sso_sign_in_failed',
  // billing
  'billing.resource_selection_updated',
  'billing.checkout_started',
  'billing.portal_opened',
  'billing.plan_changed',
  'billing.payment_failed',
  'billing.grace_expiring',
  'billing.payment_recovered',
  'billing.seats_changed',
  'billing.sync_retry_requested',
  // notifications — a user changed how one kind reaches them by email
  'notification_preference.changed',
  // account lifecycle over the auth catchall
  'auth.sign_in',
  'auth.sign_in_failed',
  'auth.sign_up',
  'auth.sign_up_failed',
  'auth.password_reset_requested',
  'auth.password_reset',
  'auth.password_reset_failed',
  'auth.recovery_started',
  'auth.email_verified',
  'auth.email_verification_failed',
  // signed-in account changes over the auth catchall (the credential path has
  // its reset pair above; these are the changes a live session makes)
  'auth.password_changed',
  'auth.password_change_failed',
  'auth.email_changed',
  'auth.email_change_failed',
  'auth.user_updated',
  'auth.user_update_failed',
  'auth.sign_out',
  'auth.sign_out_failed',
  'auth.session_revoked',
  'auth.session_revocation_failed',
  // self-service account deletion (system-level, recorded after the row is gone)
  'account.deleted',
  // two-factor lifecycle over the auth catchall
  'auth.two_factor_enabled',
  'auth.two_factor_enabled_failed',
  'auth.two_factor_disabled',
  'auth.two_factor_disable_failed',
  'auth.two_factor_verified',
  'auth.two_factor_verification_failed',
  'auth.two_factor_backup_codes_rotated',
  'auth.two_factor_backup_codes_rotation_failed',
  // passkey lifecycle over the auth catchall (ADR 0056)
  'auth.passkey_added',
  'auth.passkey_added_failed',
  'auth.passkey_removed',
  'auth.passkey_removed_failed',
  // social account linking (from the auth instance's account hooks —
  // successes only; a refused link is the callback's sign-in failure event)
  'auth.account_linked',
  'auth.account_unlinked',
  // Better Auth admin endpoints (system-level)
  'system_admin.user_created',
  'system_admin.user_creation_failed',
  'system_admin.user_removed',
  'system_admin.user_removal_failed',
  'system_admin.user_role_changed',
  'system_admin.user_role_change_failed',
  'system_admin.user_banned',
  'system_admin.user_ban_failed',
  'system_admin.user_unbanned',
  'system_admin.user_unban_failed',
  'system_admin.user_password_set',
  'system_admin.user_password_set_failed',
  'system_admin.impersonation_started',
  'system_admin.impersonation_start_failed',
  'system_admin.impersonation_stopped',
  'system_admin.impersonation_stop_failed',
  'system_admin.user_session_revoked',
  'system_admin.user_session_revocation_failed'
] as const

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number]

/**
 * Every audit target type. The union is derived from this tuple, same as the
 * event vocabulary above.
 */
const AUDIT_TARGET_TYPES = [
  'user',
  'session',
  'api_token',
  'webhook_endpoint',
  'assistant_task',
  'assistant_conversation',
  'assistant_attempt',
  'mcp_client',
  'workspace',
  'workspace_member',
  'workspace_invitation',
  // #region feature:workspace-exports
  'workspace_export',
  // #endregion feature:workspace-exports
  'workspace_sso_connection'
] as const

export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number]
