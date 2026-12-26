import * as runtime from '@b2b-saas-starter/capabilities/runtime'
import { it, expect, vi } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { recoverBillingDeadLetter } from './billing-dead-letter-consumer.ts'
import { recordDeadLetter } from './webhook-consumer.ts'

for (const [consumer, body] of [
  [
    recordDeadLetter,
    {
      workspaceId: 'ws_1',
      endpointId: 'wh_1',
      deliveryId: 'whd_1',
      eventType: 'api_token.created',
      payload: {}
    }
  ],
  [
    recoverBillingDeadLetter,
    { kind: 'billing.seat_sync', workspaceId: 'ws_1', reason: 'member_added' }
  ]
] as const) {
  it.effect(
    `${consumer.name} retries an unexpected defect only while a redelivery remains`,
    () =>
      Effect.gen(function* () {
        const capabilities = vi
          .spyOn(runtime, 'selectCapabilitiesLayer')
          .mockReturnValue(
            Layer.effectContext(Effect.die('unexpected initialization failure'))
          )
        try {
          expect(yield* consumer({ id: 'dead-letter', attempts: 1, body }, {})).toBe(
            'retry'
          )
          expect(yield* consumer({ id: 'dead-letter', attempts: 2, body }, {})).toBe(
            'ack'
          )
        } finally {
          capabilities.mockRestore()
        }
      })
  )
}
