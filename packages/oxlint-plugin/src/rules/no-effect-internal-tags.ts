import { defineRule, type ESTree } from 'vite-plus/lint/plugins'
import {
  getPropertyName,
  memberName,
  getStringValue,
  unwrapExpression
} from '../internal/ast.ts'

/**
 * Catches `value._tag === 'Some'` and its siblings: a comparison against the
 * discriminant Effect owns on Option, Result, Exit and Cause. Those tags
 * are internal, the public guards are not, and a renamed tag would break the
 * comparison silently while `Option.isSome` keeps compiling.
 *
 * `Some`, `None`, `Success` and `Failure` fire in any file that imports from
 * `effect` or `effect/*`: values from `Schema.decodeUnknownOption`,
 * `Schema.decodeUnknownResult` or `Effect.exit` carry them without the file
 * importing Option, Result or Exit, and no starter union uses those four tags.
 * Every other tag fires only when its owning module is imported, so the
 * starter's own tagged unions keep their `_tag` checks. Both `import { Option }
 * from 'effect'` and `import * as Option from 'effect/Option'` count.
 *
 * Ported from oxlint-plugin-executor/rules/no-effect-internal-tags.js (MIT).
 */

const guards = new Map([
  ['Some', 'Option.isSome'],
  ['None', 'Option.isNone'],
  ['Success', 'Exit.isSuccess or Result.isSuccess'],
  ['Failure', 'Exit.isFailure or Result.isFailure']
])
const causeGuards = new Map([
  ['Fail', 'Cause.isFailReason'],
  ['Die', 'Cause.isDieReason'],
  ['Interrupt', 'Cause.isInterruptReason']
])

const EQUALITY_OPERATORS = new Set(['===', '!==', '==', '!='])

export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Disallow direct _tag checks on Effect-owned data types.' }
  },
  create(context) {
    let importsCause = false
    let importsEffect = false

    return {
      ImportDeclaration(node) {
        if (isEffectSource(node.source.value)) {
          importsEffect = true
        }
        importsCause ||=
          node.source.value === 'effect/Cause' ||
          (node.source.value === 'effect' &&
            node.specifiers.some(
              (s) =>
                s.type === 'ImportSpecifier' && getPropertyName(s.imported) === 'Cause'
            ))
      },
      BinaryExpression(node) {
        if (!importsEffect || !EQUALITY_OPERATORS.has(node.operator)) {
          return
        }

        reportTagComparison(node.left, node.right)
        reportTagComparison(node.right, node.left)
      }
    }

    function reportTagComparison(
      accessCandidate: ESTree.Node,
      tagCandidate: ESTree.Node
    ) {
      const access = getTagAccess(accessCandidate)
      if (access === undefined) {
        return
      }

      const tag = getStringValue(tagCandidate)
      if (tag === undefined) {
        return
      }

      let owner = guards.get(tag)
      if (importsCause) {
        owner ??= causeGuards.get(tag)
      }
      if (owner === undefined) {
        return
      }

      context.report({
        node: access,
        message: `Comparing _tag to "${tag}" reads an Effect internal. Use ${owner} instead.`
      })
    }
  }
})

function getTagAccess(node: ESTree.Node): ESTree.MemberExpression | undefined {
  const expression = unwrapExpression(node)
  if (expression?.type !== 'MemberExpression') {
    return undefined
  }

  if (memberName(expression) !== '_tag') {
    return undefined
  }
  return expression
}

function isEffectSource(source: string): boolean {
  return source === 'effect' || source.startsWith('effect/')
}
