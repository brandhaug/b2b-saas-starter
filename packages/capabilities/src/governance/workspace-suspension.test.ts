import { describe, expect, it } from '@effect/vitest'
import {
  initialWorkspaceSuspensionStatus,
  isSuspendedWorkspace,
  nextWorkspaceSuspensionStatus,
  workspaceSuspensionAuditEvent,
  workspaceSuspensionExplanation
} from './workspace-suspension.ts'

describe('workspace suspension transitions', () => {
  it('moves both directions between active and suspended', () => {
    expect(initialWorkspaceSuspensionStatus).toBe('active')
    expect(nextWorkspaceSuspensionStatus('active', 'suspend')).toBe('suspended')
    expect(nextWorkspaceSuspensionStatus('suspended', 'unsuspend')).toBe('active')
  })

  it('refuses a transition to the current status', () => {
    // A same-state request is a no-op: no write, no audit, no notice. The
    // assistant_workspace_suspension trigger agrees: it only fires when the
    // stored status actually changed.
    expect(nextWorkspaceSuspensionStatus('active', 'unsuspend')).toBeNull()
    expect(nextWorkspaceSuspensionStatus('suspended', 'suspend')).toBeNull()
  })

  it('keys the audit event and explanation on the committed status', () => {
    expect(workspaceSuspensionAuditEvent('suspended')).toBe('workspace.suspended')
    expect(workspaceSuspensionAuditEvent('active')).toBe('workspace.unsuspended')
    expect(workspaceSuspensionExplanation('suspended', 'Contact support.')).toBe(
      'Contact support.'
    )
    expect(workspaceSuspensionExplanation('active', 'Contact support.')).toBeNull()
    expect(isSuspendedWorkspace('suspended')).toBe(true)
    expect(isSuspendedWorkspace('active')).toBe(false)
  })
})
