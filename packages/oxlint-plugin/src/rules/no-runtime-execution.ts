import { defineRule, type ESTree } from 'vite-plus/lint/plugins'
import {
  importedPath,
  importPath,
  memberName,
  unwrapExpression
} from '../internal/ast.ts'

// Promise runners are covered by effect/noRunPromise. This rule covers the
// remaining execution APIs, including references that can escape as callbacks.
const runners = new Set([
  'runSync',
  'runSyncExit',
  'runSyncWith',
  'runSyncExitWith',
  'runFork',
  'runForkWith',
  'runCallback',
  'runCallbackWith'
])

export default defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Keep Effect execution and ManagedRuntime construction at application boundaries.'
    }
  },
  create(context) {
    return {
      ImportSpecifier(node) {
        const path = importPath(node)
        if (path !== undefined && isExecution(path)) {
          report(node)
        }
      },
      MemberExpression(node) {
        const object = unwrapExpression(node.object)
        if (object === undefined) {
          return
        }
        const path = importedPath(context.sourceCode, node)
        if (path !== undefined && isExecution(path)) {
          report(node)
          return
        }
        const method = memberName(node)
        if (method !== undefined && runners.has(method) && isRuntimeReceiver(object)) {
          report(node)
        }
      }
    }
    function report(node: ESTree.Node) {
      context.report({
        node,
        message:
          'Return an Effect and compose it in the caller context. Execute it only in a named application/framework adapter exempted in lint.config.ts; ManagedRuntime resources need an application lifetime owner.'
      })
    }
  }
})

// Match the same explicit receiver naming convention as effect/noRunPromise.
// This is syntax, not proof of a ManagedRuntime type.
function isRuntimeReceiver(node: ESTree.Node): boolean {
  let name: string | undefined
  if (node.type === 'Identifier') {
    name = node.name
  } else if (node.type === 'MemberExpression') {
    name = memberName(node)
  }
  return name !== undefined && (name === 'runtime' || name.endsWith('Runtime'))
}

function isExecution(path: string): boolean {
  if (path === 'effect/ManagedRuntime/make') {
    return true
  }
  return (
    path.startsWith('effect/Effect/') &&
    runners.has(path.slice('effect/Effect/'.length))
  )
}
