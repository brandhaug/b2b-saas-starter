import { m } from '@b2b-saas-starter/i18n/messages'
import { Schema } from 'effect'

const NonBlankName = Schema.String.check(Schema.isPattern(/\S/))
export const WorkspaceName = NonBlankName.check(Schema.isMaxLength(80))
const isNonBlank = Schema.is(NonBlankName)
const isWorkspaceName = Schema.is(WorkspaceName)

export function validateWorkspaceName(value: string): string | undefined {
  if (isWorkspaceName(value)) {
    return
  }
  return isNonBlank(value) ? m.workspace_name_maximum() : m.workspace_name_required()
}
