import { WorkspaceId } from '@b2b-saas-starter/db/ids'
import { workspaces } from '@b2b-saas-starter/db/schema/workspaces'
import { Database } from '@b2b-saas-starter/db/service'
import { NotificationFeed } from '@b2b-saas-starter/capabilities/notifications/notification-feed'
import { layerWithoutDependencies as NotificationEmailEligibilityLayer } from '@b2b-saas-starter/capabilities/notifications/notification-email-eligibility'
import { LiveNotificationPreferences } from '@b2b-saas-starter/capabilities/notifications/notification-preferences'
import { LiveAuditEventLog } from '@b2b-saas-starter/capabilities/governance/audit-event-log.live'
import { WorkspaceSuspensionService } from '@b2b-saas-starter/capabilities/governance/workspace-suspension'
import { TestDatabase } from '@b2b-saas-starter/capabilities/testing/live-harness'
import { LiveEmailDelivery } from '@b2b-saas-starter/capabilities/email-delivery/email-delivery.live'
import {
  EmailDispatcher,
  type EmailDeliveryResult,
  EmailSendError,
  type EmailMessage
} from '@b2b-saas-starter/email'
import { Effect, Layer } from 'effect'
export const unusedFeed = NotificationFeed.of({
  list: Effect.die('unused'),
  listPage: () => Effect.die('unused'),
  unreadCount: Effect.die('unused'),
  countVisibleToUser: () => Effect.die('unused'),
  markRead: () => Effect.die('unused'),
  notifyUser: () => Effect.die('unused'),
  prepareRecipient: () => Effect.die('unused'),
  prepareWorkspaceOwners: () => Effect.die('unused'),
  notifyWorkspaceOwners: () => Effect.die('unused'),
  create: () => Effect.die('unused'),
  loadForEmail: () => Effect.die('unused'),
  record: () => Effect.die('unused'),
  listDigestCandidates: () => Effect.die('unused')
})

export const workspace = {
  id: WorkspaceId.make('wrk_1'),
  slug: 'starter-lab',
  name: 'Starter Lab'
}

export function stubDispatcher(
  sent: Array<EmailMessage>,
  fail = false,
  providerMessageId?: string
): Layer.Layer<EmailDispatcher> {
  return Layer.succeed(EmailDispatcher)({
    send: (message) => {
      if (fail) {
        return Effect.fail(
          new EmailSendError({
            message: 'boom',
            to: message.to,
            subject: message.subject,
            failureKind: 'transient'
          })
        )
      }
      return Effect.sync(() => {
        sent.push(message)
        if (providerMessageId !== undefined) {
          return {
            mode: 'cloudflare-email',
            to: message.to,
            subject: message.subject,
            providerMessageId
          } satisfies EmailDeliveryResult
        }
        return {
          mode: 'log',
          to: message.to,
          subject: message.subject
        } satisfies EmailDeliveryResult
      })
    }
  })
}

const workspaceActive = Layer.succeed(WorkspaceSuspensionService)({
  list: Effect.succeed([]),
  get: () => Effect.die('unused'),
  requireAllowed: () => Effect.void,
  transition: () => Effect.die('unused')
})

/** The workspace every notification below belongs to. */
const NotificationWorkspace = Layer.effectDiscard(
  Effect.gen(function* () {
    const db = yield* Database
    yield* db.insert(workspaces).values(workspace)
  })
)

export const NotificationStores = Layer.mergeAll(
  LiveEmailDelivery,
  LiveNotificationPreferences.pipe(Layer.provide(LiveAuditEventLog)),
  NotificationWorkspace
).pipe(Layer.provideMerge(TestDatabase))

/** The consumer's services around the suite's stores, with the edges stubbed. */
export function consumerLayer(
  feed: Layer.Layer<NotificationFeed>,
  dispatcher: Layer.Layer<EmailDispatcher>,
  suspension: Layer.Layer<WorkspaceSuspensionService> = workspaceActive
) {
  return Layer.merge(
    NotificationEmailEligibilityLayer.pipe(
      Layer.provide(Layer.merge(feed, suspension))
    ),
    dispatcher
  )
}
