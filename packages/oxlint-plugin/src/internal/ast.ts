import { type ESTree, type SourceCode } from 'vite-plus/lint/plugins'

/**
 * The AST plumbing the starter rules share, and nothing else.
 *
 * Rules load inside oxlint's plugin runtime, so `vite-plus` stays the only
 * dependency: no `effect/Option` here. "Not found" is `undefined`, which is what
 * the oxc ESTree nodes already use for absent children.
 */

type ExpressionWrapper =
  | ESTree.ChainExpression
  | ESTree.ParenthesizedExpression
  | ESTree.TSNonNullExpression
  | ESTree.TSAsExpression
  | ESTree.TSSatisfiesExpression
  | ESTree.TSTypeAssertion

/**
 * Strips the wrappers that add no runtime meaning, so a rule can match on the
 * expression a reader sees: `(x)`, `x!`, `x as T`, `<T>x`, `x?.y`.
 */
export function unwrapExpression(
  node: ESTree.Node | null | undefined
): ESTree.Node | undefined {
  let current = node
  while (current !== null && current !== undefined && isExpressionWrapper(current)) {
    current = current.expression
  }
  if (current === null) {
    return undefined
  }
  return current
}

/**
 * Name of a property key or member access: `x.name`, `x.#name`, `x['name']`.
 */
export function getPropertyName(
  node: ESTree.Node | null | undefined
): string | undefined {
  if (node === null || node === undefined) {
    return undefined
  }
  if (node.type === 'Identifier' || node.type === 'PrivateIdentifier') {
    return node.name
  }
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- oxc gives every literal `type: 'Literal'`, so `typeof value` is the only narrowing to a string literal that does not need an assertion
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  return undefined
}

/** Value of a string literal, after unwrapping. */
export function getStringValue(
  node: ESTree.Node | null | undefined
): string | undefined {
  const expression = unwrapExpression(node)
  if (expression === undefined) {
    return undefined
  }
  if (expression.type !== 'Literal') {
    return undefined
  }
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- see getPropertyName above
  if (typeof expression.value !== 'string') {
    return undefined
  }
  return expression.value
}

/** True when `node` is an identifier, optionally one with the given name. */
export function isIdentifier(
  node: ESTree.Node | null | undefined,
  name?: string
): node is Extract<ESTree.Node, { readonly type: 'Identifier' }> {
  if (node === null || node === undefined) {
    return false
  }
  if (node.type !== 'Identifier') {
    return false
  }
  if (name === undefined) {
    return true
  }
  return node.name === name
}

/**
 * The parent link, or `undefined` at the root.
 *
 * Vite+'s plugin types declare `node.parent` as always present, but oxlint passes `null`
 * for the `Program` node, so a rule that walks upward and reads `.type` off it
 * throws at runtime. The type is wrong, which also means `no-unnecessary-condition`
 * calls the guard redundant and will happily delete it again. Annotating the value
 * here is what keeps that from happening, so walk upward through this helper rather
 * than reading `.parent` directly.
 */
export function parentOf(node: ESTree.Node): ESTree.Node | undefined {
  const parent: ESTree.Node | null | undefined = node.parent
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- the declared type says non-nullable and is wrong; oxlint passes null at the Program root, so removing this guard makes every upward walk throw
  if (parent === null || parent === undefined) {
    return undefined
  }
  return parent
}

/**
 * True for the inner calls of a curried chain — `Schema.X<T>()('T', fields)`
 * — which the outer call already reports for.
 */
export function isCalleeOfEnclosingCall(node: ESTree.CallExpression): boolean {
  const parent = parentOf(node)
  if (parent?.type !== 'CallExpression') {
    return false
  }
  return unwrapExpression(parent.callee) === node
}

/**
 * The `Schema.X` member access `node` is, after unwrapping — `undefined` when
 * it is anything else. The property name is left to `getPropertyName`, so a
 * caller can tell "not a `Schema` member" from "a `Schema` member whose name
 * is not a literal".
 */
