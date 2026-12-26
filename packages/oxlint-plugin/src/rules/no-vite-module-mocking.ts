import { defineRule } from 'vite-plus/lint/plugins'
import { importedPath, unwrapExpression } from '../internal/ast.ts'

// anti-slop/no-module-mocking recognizes Vitest and Jest, but misses Vite+'s re-export.
const mocks = new Set(['vite-plus/test/vi/mock', 'vite-plus/test/vi/doMock'])
export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Require a real interface in place of Vite+ module mocks.' }
  },
  create(context) {
    return {
      CallExpression(node) {
        const path = importedPath(context.sourceCode, unwrapExpression(node.callee))
        if (path !== undefined && mocks.has(path)) {
          context.report({
            node,
            message:
              'Replace module mocking with a real interface, a service layer or a faithful test implementation.'
          })
        }
      }
    }
  }
})
