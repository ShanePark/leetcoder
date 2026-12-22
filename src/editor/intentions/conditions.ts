import { sameType, unboxed } from '../../java-types'
import { createJavaEvaluation, type JavaEffects } from '../../java-refactor/evaluation'
import { JAVA_PRECEDENCE, javaExpressionPrecedence } from '../../java-refactor/operators'
import { readJavaCode } from '../../java-refactor/scope'
import { valueType } from './expected'
import {
  containsNode,
  enclosingExpression,
  hasComment,
  insideParentheses,
  isCleanlyParsed,
  parts,
  replacement,
} from './statements'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

/** How tightly the outermost operator of an expression binds. */
const BINDING = { loose: 0, or: 1, and: 2, comparison: 3, unary: 4 } as const
type Binding = (typeof BINDING)[keyof typeof BINDING]

/** Expression text, and what it needs around it to be used as an operand. */
interface Condition {
  text: string
  binding: Binding
}

const OPPOSITE: Readonly<Record<string, string>> = {
  '==': '!=', '!=': '==', '<': '>=', '>=': '<', '>': '<=', '<=': '>',
}
const MIRRORED: Readonly<Record<string, string>> = {
  '==': '==', '!=': '!=', '<': '>', '>': '<', '<=': '>=', '>=': '<=',
}
const EQUALITY = new Set(['==', '!='])
/** Operators the grammar ranks above a comparison, as Java does. It misplaces `&`, `|`, `^`, and equality. */
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '<<', '>>', '>>>'])
const UNARY_BINDING = new Set([
  'ArrayAccess', 'BooleanLiteral', 'CharacterLiteral', 'FieldAccess', 'FloatingPointLiteral', 'Identifier',
  'IntegerLiteral', 'MethodInvocation', 'ParenthesizedExpression', 'StringLiteral', 'TextBlock',
  'UnaryExpression', 'null', 'this',
])

interface Binary {
  left: JavaSyntaxNode
  operator: JavaSyntaxNode
  right: JavaSyntaxNode
  symbol: string
}

function binary(source: string, node: JavaSyntaxNode): Binary | null {
  if (node.name !== 'BinaryExpression') return null
  const [left, operator, right] = parts(node)
  return left && operator && right
    ? { left, operator, right, symbol: source.slice(operator.from, operator.to) }
    : null
}

/** A comparison whose operands the grammar delimits the way Java does. */
function comparison(source: string, node: JavaSyntaxNode): Binary | null {
  const expression = binary(source, node)
  if (!expression || !(expression.symbol in OPPOSITE)) return null
  // `a == b < c` compares `b < c` first, but the grammar nests `a == b` in it.
  const outer = node.parent && binary(source, node.parent)
  if (EQUALITY.has(expression.symbol) && outer && outer.symbol in OPPOSITE && !EQUALITY.has(outer.symbol)) return null
  const ambiguous = (operand: JavaSyntaxNode): boolean => {
    if (operand.name === 'InstanceofExpression') return true
    const inner = binary(source, operand)
    return inner !== null && (!ARITHMETIC.has(inner.symbol) || ambiguous(inner.left) || ambiguous(inner.right))
  }
  return ambiguous(expression.left) || ambiguous(expression.right) ? null : expression
}

function withoutParentheses(node: JavaSyntaxNode): JavaSyntaxNode {
  if (node.name !== 'ParenthesizedExpression' || hasComment(node)) return node
  const inner = insideParentheses(node)
  return inner ? withoutParentheses(inner) : node
}

function bindingOf(source: string, node: JavaSyntaxNode): Binding {
  if (UNARY_BINDING.has(node.name)) return BINDING.unary
  if (node.name === 'InstanceofExpression' || comparison(source, node)) return BINDING.comparison
  const symbol = binary(source, node)?.symbol
  return symbol === '&&' ? BINDING.and : symbol === '||' ? BINDING.or : BINDING.loose
}

function asWritten(source: string, node: JavaSyntaxNode): Condition {
  const inner = withoutParentheses(node)
  return { text: source.slice(inner.from, inner.to), binding: bindingOf(source, inner) }
}

function operand(condition: Condition, needed: Binding): string {
  return condition.binding < needed ? `(${condition.text})` : condition.text
}

