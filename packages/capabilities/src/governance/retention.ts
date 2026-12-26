import { Context, type Effect, Schema, Record } from 'effect'
import { type CapabilityUnavailable } from '@b2b-saas-starter/failure/capability'

export const RetentionPolicy = Schema.Struct({
  version: Schema.String,
  target: Schema.String,
  auditDays: Schema.Finite,
  notificationDays: Schema.Finite,
  invitationDays: Schema.Finite,
  tokenDays: Schema.Finite,
  exportDays: Schema.Finite,
  billingDays: Schema.Finite,
  emailDays: Schema.Finite,
  unresolvedEmailDays: Schema.Finite,
  batchSize: Schema.Finite,
  workBudget: Schema.Finite,
  destructiveEnabled: Schema.Boolean,
  recoveryVerified: Schema.Boolean,
  policyApprovalDigest: Schema.optionalKey(Schema.String),
  previewDigest: Schema.optionalKey(Schema.String),
  recoveryEvidenceRef: Schema.optionalKey(Schema.String)
})
export type RetentionPolicy = typeof RetentionPolicy.Type

// oxlint-disable-next-line unicorn/throw-new-error -- Schema.TaggedError is a curried error factory
export class RetentionPolicyError extends Schema.TaggedError<RetentionPolicyError>()(
  'RetentionPolicyError',
  { reason: Schema.String }
) {}

export const RetentionMode = Schema.Literals(['preview', 'execute'])
export type RetentionMode = typeof RetentionMode.Type

export const RetentionRecordClass = Schema.Literals([
  'audit',
  'notifications',
  'invitations',
  'sessions',
  'verification',
  'api_tokens',
  'exports',
  'billing_events',
  'email_deliveries',
  'oauth_tokens',
  'webhooks',
  'export_secrets',
  'webhook_secrets',
  'email_unresolved',
  'oauth_assertions',
  'billing_checkouts',
  'billing_notices',
  'personal_data_exports'
])
export type RetentionRecordClass = typeof RetentionRecordClass.Type

export const RetentionCounts = Schema.Record(RetentionRecordClass, Schema.Finite)
export type RetentionCounts = typeof RetentionCounts.Type

export const RetentionRuleResult = Schema.Struct({
  recordClass: RetentionRecordClass,
  cutoff: Schema.String,
  scanned: Schema.Finite,
  candidates: Schema.Finite,
  deleted: Schema.Finite,
  hasMore: Schema.Boolean,
  lastSuccessAt: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Schema.String)
})
export type RetentionRuleResult = typeof RetentionRuleResult.Type

export const RetentionResult = Schema.Struct({
  mode: RetentionMode,
  evaluatedAt: Schema.String,
  policyDigest: Schema.String,
  cutoffs: Schema.Record(Schema.String, Schema.String),
  candidates: RetentionCounts,
  deleted: RetentionCounts,
  failed: Schema.Finite,
  backlog: Schema.Finite,
  status: Schema.Literals(['success', 'disabled', 'failed']),
  records: Schema.Array(RetentionRuleResult),
  recovery: Schema.Struct({
    exports: Schema.Finite,
    webhooks: Schema.Finite,
    capped: Schema.Boolean
  })
})
export type RetentionResult = typeof RetentionResult.Type

export type RetentionRunInput = {
  readonly now?: Date
  readonly mode: RetentionMode
  readonly policy: RetentionPolicy
}

export type RetentionService = {
  readonly run: (
    input: RetentionRunInput
  ) => Effect.Effect<RetentionResult, RetentionPolicyError | CapabilityUnavailable>
}

export class Retention extends Context.Service<Retention, RetentionService>()(
  '@b2b-saas-starter/capabilities/Retention'
) {}

const zeros = Schema.decodeUnknownSync(RetentionCounts)(
  Record.fromIterableWith(RetentionRecordClass.literals, (key) => [key, 0])
)
export function emptyCounts(): RetentionCounts {
  return { ...zeros }
}
