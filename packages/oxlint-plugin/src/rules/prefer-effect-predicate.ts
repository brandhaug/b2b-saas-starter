import { defineRule, type ESTree } from 'vite-plus/lint/plugins'
import { getPropertyName, isIdentifier, unwrapExpression } from '../internal/ast.ts'

/**
 * Catches hand-written nullish predicates: `(value) => value !== null`, the same
 * shape in a function declaration or a filter callback.
 * Only files that import `effect` are checked, so plain modules keep their local
 * comparisons.
 *
 * Ported from oxlint-plugin-executor/rules/prefer-effect-predicate.js (MIT).
 */

export default defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Prefer effect Predicate helpers over hand-written null checks.'
    }
  },
  create(context) {
    let hasEffectImport = false

    return {
      ImportDeclaration(node) {
        if (node.source.value === 'effect') {
          hasEffectImport = true
        }
      },
      VariableDeclarator(node) {
        if (!hasEffectImport) {
          return
        }

        const init = unwrapExpression(node.init)
        if (init?.type !== 'ArrowFunctionExpression') {
          return
        }
        const direction = nullishPredicateDirection(init)
        if (direction === undefined) {
          return
        }

        context.report({
          node: init,
          message: `Avoid hand-written nullish predicates. Use Predicate.${direction} from effect.`
        })
      },
      FunctionDeclaration(node) {
        if (!hasEffectImport) {
          return
        }
        const direction = nullishPredicateDirection(node)
        if (direction === undefined) {
          return
        }

        context.report({
          node,
          message: `Avoid hand-written nullish predicates. Use Predicate.${direction} from effect.`
        })
      },
      CallExpression(node) {
        if (!hasEffectImport || !isFilterCall(node)) {
          return
        }

        const [firstArgument] = node.arguments
        const predicate = unwrapExpression(firstArgument)
        if (predicate === undefined) {
          return
        }
        if (
          predicate.type !== 'ArrowFunctionExpression' &&
          predicate.type !== 'FunctionExpression'
        ) {
          return
        }
        const direction = nullishPredicateDirection(predicate)
        if (direction === undefined) {
          return
        }

        context.report({
          node: predicate,
          message: `Avoid hand-written nullish predicates. Use Predicate.${direction} from effect.`
        })
      }
    }
  }
})

function nullishComparisonDirection(
  node: ESTree.Node | undefined,
  parameterName: string
): string | undefined {
  const expression = unwrapExpression(node)
  if (expression?.type !== 'BinaryExpression') {
    return undefined
  }
  const { operator } = expression
  if (!['==', '===', '!=', '!=='].includes(operator)) {
    return undefined
  }
  const left = unwrapExpression(expression.left)
  const right = unwrapExpression(expression.right)
  let value
  if (isIdentifier(left, parameterName)) {
    value = right
  } else if (isIdentifier(right, parameterName)) {
    value = left
  } else {
    return undefined
  }
  let operand
  if (isIdentifier(value, 'undefined')) {
    operand = 'Undefined'
  } else if (value?.type === 'Literal' && value.value === null) {
    operand = 'Null'
  } else {
    return undefined
  }
  if (operator.length === 2) {
    operand = 'Nullish'
  }
  if (operator.startsWith('!')) {
    return `isNot${operand}`
  }
  return `is${operand}`
}

function singleParameterName(
  params: ReadonlyArray<ESTree.ParamPattern>
): string | undefined {
  if (params.length !== 1) {
    return undefined
  }
  const [parameter] = params
  if (parameter?.type !== 'Identifier') {
    return undefined
  }
  return parameter.name
}

/**
 * The expression a predicate resolves to. Unlike the upstream rule this also
 * reads a single `return` out of a block body, because this repo's `func-style`
 * setting means most predicates are function declarations.
 */
function predicateResult(
  body: ESTree.Node | null | undefined
): ESTree.Node | undefined {
  const expression = unwrapExpression(body)
  if (expression === undefined) {
    return undefined
  }
  if (expression.type !== 'BlockStatement') {
    return expression
  }
  if (expression.body.length !== 1) {
    return undefined
  }

  const [statement] = expression.body
  if (statement?.type !== 'ReturnStatement') {
    return undefined
  }
  if (statement.argument === null) {
    return undefined
  }
  return statement.argument
}

function nullishPredicateDirection(
  node: ESTree.ArrowFunctionExpression | ESTree.Function
): string | undefined {
  const parameterName = singleParameterName(node.params)
  if (parameterName === undefined) {
    return undefined
  }
  return nullishComparisonDirection(predicateResult(node.body), parameterName)
}

function isFilterCall(node: ESTree.CallExpression): boolean {
  const callee = unwrapExpression(node.callee)
  if (callee?.type !== 'MemberExpression') {
    return false
  }
  return getPropertyName(callee.property) === 'filter'
}
