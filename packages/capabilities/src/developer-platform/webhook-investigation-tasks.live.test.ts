import { eq } from 'drizzle-orm'
import { Database } from '@b2b-saas-starter/db/service'
import { webhookInvestigationTasks } from '@b2b-saas-starter/db/schema/developer-platform'
import { UserId, WebhookDeliveryId } from '@b2b-saas-starter/db/ids'
import { Effect } from 'effect'
import { expect, layer } from '@effect/vitest'

import {
  approvedInvestigationTaskStatus,
  WebhookInvestigationTasks
} from './webhook-investigation-tasks.ts'
import {
  prepareInvestigationDelivery,
  webhookInvestigationTaskContractCases
} from './webhook-investigation-tasks.contract.ts'
import {
  inWorkspace,
  LIVE_SUITE_TIMEOUT,
  TestDatabase
} from '../testing/live-harness.ts'

const bindings = {
  webhookQueue: {
    send: () => Promise.resolve(),
    sendBatch: () => Promise.resolve()
  }
}

layer(TestDatabase, { timeout: LIVE_SUITE_TIMEOUT })(
  'live webhook investigation tasks',
  (it) => {
    for (const contractCase of webhookInvestigationTaskContractCases()) {
      it.effect(contractCase.name, () =>
        inWorkspace(
          'dev-contract-lab',
          contractCase.assert,
          { userId: UserId.make('usr_owner') },
          bindings
        )
      )
    }

    it.effect('reconciles an approval using only its retained replay ID', () =>
      inWorkspace(
        'dev-contract-lab',
        Effect.gen(function* () {
          const source = yield* prepareInvestigationDelivery(
            'retained-id',
            'dead_lettered'
          )
          const tasks = yield* WebhookInvestigationTasks
          const db = yield* Database
          const task = yield* tasks.create({
            deliveryId: source.deliveryId,
            question: 'Replay?'
          })
          const taskId = task.id
          const replayDeliveryId = WebhookDeliveryId.make('previously_approved')
          yield* db
            .update(webhookInvestigationTasks)
            .set({ status: approvedInvestigationTaskStatus, replayDeliveryId })
            .where(eq(webhookInvestigationTasks.id, taskId))
          expect(yield* tasks.approve({ taskId })).toMatchObject({
            replayDeliveryId,
            outcome: 'pending'
          })
          yield* db
            .update(webhookInvestigationTasks)
            .set({ replayDeliveryId: null })
            .where(eq(webhookInvestigationTasks.id, taskId))
          expect(yield* tasks.approve({ taskId }).pipe(Effect.flip)).toMatchObject({
            _tag: 'WebhookInvestigationTaskRejected',
            reason: 'proposal_changed'
          })
        }),
        { userId: UserId.make('usr_owner') },
        bindings
      )
    )

    it.effect('persists a task across separate workspace service calls', () =>
      Effect.gen(function* () {
        const taskId = yield* inWorkspace(
          'dev-contract-lab',
          Effect.gen(function* () {
            const source = yield* prepareInvestigationDelivery(
              'live-persistence',
              'dead_lettered'
            )
            const tasks = yield* WebhookInvestigationTasks
            const task = yield* tasks.create({
              deliveryId: source.deliveryId,
              question: 'Can a later request find this task?'
            })
            return task.id
          }),
          { userId: UserId.make('usr_owner') },
          bindings
        )

        const saved = yield* inWorkspace(
          'dev-contract-lab',
          Effect.flatMap(WebhookInvestigationTasks, (tasks) => tasks.get({ taskId })),
          { userId: UserId.make('usr_owner') },
          bindings
        )
        expect(saved).toMatchObject({
          id: taskId,
          question: 'Can a later request find this task?',
          status: 'proposed',
          diagnosis: 'receiver_unavailable'
        })
      })
    )
  }
)
