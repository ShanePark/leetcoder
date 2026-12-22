import { isPrimitive, sameType, type JavaType } from '../java-types'
import type { JavaRange, JavaRefusal, JavaSyntaxNode } from './types'
import { children, descendants, expressionChildren, isClassLiteral, lineStart } from './syntax'
import { JAVA_PRECEDENCE, groupJavaOperands, javaOperandGroupAt, javaOperandRun, type JavaOperandGroup, type JavaOperandRun } from './operators'
import { collectJavaExpressions, isJavaExpression, isTypeName, javaExpressionOf, type JavaCode } from './scope'

/** Nodes that hold a list of statements. */
export const STATEMENT_LISTS = new Set(['Block', 'ConstructorBody', 'SwitchBlock'])
export const LOOPS = new Set(['WhileStatement', 'DoStatement', 'ForStatement', 'EnhancedForStatement'])
export const COMMENTS = new Set(['LineComment', 'BlockComment'])
/** What the code of a type stands in when no method holds it. */
export const TYPE_MEMBERS = new Set([
  'FieldDeclaration', 'ConstantDeclaration', 'EnumConstant', 'Annotation', 'ClassBody', 'InterfaceBody', 'EnumBody',
])

/** The code to replace, and the expression it holds without parentheses around it. */
export interface JavaTarget extends JavaRange {
  expression: JavaOperandGroup
  /** The smallest node around the code. */
  node: JavaSyntaxNode
}

export function covers(outer: JavaRange, inner: JavaRange): boolean {
  return outer.from <= inner.from && inner.to <= outer.to
}

export function sameRange(left: JavaRange, right: JavaRange): boolean {
  return left.from === right.from && left.to === right.to
}

export function startsLine(source: string, position: number): boolean {
  return source.slice(lineStart(source, position), position).trim() === ''
}

export function nodeAround(root: JavaSyntaxNode, range: JavaRange): JavaSyntaxNode {
  let node: JavaSyntaxNode = root.resolveInner(range.from, 1)
  while (node.parent && !covers(node, range)) node = node.parent
  return node
}

/** Parentheses that belong to a statement, as in `if (…)`. */
export function isHeader(node: JavaSyntaxNode): boolean {
  return node.name === 'ParenthesizedExpression'
    && /^(?:If|While|Do|Switch|Synchronized)Statement$/.test(node.parent?.name ?? '')
}

function hasComment(node: JavaSyntaxNode): boolean {
  return descendants(node).some((part) => COMMENTS.has(part.name))
}

/** Leave the parentheses around an expression out, and replace them with the code when nothing else needs them. */
export function javaTargetOf(code: JavaCode, expression: JavaOperandGroup): JavaTarget {
  let inner = expression
  let range: JavaRange = expression
  while (!('operator' in inner) && inner.operand.name === 'ParenthesizedExpression' && !hasComment(inner.operand)) {
    const child = expressionChildren(inner.operand)[0]
    const group = child && javaExpressionOf(code.source, child)
    if (!group) break
    if (isHeader(inner.operand)) range = group
    inner = group
  }
  let node = nodeAround(code.root, range)
  while (true) {
    const around = sameRange(node, range) ? node.parent : node
    if (around?.name !== 'ParenthesizedExpression' || isHeader(around) || hasComment(around)
      || !children(around).some((part) => sameRange(part, range))) break
    range = around
    node = around
  }
  return { from: range.from, to: range.to, expression: inner, node }
}

/** `text` in the place of a target, kept apart from a word that touches it, as in `return(a)`. */
export function spacedText(source: string, { from, to }: JavaRange, text: string): { insert: string; offset: number } {
  const before = /[\w$]/.test(source[from - 1] ?? '') ? ' ' : ''
  const after = /[\w$]/.test(source[to] ?? '') ? ' ' : ''
  return { insert: before + text + after, offset: before.length }
}

/**
 * `b + c` inside `a + b + c`: Java adds `a` first, but the result is the same
 * when the operator is associative for these operands.
 */
function partOfRun({ types }: JavaCode, run: JavaOperandRun, from: number, to: number): JavaOperandGroup | null {
  const first = run.operands.findIndex((operand) => operand.from === from)
  const last = run.operands.findIndex((operand) => operand.to === to)
  if (first < 1 || last <= first) return null
  const group = groupJavaOperands({ operands: run.operands.slice(first, last + 1), operators: run.operators.slice(first, last) })
  const before = run.operators[first - 1]
  const after = run.operators[last]
  if (!('operator' in group) || before.text !== group.operator.text || !/^(?:[+*&|^]|&&|\|\|)$/.test(before.text)
    || (after && after.precedence > before.precedence)) return null
  if (before.precedence <= JAVA_PRECEDENCE.and) return group
  const operandTypes = run.operands.slice(0, last + 1).map((operand) => types.typeOf(operand))
  const isString = (type: JavaType | null): boolean => type?.kind === 'class' && type.name === 'java.lang.String'
  if (before.text === '+' && operandTypes.slice(first, first + 2).some(isString)) return group
  const [type] = operandTypes
  return isPrimitive(type) && type.name !== 'float' && type.name !== 'double'
    && operandTypes.every((other) => other && sameType(other, type)) ? group : null
}

