import { type UserId } from '@b2b-saas-starter/db/ids'
import { describe, expect, it } from '@effect/vitest'
import { type AssistantConversationLifecycle } from './assistant/lifecycle.ts'

/**
 * Type-level guards for positional identity arguments the audits named. Each
 * site has a correct-order call that must compile and a swapped call whose
 * `@ts-expect-error` is the assertion; the functions never run.
 */
type Lifecycle = AssistantConversationLifecycle['Service']

function lifecycleOwnerPosition(lifecycle: Lifecycle, userId: UserId, otherId: string) {
  return [
    lifecycle.deleteOwned(userId, otherId),
    // @ts-expect-error A conversation id cannot name the deleting owner.
    lifecycle.deleteOwned(otherId, userId),
    lifecycle.collectForExport(userId, otherId),
    // @ts-expect-error A session id cannot name the exporting owner.
    lifecycle.collectForExport(otherId, userId),
    lifecycle.validateExport(userId, otherId, []),
    // @ts-expect-error A session id cannot name the validating owner.
    lifecycle.validateExport(otherId, userId, [])
  ]
}

describe('branded identity arguments', () => {
  it('refuses a conversation or session id in the owner position', () => {
    expect(lifecycleOwnerPosition).toBeTypeOf('function')
  })
})
