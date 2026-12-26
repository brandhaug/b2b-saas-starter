// oxlint-disable-next-line import/no-unassigned-import -- The feed and suspension checks run against the seeded D1.
import '@/test/seeded-worker-env'
import { actor } from '@/test/handler-session'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import {
  demoUserIdentity,
  seedWorkspaceRecord
} from '@b2b-saas-starter/capabilities/seed-identity'
import { Effect } from 'effect'
import { expect, it } from 'vite-plus/test'
import { runCapabilities } from '../capabilities'
import {
  listNotificationsHandler,
  markNotificationsReadHandler
} from './notifications.effects'

it('enforces privileged authentication and suspension on direct bell reads and writes', async () => {
  const input = { workspaceSlug: seedWorkspaceRecord.slug }
  actor.userId = demoUserIdentity.id
  await expect(listNotificationsHandler(input)).rejects.toMatchObject({
    code: 'strong_authentication_required'
  })
  actor.userId = 'usr_dev'
  const notifications = await listNotificationsHandler(input)
  expect(notifications.length).toBeGreaterThan(0)
  await runCapabilities(
    Effect.flatMap(WorkspaceSuspensionService, (service) =>
      service.transition({
        workspaceId: seedWorkspaceRecord.id,
        action: 'suspend',
        actor: { userId: demoUserIdentity.id },
        internalReason: 'operator note',
        customerExplanation: 'Contact support.'
      })
    )
  )
  await expect(listNotificationsHandler(input)).rejects.toMatchObject({
    code: 'workspace_suspended'
  })
  await expect(
    markNotificationsReadHandler({ ...input, ids: notifications.map(({ id }) => id) })
  ).rejects.toMatchObject({ code: 'workspace_suspended' })
})
