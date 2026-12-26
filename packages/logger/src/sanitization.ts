// Telemetry accepts unknown SDK values. Only primitive, explicitly allowed fields leave this module.
// oxlint-disable anti-slop/no-runtime-typeof

import { Predicate, Result } from 'effect'

const OMITTED = '[omitted]'

/** Code-owned labels only. URLs, query strings, whitespace and email addresses are rejected. */
export function diagnosticLabel(value: unknown): string {
  if (typeof value === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,119}$/.test(value)) {
    return value
  }
  return OMITTED
}

const countFields = new Set([
  'unreadCount',
  'failedConversations',
  'cleanedConversations',
  'expiredReservations',
  'assistantAffectedConversations',
  'notificationEmailRecipients',
  'notificationEmailEnqueued',
  'billingFailureCount',
  'billingUnresolvedMs',
  'billingDriftCount',
  'billingConflictCount',
  'billingDelayedCount',
  'consecutiveFailures',
  'candidates',
  'digests',
  'sent',
  'failed'
])

const publicationFailureFields = new Set([
  'apiTokenLastUsed',
  'webhookPublish',
  'webhookDeadLetterNotification',
  'seatSyncPublish',
  'notificationEmailEnqueue',
  'webhookPermanentFailureNotification',
  'webhookFailureLadderNotification'
])

// Each degraded-provider reason key accepts only the labels its owner emits.
const providerReasonFields = new Map<string, ReadonlySet<string>>([
  ['securityEvidence', new Set(['gap', 'gap_alert_failed'])],
  [
    'notificationEmailEnqueueReason',
    new Set(['preferences_unavailable', 'recipients_unavailable', 'queue_rejected'])
  ],
  [
    'turnstileUnavailable',
    new Set([
      'no_response',
      'timeout',
      'status_3xx',
      'status_4xx',
      'status_5xx',
      'unparseable_body',
      'no_verdict'
    ])
  ]
])

// A narrowed failure's identity: a PascalCase `_tag`, or `untagged` for a
// thrown value without one. Never a message, so no spaces, quotes or SQL.
const CAUSE_TAG = /^(?:[A-Z][a-zA-Z0-9]{0,63}|untagged)$/

const configurationFields = new Set([
  'config.BETTER_AUTH_SECRET',
  'config.BETTER_AUTH_URL',
  'config.BETTER_AUTH_TRUSTED_ORIGINS'
])

const configurationReasons = new Set([
  'missing',
  'placeholder',
  'too-short',
  'malformed',
  'insecure'
])

const allowedFields = new Set([
  ...countFields,
  ...publicationFailureFields,
  ...configurationFields,
  ...providerReasonFields.keys(),
  'assistantAuthorityNotification',
  'emailTransport',
  'service',
  'event',
  'status',
  'outcome',
  'errorKind',
  'errorTag',
  'errorSummary',
  'causeTag',
  'environment',
  'region',
  'serviceVersion',
  'commitHash',
  'method',
  'routeTemplate',
  'handlerType',
  'scope',
  'traceId',
  'otelTraceId',
  'otelSpanId',
  'spanId',
  'workspaceId',
  'actorUserId',
  'tokenId',
  'recipientUserId',
  'notificationId',
  'stripeEventId',
  'billingOutcome',
  'billingFailureReason',
  'billingLifecycleStatus',
  'billingTerminalFailure',
  'billingLeaseReleaseFailed',
  'subjectId',
  'targetId',
  'eventType',
  'operation',
  'capability',
  'reason',
  'auditOperation',
  'auditCapability',
  'auditFailureReason',
  'exportId',
  'deliveryId',
  'endpointId',
  'webhookEndpointId',
  'jobId',
  'evidenceId',
  'evidenceKind',
  'queue',
  'skipReason',
  'messageId',
  'attempts',
  'ageMs',
  'rateLimitDegraded',
  'rateLimitFallback',
  'rateLimitBucket',
  'rateLimitCapacityRefused',
  'durationMs',
  'statusCode',
  'responseStatus',
  'sizeBytes',
  'count',
  'attempt',
  'quantity',
  'authenticated',
  'credential',
  'authReason',
  'authAuditBodyErrorTag',
  'plan',
  'signal',
  'service.name',
  'service.version',
  'event.name',
  'cloud.provider',
  'deployment.environment.name',
  'vcs.ref.head.revision',
  'outcome.status',
  'duration.ms',
  'http.request.method',
  'http.response.status_code',
  'exception.type',
  'status.interrupted',
  'fiberId'
])

