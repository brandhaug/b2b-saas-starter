import { defineRule } from 'vite-plus/lint/plugins'
import { importedPath, unwrapExpression } from '../internal/ast.ts'

/**
 * Catches `Effect.runPromise(...)` and `Effect.runPromiseExit(...)` inside test
 * files: a hand-started runtime that swaps the test's context for a bare one.
 * `it.effect` from `@effect/vitest` runs the same effect inside TestContext —
 * the Scope comes from the runner, typed errors fail the test through the
 * fiber, and interruption guarantees hold. A runPromise call quietly discards
 * all three, and its real clock hides the TestClock hazards (an `Effect.sleep`
 * never advancing; a `DateTime.now` reading wall time while the rest of the
 * suite reads epoch 0, standing expiry fixtures on their head).
 *
 * Deliberately only the promise runners: `runFork`/`runSync` have test uses a
 * blanket ban would misjudge. Path gating lives in the root `lint.config.ts`
 * test override. Production execution is restricted separately to named host
 * boundaries in lint.config.ts. Genuine interop sites inside tests
 * (a runner port a non-Effect framework calls) keep an `oxlint-disable` with
 * the reason.
 *
 * The rule only fires when `Effect` is imported from `effect`, so another
 * object that happens to be named `Effect` stays quiet.
 */

const RUNNERS = new Set(['runPromise', 'runPromiseExit'])

export default defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow Effect.runPromise and Effect.runPromiseExit in test files; run the effect under it.effect or it.live from @effect/vitest instead.'
    }
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = unwrapExpression(node.callee)
        const path = importedPath(context.sourceCode, callee)
        if (callee === undefined || !path?.startsWith('effect/Effect/')) {
          return
        }
        const runner = path.slice('effect/Effect/'.length)
        if (!RUNNERS.has(runner)) {
          return
        }
        context.report({
          node: callee,
          message: `Effect.${runner} starts a bare runtime inside a test: no TestContext Scope, no fiber-reported failures, and time reads leave the TestClock. Run the effect under it.effect (or it.live when the test needs real time) from '@effect/vitest'. A deliberate promise-interop boundary keeps this call with an oxlint-disable naming the port it bridges.`
        })
      }
    }
  }
})