/** The opposite of a boolean expression, as a person would write it. */
function opposite(source: string, node: JavaSyntaxNode): Condition {
  const inner = withoutParentheses(node)
  if (inner.name === 'BooleanLiteral') {
    return { text: source.slice(inner.from, inner.to) === 'true' ? 'false' : 'true', binding: BINDING.unary }
  }
  if (inner.name === 'UnaryExpression') {
    const [operator, value] = parts(inner)
    if (operator && value && source.slice(operator.from, operator.to) === '!') return asWritten(source, value)
  }
  const compared = comparison(source, inner)
  const expression = compared ?? binary(source, inner)
  if (compared) {
    const { left, operator, right, symbol } = compared
    return {
      text: source.slice(left.from, operator.from) + OPPOSITE[symbol]! + source.slice(operator.to, right.to),
      binding: BINDING.comparison,
    }
  }
  if (expression && (expression.symbol === '&&' || expression.symbol === '||')) {
    const { left, operator, right, symbol } = expression
    const binding = symbol === '&&' ? BINDING.or : BINDING.and
    return {
      text: operand(opposite(source, left), binding)
        + source.slice(left.to, operator.from) + (symbol === '&&' ? '||' : '&&') + source.slice(operator.to, right.from)
        + operand(opposite(source, right), binding),
      binding,
    }
  }
  return { text: `!${operand(asWritten(source, inner), BINDING.unary)}`, binding: BINDING.unary }
}

export function negatedCondition(source: string, condition: JavaSyntaxNode): string {
  return opposite(source, condition).text
}

/** The condition itself, without parentheses a statement does not need. */
export function plainCondition(source: string, condition: JavaSyntaxNode): string {
  return asWritten(source, condition).text
}

/** What the place of an expression asks of the expression that replaces it. */
function neededBinding(source: string, node: JavaSyntaxNode): Binding {
  const parent = node.parent
  if (!parent) return BINDING.unary
  if (parent.name === 'BinaryExpression') {
    const symbol = binary(source, parent)?.symbol
    return symbol === '&&' ? BINDING.and : symbol === '||' ? BINDING.or : BINDING.unary
  }
  if (parent.name === 'TernaryExpression') return node.from === parent.from ? BINDING.or : BINDING.loose
  return [
    'ArgumentList', 'ArrayInitializer', 'AssertStatement', 'AssignmentExpression', 'ForSpec', 'LambdaExpression',
    'ParenthesizedExpression', 'ReturnStatement', 'VariableDeclarator',
  ].includes(parent.name) ? BINDING.loose : BINDING.unary
}

function booleanLiteral(source: string, node: JavaSyntaxNode | undefined): boolean | null {
  return node?.name === 'BooleanLiteral' ? source.slice(node.from, node.to) === 'true' : null
}

/** A shorter expression with the same value, or null. */
function simplified(source: string, node: JavaSyntaxNode): Condition | null {
  if (node.name === 'TernaryExpression') {
    const [condition, , whenTrue, , whenFalse] = parts(node)
    const first = booleanLiteral(source, whenTrue)
    const second = booleanLiteral(source, whenFalse)
    if (!condition || first === null || second === null || first === second) return null
    return first ? asWritten(source, condition) : opposite(source, condition)
  }
  if (node.name === 'UnaryExpression') {
    const [operator, value] = parts(node)
    if (!operator || !value || source.slice(operator.from, operator.to) !== '!') return null
    const inner = withoutParentheses(value)
    return inner.name === 'UnaryExpression' || inner.name === 'BooleanLiteral' || comparison(source, inner)
      ? opposite(source, inner) : null
  }
  const compared = comparison(source, node)
  if (!compared || !EQUALITY.has(compared.symbol)) return null
  const left = booleanLiteral(source, compared.left)
  const right = booleanLiteral(source, compared.right)
  if ((left === null) === (right === null)) return null
  const value = left === null ? compared.left : compared.right
  return (left ?? right) === (compared.symbol === '==') ? asWritten(source, value) : opposite(source, value)
}

const STRING_LITERALS = new Set(['StringLiteral', 'TextBlock'])
const CALLS = new Set(['MethodInvocation', 'ObjectCreationExpression'])