const SUMMARY_MAX_LENGTH = 120
// `at <fn> (<file>:<line>:<col>)`, or the bare `at <file>:<line>:<col>` form.
const STACK_FRAME = /^at (?:.*\()?([^()\s]+):(\d+):(\d+)\)?$/
// A source file name, after the directories are dropped. No query strings, no
// data URLs, nothing that could carry a value.
const SAFE_FRAME_FILE = /^[a-zA-Z0-9_.-]{1,80}\.[cm]?[jt]sx?$/

function topFrame(line: string): string | undefined {
  const match = STACK_FRAME.exec(line.trim())
  if (match === null) {
    return undefined
  }
  const file = match[1]?.split(/[/\\]/).at(-1) ?? ''
  if (!SAFE_FRAME_FILE.test(file)) {
    return undefined
  }
  return `${file}-${match[2]}-${match[3]}`
}

/** Only read a source location after matching the complete, possibly multiline error header. */
export function diagnosticErrorSummary(defect: unknown): string | undefined {
  // Even an Error's stack can be a throwing getter.
  return Result.getOrUndefined(
    Result.try(() => {
      if (!Predicate.isError(defect)) {
        return
      }
      const { name, message, stack } = defect
      if (!/^[A-Za-z]{0,60}Error$/.test(name)) {
        return
      }
      const header = `${[name, message].filter(Boolean).join(': ')}\n`
      if (!stack?.startsWith(header)) {
        return name
      }
      const frame = topFrame(stack.slice(header.length).split('\n', 1)[0] ?? '')
      if (frame === undefined) {
        return name
      }
      return `${name}-${frame}`.slice(0, SUMMARY_MAX_LENGTH)
    })
  )
}

/** No recursion into arbitrary annotations: nested errors, headers and customer data are omitted. */
export function diagnosticFields(fields: object) {
  const result: Record<string, string | number | boolean> = {}
  for (const key of Object.keys(fields)) {
    const value: unknown = Object.getOwnPropertyDescriptor(fields, key)?.value
    // Only router-owned templates use this field. Raw request paths are never assigned here.
    if (key === 'routeTemplate') {
      if (typeof value === 'string' && /^\/[a-zA-Z0-9_./:*{}$-]{0,180}$/.test(value)) {
        result[key] = value
      }
      continue
    }
    if (key === 'emailTransport' && value !== 'cloudflare-email') {
      continue
    }
    if (
      (key === 'billingTerminalFailure' ||
        key === 'billingLeaseReleaseFailed' ||
        key === 'rateLimitCapacityRefused') &&
      typeof value !== 'boolean'
    ) {
      continue
    }
    if (key === 'handlerType' && value !== 'router' && value !== 'serverFn') {
      continue
    }
    if (key === 'scope' && value !== 'standalone') {
      continue
    }
    if (countFields.has(key) && typeof value !== 'number') {
      continue
    }
    if (publicationFailureFields.has(key) && value !== 'failed') {
      continue
    }
    const providerReasons = providerReasonFields.get(key)
    if (
      providerReasons !== undefined &&
      (typeof value !== 'string' || !providerReasons.has(value))
    ) {
      continue
    }
    if (key === 'causeTag' && (typeof value !== 'string' || !CAUSE_TAG.test(value))) {
      continue
    }
    if (key === 'authAuditBodyErrorTag' && value !== 'AuthAuditBodyUnreadable') {
      continue
    }
    if (key === 'assistantAuthorityNotification' && value !== 'host_unavailable') {
      continue
    }
    if (
      configurationFields.has(key) &&
      (typeof value !== 'string' || !configurationReasons.has(value))
    ) {
      continue
    }
    if (!allowedFields.has(key)) {
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value
    } else if (typeof value === 'boolean') {
      result[key] = value
    } else if (typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,120}$/.test(value)) {
      result[key] = value
    }
  }
  return result
}

/** The web request's known nested-run list gets the same scalar allowlist, one level only. */
export function diagnosticAnnotations(fields: Readonly<Record<string, unknown>>) {
  const safe = diagnosticFields(fields)
  if (!Array.isArray(fields['nested'])) {
    return safe
  }
  return {
    ...safe,
    nested: fields['nested'].flatMap((entry: unknown) => {
      if (typeof entry !== 'object' || entry === null) {
        return []
      }
      return [diagnosticFields(entry)]
    })
  }
}
