import type { JavaRange, JavaSyntaxNode } from './types'

export const TYPE_NODES = new Set([
  'AnnotatedType', 'ArrayType', 'GenericType', 'PrimitiveType', 'ScopedTypeName', 'TypeName', 'void', 'var',
])

export const EXPRESSION_NODES = new Set([
  'ArrayAccess', 'ArrayCreationExpression', 'ArrayInitializer', 'AssignmentExpression', 'BinaryExpression',
  'BooleanLiteral', 'CastExpression', 'CharacterLiteral', 'ClassLiteral', 'FieldAccess', 'FloatingPointLiteral',
  'Identifier', 'InstanceofExpression', 'LambdaExpression', 'MethodInvocation', 'MethodReference', 'null',
  'ObjectCreationExpression', 'ParenthesizedExpression', 'StringLiteral', 'TextBlock', 'TernaryExpression',
  'UnaryExpression', 'UpdateExpression', 'IntegerLiteral', 'this',
])

export const STATEMENT_NODES = new Set([
  'AssertStatement', 'Block', 'BreakStatement', 'ContinueStatement', 'DoStatement', 'EmptyStatement',
  'EnhancedForStatement', 'ExpressionStatement', 'ForStatement', 'IfStatement', 'LabeledStatement', 'LocalVariableDeclaration',
  'ReturnStatement', 'SwitchStatement', 'SynchronizedStatement', 'ThrowStatement', 'TryStatement', 'TryWithResourcesStatement',
  'WhileStatement', 'YieldStatement',
])

export function children(node: JavaSyntaxNode): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child)
  return result
}

export function descendants(node: JavaSyntaxNode, predicate?: (candidate: JavaSyntaxNode) => boolean): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = []
  const visit = (current: JavaSyntaxNode): void => {
    if (!predicate || predicate(current)) result.push(current)
    for (let child = current.firstChild; child; child = child.nextSibling) visit(child)
  }
  visit(node)
  return result
}

export function firstChildNamed(node: JavaSyntaxNode, names: ReadonlySet<string>): JavaSyntaxNode | null {
  return children(node).find((child) => names.has(child.name)) ?? null
}

export function nearestAncestor(node: JavaSyntaxNode | null, names: ReadonlySet<string>): JavaSyntaxNode | null {
  let current = node
  while (current) {
    if (names.has(current.name)) return current
    current = current.parent
  }
  return null
}

/** The grammar reads `String.class` as a broken `outer.new Inner()`. */
export function isClassLiteral(node: JavaSyntaxNode): boolean {
  return node.name === 'ClassLiteral'
    || (node.name === 'ObjectCreationExpression' && !node.getChild('new') && node.lastChild?.firstChild?.name === 'class')
}

/** Which part of the header of a `for` loop a node in it belongs to: 0 the initializer, 1 the condition, 2 the update. */
export function forHeaderPart({ from, parent }: JavaSyntaxNode): number {
  // `int i = 0;` brings its own semicolon.
  return children(parent!).filter((part) => part.to <= from && (part.name === ';' || part.name === 'LocalVariableDeclaration')).length
}

/** Whether an error of the parser is more than a class literal or a statement without its semicolon, which leave the code around them intact. */
export function isSyntaxError(node: JavaSyntaxNode): boolean {
  return node.type.isError
    && !(node.parent && isClassLiteral(node.parent))
    && !(node.from === node.to && !node.nextSibling && STATEMENT_NODES.has(node.parent?.name ?? ''))
}

/** Where the code of a statement or member ends. While something is missing, its node also covers the space behind it. */
export function statementEnd(source: string, statement: JavaRange): number {
  return statement.from + source.slice(statement.from, statement.to).trimEnd().length
}

export function lineBreakOf(source: string): string {
  return source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
}

export function lineStart(source: string, position: number): number {
  let result = Math.max(0, Math.min(position, source.length))
  while (result > 0 && source[result - 1] !== '\n' && source[result - 1] !== '\r') result -= 1
  return result
}

export function leadingIndent(source: string, position: number): string {
  const prefix = source.slice(lineStart(source, position), position)
  return /^[ \t]*/.exec(prefix)?.[0] ?? ''
}

/** The comment that follows a statement on its line, with the blanks before it. */
export function trailingComment(source: string, end: number): string {
  return /^[ \t]*(?:\/\/[^\n]*|\/\*[^\n]*?\*\/(?=[ \t]*(?:\n|$)))/.exec(source.slice(end))?.[0] ?? ''
}

export function expressionChildren(node: JavaSyntaxNode): JavaSyntaxNode[] {
  return children(node).filter((child) => !['(', ')', '[', ']', '{', '}', ',', ';', '.'].includes(child.name))
}

export function methodInvocationName(source: string, node: JavaSyntaxNode): string | null {
  const methodName = node.getChild('MethodName')
  if (methodName) return source.slice(methodName.from, methodName.to)
  const match = /(?:^|\.)\s*([$A-Za-z_][$\w]*)\s*\(/.exec(source.slice(node.from, node.to))
  return match?.[1] ?? null
}

export function methodInvocationReceiverText(source: string, node: JavaSyntaxNode): string {
  const methodName = node.getChild('MethodName')
  if (!methodName) return ''
  return source.slice(node.from, methodName.from).trim().replace(/\.$/, '').trim()
}