export function schemaMemberAccess(
  node: ESTree.Node | null | undefined
): ESTree.MemberExpression | undefined {
  const expression = unwrapExpression(node)
  if (expression?.type !== 'MemberExpression') {
    return undefined
  }
  if (!isIdentifier(unwrapExpression(expression.object), 'Schema')) {
    return undefined
  }
  return expression
}

function isExpressionWrapper(node: ESTree.Node): node is ExpressionWrapper {
  return (
    node.type === 'ChainExpression' ||
    node.type === 'ParenthesizedExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSTypeAssertion'
  )
}

/**
 * Static name of an object property's key: `{ name }`, `{ 'name' }` and
 * `{ ['name'] }`. Dynamic computed keys and spreads give `undefined`.
 */
export function staticPropertyKey(node: ESTree.Node): string | undefined {
  if (node.type !== 'Property') {
    return undefined
  }
  if (node.computed) {
    return getStringValue(node.key)
  }
  return getPropertyName(node.key)
}

/** True for a non-computed `object.property` access, after unwrapping. */
export function isMemberOf(
  node: ESTree.Node | null | undefined,
  object: string,
  property: string
): node is ESTree.MemberExpression {
  const expression = unwrapExpression(node)
  return (
    expression?.type === 'MemberExpression' &&
    !expression.computed &&
    isIdentifier(unwrapExpression(expression.object), object) &&
    getPropertyName(expression.property) === property
  )
}

/**
 * The one expression a function evaluates: an expression body, or a block of
 * a single expression or `return` statement. `undefined` for anything longer.
 */
export function soleBodyExpression(
  fn: ESTree.Node | null | undefined
): ESTree.Node | undefined {
  const expression = unwrapExpression(fn)
  if (
    expression?.type !== 'ArrowFunctionExpression' &&
    expression?.type !== 'FunctionExpression'
  ) {
    return undefined
  }
  const { body } = expression
  if (body === null) {
    return undefined
  }
  if (body.type !== 'BlockStatement') {
    return unwrapExpression(body)
  }
  const [statement, ...rest] = body.body
  if (rest.length > 0) {
    return undefined
  }
  if (statement?.type === 'ReturnStatement') {
    return unwrapExpression(statement.argument)
  }
  if (statement?.type === 'ExpressionStatement') {
    return unwrapExpression(statement.expression)
  }
  return undefined
}

export function definitionOf(sourceCode: SourceCode, identifier: ESTree.Node) {
  const reference = sourceCode
    .getScope(identifier)
    .references.find((candidate) => candidate.identifier === identifier)
  return reference?.resolved?.defs[0]
}

export function memberName(node: ESTree.MemberExpression): string | undefined {
  if (node.computed) {
    return getStringValue(node.property)
  }
  return getPropertyName(node.property)
}

export function importPath(node: ESTree.Node): string | undefined {
  const declaration = parentOf(node)
  if (declaration?.type !== 'ImportDeclaration' || declaration.importKind === 'type') {
    return undefined
  }
  const source = declaration.source.value
  if (node.type === 'ImportNamespaceSpecifier') {
    return source
  }
  if (node.type === 'ImportSpecifier' && node.importKind !== 'type') {
    return `${source}/${getPropertyName(node.imported)}`
  }
  return undefined
}

export function importedPath(
  sourceCode: SourceCode,
  node: ESTree.Node | undefined
): string | undefined {
  if (node?.type === 'MemberExpression') {
    const base = importedPath(sourceCode, unwrapExpression(node.object))
    const name = memberName(node)
    if (base !== undefined && name !== undefined) {
      return `${base}/${name}`
    }
  }
  if (node?.type !== 'Identifier') {
    return undefined
  }
  const definition = definitionOf(sourceCode, node)
  if (definition?.type === 'ImportBinding') {
    return importPath(definition.node)
  }
  return undefined
}
