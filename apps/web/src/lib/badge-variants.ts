import { type Invitation } from '@b2b-saas-starter/capabilities/governance/workspace-invitations'
import { type WorkspaceExport } from '@b2b-saas-starter/capabilities/governance/workspace-export'
import { type WorkspaceRole } from '@b2b-saas-starter/capabilities/governance/workspace-identity'
import { type Badge } from '@/components/ui/badge'

export type BadgeVariant = NonNullable<React.ComponentProps<typeof Badge>['variant']>

/**
 * Administrative membership editor role emphasis. Owners are singled out here
 * because ownership grants deserve attention. Member rosters use neutral role
 * labels so the person's identity leads the row. Status hues remain for states.
 */
export function roleVariant(role: WorkspaceRole): BadgeVariant {
  if (role === 'owner') {
    return 'default'
  }
  return 'neutral'
}

// Only a pending invitation still needs attention from the workspace.
export function invitationStatusVariant(status: Invitation['status']): BadgeVariant {
  if (status === 'pending') {
    return 'warn'
  }
  if (status === 'accepted') {
    return 'neutral'
  }
  return 'outline'
}

// A fallback keeps unknown free-text statuses visible rather than crashing
// the render — the column is free-text by design.
export function webhookDeliveryStatusVariant(status: string): BadgeVariant {
  if (status === 'delivered') {
    return 'ok'
  }
  if (
    status === 'failed' ||
    status === 'failed_permanent' ||
    status === 'dead_lettered'
  ) {
    return 'destructive'
  }
  if (status === 'pending') {
    return 'warn'
  }
  return 'outline'
}

export function workspaceExportStatusVariant(
  status: WorkspaceExport['status']
): BadgeVariant {
  if (status === 'pending') {
    return 'warn'
  }
  if (status === 'ready') {
    return 'ok'
  }
  return 'destructive'
}

/**
 * Audit actor type → badge variant. Like a role, an actor type is identity,
 * not a state — no status hue and no emphasis: a session user and the
 * platform acting alone are both filled neutral pills, and a machine
 * credential takes the bordered `outline` pill, visible without claiming a
 * state. Unknown values (a row newer than the vocabulary) fall back to
 * `outline`, the badge vocabulary's home for exactly that.
 */
export function auditActorTypeVariant(actorType: string): BadgeVariant {
  if (actorType === 'user' || actorType === 'system') {
    return 'neutral'
  }
  return 'outline'
}

export function enabledVariant(enabled: boolean): BadgeVariant {
  return enabled ? 'ok' : 'neutral'
}