/** `s == t` compares whether two strings, or two boxed numbers, are the same object. */
function useEquals(context: JavaIntentionContext): JavaIntention | null {
  const { source, model } = context
  const node = enclosingExpression(context, (candidate) => comparison(source, candidate) !== null)
  const compared = node && comparison(source, node)
  if (!compared || !EQUALITY.has(compared.symbol)) return null
  const { left, right } = compared
  if (withoutParentheses(left).name === 'null' || withoutParentheses(right).name === 'null') return null
  const literal = STRING_LITERALS.has(left.name) ? left : STRING_LITERALS.has(right.name) ? right : null
  const types = [left, right].map((side) => valueType(model, side) ?? (literal ? valueType(model, literal) : null))
  const [first, second] = types
  if (!first || !second || !sameType(first, second)) return null
  if (first.kind !== 'class' || (first.name !== 'java.lang.String' && !unboxed(first))) return null
  // A literal is never null, so it is the safe receiver.
  const [receiver, argument] = literal === right ? [right, left] : [left, right]
  // `(node == null ? null : node.val)` has no methods to call.
  if (containsNode(receiver, (child) => child.name === 'null' && child.parent?.name === 'TernaryExpression')) return null
  const text = source.slice(receiver.from, receiver.to)
  const plain = withoutParentheses(argument)
  const call = `${javaExpressionPrecedence(source, receiver) < JAVA_PRECEDENCE.primary ? `(${text})` : text}.equals(${source.slice(plain.from, plain.to)})`
  const result = compared.symbol === '==' ? call : `!${call}`
  return replacement(context, {
    id: 'use-equals',
    label: `Replace '${compared.symbol}' with 'equals()'`,
    detail: result,
  }, node, result)
}

function simplifyCondition(context: JavaIntentionContext): JavaIntention | null {
  const { source } = context
  const node = enclosingExpression(context, (candidate) => simplified(source, candidate) !== null)
  const result = node && simplified(source, node)
  if (!result || containsNode(node, (child) => child.name === 'LineComment' || child.name === 'BlockComment')) return null
  const text = operand(result, neededBinding(source, node))
  return replacement(context, { id: 'simplify-condition', label: 'Simplify boolean expression', detail: text }, node, text)
}

/** Whether it makes a difference which of two expressions is evaluated first. */
function dependOnOrder({ model }: JavaIntentionContext, left: JavaSyntaxNode, right: JavaSyntaxNode): boolean {
  if (![left, right].some((side) => containsNode(side, (node) => CALLS.has(node.name)))) return false
  const evaluation = createJavaEvaluation(readJavaCode(model))
  const [first, second] = [left, right].map((side) => evaluation.effectsOf(side)) as [JavaEffects, JavaEffects]
  const meets = (writer: JavaEffects, other: JavaEffects): boolean => (
    evaluation.disturbs(writer, { ...other, reads: new Map([...other.reads, ...other.writes]) }) !== null)
  return meets(first, second) || meets(second, first)
}

function flipComparison(context: JavaIntentionContext): JavaIntention | null {
  const { source } = context
  const node = enclosingExpression(context, (candidate) => comparison(source, candidate) !== null)
  const compared = node && comparison(source, node)
  // Swapping operands also swaps when they are evaluated.
  if (!compared || containsNode(node, (child) => child.name === 'AssignmentExpression' || child.name === 'UpdateExpression')) {
    return null
  }
  const { left, operator, right, symbol } = compared
  if (dependOnOrder(context, left, right)) return null
  const mirrored = MIRRORED[symbol]!
  const text = source.slice(right.from, right.to) + source.slice(left.to, operator.from) + mirrored
    + source.slice(operator.to, right.from) + source.slice(left.from, left.to)
  return replacement(context, {
    id: 'flip-comparison',
    label: mirrored === symbol ? `Flip '${symbol}'` : `Flip '${symbol}' to '${mirrored}'`,
    detail: text,
  }, node, text)
}

/** Actions on the expression around the cursor, the most useful first. */
export function conditionIntentions(context: JavaIntentionContext): JavaIntention[] {
  const expression = enclosingExpression(context, (node) => (
    node.name === 'BinaryExpression' || node.name === 'UnaryExpression' || node.name === 'TernaryExpression'
  ))
  if (!expression || !isCleanlyParsed(context, expression)) return []
  return [useEquals(context), simplifyCondition(context), flipComparison(context)]
    .filter((action): action is JavaIntention => action !== null)
}
