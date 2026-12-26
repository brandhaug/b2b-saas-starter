import { m } from '@b2b-saas-starter/i18n/messages'
import { roleLabel } from '@/lib/value-labels'
import { type WorkspaceRole } from '@b2b-saas-starter/capabilities/governance/workspace-identity'
import { workspaceRoles } from '@/lib/permissions'

import { Button } from '@/components/ui/button'

export function RoleChangeButtons({
  currentRole,
  labelFor,
  disabled,
  onChange
}: {
  readonly currentRole: WorkspaceRole
  /** The button's accessible name for a given target role. */
  readonly labelFor: (role: WorkspaceRole) => string
  readonly disabled: boolean
  readonly onChange: (role: WorkspaceRole) => void
}) {
  return workspaceRoles.map((role) =>
    role === currentRole ? null : (
      <Button
        key={role}
        variant="ghost"
        disabled={disabled}
        aria-label={labelFor(role)}
        onClick={() => onChange(role)}
      >
        {m.shell_make_role({ role: roleLabel(role) })}
      </Button>
    )
  )
}
