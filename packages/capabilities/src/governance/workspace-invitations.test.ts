import { describe, expect, it } from 'vite-plus/test'

import { invitationStatuses } from '@b2b-saas-starter/db/enums'
import { isPendingInvitation } from './workspace-invitations.ts'

describe('invitation status', () => {
  it('leaves only a pending invitation open to a decision', () => {
    expect(invitationStatuses.filter(isPendingInvitation)).toEqual(['pending'])
  })
})
