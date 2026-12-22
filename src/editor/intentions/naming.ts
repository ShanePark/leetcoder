import { javaExpressionName } from '../../java-refactor/names'
import type { JavaType } from '../../java-types'
import { descendants, JAVA_KEYWORDS, textOf } from './analysis'
import type { JavaIntentionContext, JavaSyntaxNode } from './types'

/** These say what a value is, not what it stands for. */
const UNNAMED = new Set([
  'ArrayAccess', 'BinaryExpression', 'BooleanLiteral', 'CharacterLiteral', 'FloatingPointLiteral', 'IntegerLiteral', 'StringLiteral',
  'TernaryExpression', 'TextBlock', 'UnaryExpression', 'null',
])

/** Name a variable after the expression that gives its value, or after its type where the expression says little. */
export function expressionName({ source, root, model }: JavaIntentionContext, node: JavaSyntaxNode, type: JavaType | null): string {
  if (UNNAMED.has(node.name)) return 'value'
  const name = javaExpressionName({ source, root, types: model }, { from: node.from, to: node.to, operand: node }, type)
  // `MAX_VALUE` names a constant, which a variable is not.
  return /^[A-Z][A-Z\d_]*$/.test(name) ? name.toLowerCase().replace(/_+(.)?/g, (_, letter: string = '') => letter.toUpperCase()) : name
}

/** Names in these places are not looked up as variables. */
const OTHER_NAMES = new Set(['MethodName', 'MethodReference', 'Label', 'LabeledStatement', 'BreakStatement', 'ContinueStatement',
  'SwitchLabel', 'ScopedIdentifier', 'ElementValuePair', 'MarkerAnnotation', 'Annotation', 'ImportDeclaration', 'PackageDeclaration'])

/** Whether a node names a variable that nothing declares, as far as the known classes tell. */
export function isUnresolvedName({ source, model }: JavaIntentionContext, node: JavaSyntaxNode): boolean {
  const { parent } = node
  if (node.name !== 'Identifier' || !parent || OTHER_NAMES.has(parent.name)) return false
  const isMember = parent.name === 'FieldAccess' && parent.firstChild!.from !== node.from
  return !isMember && model.variableOf(node) === null && model.typeNameOf(node) === null
    && !model.mayInheritUnknown(node.from, textOf(source, node))
}

/** The places in a node where a name is used that nothing declares. */
export function unresolvedUses(context: JavaIntentionContext, node: JavaSyntaxNode, name: string): JavaSyntaxNode[] {
  return descendants(node, (child) => child.name === 'Identifier' && textOf(context.source, child) === name && isUnresolvedName(context, child))
}

/** A name that is free, with a number behind it when `base` is taken. */
export function freeName(base: string, isTaken: (name: string) => boolean): string {
  const name = /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(base) && !JAVA_KEYWORDS.has(base) ? base : 'value'
  if (!isTaken(name)) return name
  let suffix = 2
  while (isTaken(`${name}${suffix}`)) suffix += 1
  return `${name}${suffix}`
}
