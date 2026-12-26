import { expectTypeOf } from 'vite-plus/test'
import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { ApiTokenId, WebhookDeliveryId, WebhookEndpointId } from './ids.ts'

describe('resource identity boundaries', () => {
  it('rejects empty input and preserves wire strings', () => {
    for (const schema of [ApiTokenId, WebhookEndpointId, WebhookDeliveryId]) {
      expect(Schema.is(schema)('')).toBe(false)
      expect(Schema.decodeSync(schema)('resource-id')).toBe('resource-id')
      expect(Schema.encodeSync(schema)(schema.make('resource-id'))).toBe('resource-id')
    }
  })

  it('keeps resource kinds distinct in TypeScript', () => {
    expectTypeOf<WebhookEndpointId>().not.toExtend<ApiTokenId>()
    expectTypeOf<WebhookEndpointId>().not.toExtend<WebhookDeliveryId>()
    expectTypeOf<WebhookDeliveryId>().not.toExtend<WebhookEndpointId>()
  })
})