/** The expression that a selection stands for, null when it holds something else. Whitespace and a semicolon around it do not matter. */
export function selectedJavaExpression(
  code: JavaCode,
  selectionFrom: number,
  selectionTo: number,
): JavaOperandGroup | JavaRefusal | null {
  const { source, root } = code
  let from = Math.max(0, selectionFrom)
  let to = Math.min(source.length, selectionTo)
  while (from < to && /\s/.test(source[from])) from += 1
  while (from < to && /[\s;]/.test(source[to - 1])) to -= 1
  if (from >= to) return null
  const start = root.resolveInner(from, 1)
  let found: JavaSyntaxNode | null = null
  for (let node: JavaSyntaxNode | null = start; node && node.from === from && node.to <= to; node = node.parent) {
    if (node.to === to && isJavaExpression(node)) found = node
  }
  const expression = found && javaExpressionOf(source, found)
  if (expression) return expression
  const run = [start, nodeAround(root, { from, to })].map((node) => javaOperandRun(source, node)).find((candidate) => (
    candidate?.operands.some((operand) => operand.from === from) && candidate.operands.some((operand) => operand.to === to)
  ))
  if (!run) return null
  return javaOperandGroupAt(run, from, to) ?? partOfRun(code, run, from, to)
    ?? { reason: 'Java does not evaluate the selected operands on their own.' }
}

/** Why an expression has to stay where it is; `''` when it has no value at all. Null when it can move. */
export function whyExpressionStays(code: JavaCode, { expression }: JavaTarget): string | null {
  if ('operator' in expression) return null
  const { operand } = expression
  const { parent } = operand
  if (parent?.name === 'UpdateExpression' || (parent?.name === 'AssignmentExpression' && parent.firstChild?.from === operand.from)) {
    return 'The selected expression is written to, so it has to stay.'
  }
  if (isClassLiteral(operand)) return null
  if (operand.name === 'null') return "The type of 'null' is not known here."
  if (isTypeName(code, operand)) return ''
  if (parent?.name === 'ExpressionStatement' && (operand.name === 'Identifier' || operand.name === 'this')) return ''
  if (operand.name === 'BooleanLiteral' && parent && (parent.name === 'ForSpec' || (isHeader(parent) && LOOPS.has(parent.parent!.name)))) {
    return 'Java has to see that the condition of the loop is constant.'
  }
  const isFunction = operand.name === 'LambdaExpression' || operand.name === 'MethodReference'
  return isFunction && !code.types.typeOf(operand) ? 'The type of the selected function is not known.' : null
}

export function isNameOnly(expression: JavaOperandGroup): boolean {
  return 'operand' in expression && (expression.operand.name === 'Identifier' || expression.operand.name === 'this')
}

/**
 * The expressions at a cursor, smallest first, without those that differ only
 * in parentheses. Behind a statement it is the one that ends there.
 */
export function javaExpressionsNear({ source, root }: JavaCode, position: number): JavaOperandGroup[] {
  const before = /(?:[ \t]*;)?[ \t]*$/.exec(source.slice(lineStart(source, position), position))![0]
  const end = position - before.length
  const isAtLineEnd = before.includes(';') || (before !== '' && /^[ \t]*(?:\n|$)/.test(source.slice(position)))
  let area = root.resolveInner(isAtLineEnd ? end : position, isAtLineEnd ? -1 : 0)
  while (area.parent && !STATEMENT_LISTS.has(area.parent.name) && !TYPE_MEMBERS.has(area.parent.name)) area = area.parent
  const all = [...new Map(collectJavaExpressions(source, area)
    .filter((expression) => 'operator' in expression || expression.operand.name !== 'ParenthesizedExpression')
    .map((expression) => [`${expression.from}:${expression.to}`, expression])).values()]
  return isAtLineEnd
    ? all.filter((expression) => expression.to === end).sort((left, right) => left.from - right.from).slice(0, 1)
    : all.filter((expression) => expression.from <= position && position <= expression.to)
      .sort((left, right) => (left.to - left.from) - (right.to - right.from))
}

/** The type that a new declaration takes for a value. An `int` constant may initialize a `byte`, but an `int` variable may not. */
export function typeOfTarget({ source, types }: JavaCode, { node, expression, ...use }: JavaTarget): JavaType | null {
  const type = types.typeOf(expression)
  const parent = sameRange(node, use) ? node.parent : node
  if (!isPrimitive(type, 'int')
    || !/^(?:VariableDeclarator|AssignmentExpression|ReturnStatement|ArrayInitializer)$/.test(parent?.name ?? '')) return type
  // `b += 300` adds an `int` and narrows the sum.
  const operator = parent!.getChild('AssignOp')
  if (operator && source.slice(operator.from, operator.to) !== '=') return type
  const expected = types.expectedTypeOf(use)
  return isPrimitive(expected, 'byte', 'short', 'char') ? expected : type
}
