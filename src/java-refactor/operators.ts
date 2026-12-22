import type { JavaSyntaxNode } from './types'
import { children } from './syntax'

/** How tightly Java expressions bind; a higher number binds tighter. */
export const JAVA_PRECEDENCE = {
  assignment: 1,
  ternary: 2,
  or: 3,
  and: 4,
  bitOr: 5,
  bitXor: 6,
  bitAnd: 7,
  equality: 8,
  relational: 9,
  shift: 10,
  additive: 11,
  multiplicative: 12,
  unary: 13,
  postfix: 14,
  /** `new int[3]`, which cannot be indexed without parentheses. */
  newArray: 15,
  primary: 16,
} as const

const OPERATOR_PRECEDENCE: Readonly<Record<string, number>> = {
  '||': JAVA_PRECEDENCE.or,
  '&&': JAVA_PRECEDENCE.and,
  '|': JAVA_PRECEDENCE.bitOr,
  '^': JAVA_PRECEDENCE.bitXor,
  '&': JAVA_PRECEDENCE.bitAnd,
  '==': JAVA_PRECEDENCE.equality,
  '!=': JAVA_PRECEDENCE.equality,
  '<': JAVA_PRECEDENCE.relational,
  '>': JAVA_PRECEDENCE.relational,
  '<=': JAVA_PRECEDENCE.relational,
  '>=': JAVA_PRECEDENCE.relational,
  instanceof: JAVA_PRECEDENCE.relational,
  '<<': JAVA_PRECEDENCE.shift,
  '>>': JAVA_PRECEDENCE.shift,
  '>>>': JAVA_PRECEDENCE.shift,
  '+': JAVA_PRECEDENCE.additive,
  '-': JAVA_PRECEDENCE.additive,
  '*': JAVA_PRECEDENCE.multiplicative,
  '/': JAVA_PRECEDENCE.multiplicative,
  '%': JAVA_PRECEDENCE.multiplicative,
}

/** `a && (b && c)` is `a && b && c`, whatever the operands are. `a + (b + c)` may round, overflow, or concatenate in another way. */
const REGROUPABLE_LEVELS = new Set<number>([
  JAVA_PRECEDENCE.or, JAVA_PRECEDENCE.and, JAVA_PRECEDENCE.bitOr, JAVA_PRECEDENCE.bitXor, JAVA_PRECEDENCE.bitAnd,
])

const OPERATION_NODES = new Set(['BinaryExpression', 'InstanceofExpression'])
const COMMENT_NODES = new Set(['LineComment', 'BlockComment'])

export interface JavaOperator {
  text: string
  from: number
  to: number
  precedence: number
}

/**
 * The operands and binary operators written next to each other without
 * parentheses, in source order: `a + b % c` has three operands. `operators[i]`
 * stands between `operands[i]` and `operands[i + 1]`.
 *
 * The grammar groups some of them differently than Java does (`%` below `+`,
 * `|` above `^`, `==` level with `<`), so a `BinaryExpression` node is not
 * always an expression of the program. Read the grouping from here instead.
 */
export interface JavaOperandRun {
  operands: JavaSyntaxNode[]
  operators: JavaOperator[]
}

/** One operand, or an operation as Java evaluates it. */
export type JavaOperandGroup =
  | { from: number; to: number; operand: JavaSyntaxNode }
  | { from: number; to: number; operator: JavaOperator; left: JavaOperandGroup; right: JavaOperandGroup }

function runWithin(source: string, root: JavaSyntaxNode): JavaOperandRun | null {
  const run: JavaOperandRun = { operands: [], operators: [] }
  const visit = (node: JavaSyntaxNode): boolean => {
    if (!OPERATION_NODES.has(node.name)) {
      if (node.type.isError) return false
      run.operands.push(node)
      return true
    }
    const parts = children(node).filter((child) => !COMMENT_NODES.has(child.name))
    if (parts.length !== 3) return false
    const [left, operator, right] = parts
    const text = source.slice(operator.from, operator.to)
    const precedence = OPERATOR_PRECEDENCE[text]
    if (precedence === undefined || !visit(left)) return false
    run.operators.push({ text, from: operator.from, to: operator.to, precedence })
    return visit(right)
  }
  return visit(root) ? run : null
}

/** The run that `node` is an operand or a part of, or null when it is not in one or the code is broken. */
export function javaOperandRun(source: string, node: JavaSyntaxNode): JavaOperandRun | null {
  let root = node
  while (root.parent && OPERATION_NODES.has(root.parent.name)) root = root.parent
  return OPERATION_NODES.has(root.name) ? runWithin(source, root) : null
}

/** Group a run by Java's precedence. Every binary operator is left-associative. */
export function groupJavaOperands(run: JavaOperandRun): JavaOperandGroup {
  let next = 0
  const operand = (): JavaOperandGroup => {
    const node = run.operands[next]
    return { from: node.from, to: node.to, operand: node }
  }
  const operation = (minimum: number): JavaOperandGroup => {
    let left = operand()
    while (next < run.operators.length && run.operators[next].precedence >= minimum) {
      const operator = run.operators[next]
      next += 1
      const right = operation(operator.precedence + 1)
      left = { from: left.from, to: right.to, operator, left, right }
    }
    return left
  }
  return operation(0)
}

/** The operand or operation of a run that spans exactly `from`..`to`, or null when Java does not evaluate that text. */
export function javaOperandGroupAt(run: JavaOperandRun, from: number, to: number): JavaOperandGroup | null {
  let group = groupJavaOperands(run)
  while (group.from !== from || group.to !== to) {
    if (!('operator' in group)) return null
    group = to <= group.left.to ? group.left : group.right
  }
  return group
}

/** How tightly a whole expression binds. */
export function javaExpressionPrecedence(source: string, node: JavaSyntaxNode): number {
  switch (node.name) {
    case 'BinaryExpression':
    case 'InstanceofExpression': {
      const run = runWithin(source, node)
      return run ? Math.min(...run.operators.map((operator) => operator.precedence)) : JAVA_PRECEDENCE.assignment
    }
    case 'AssignmentExpression':
    case 'LambdaExpression':
      return JAVA_PRECEDENCE.assignment
    case 'TernaryExpression':
      return JAVA_PRECEDENCE.ternary
    case 'UnaryExpression':
    case 'CastExpression':
      return JAVA_PRECEDENCE.unary
    case 'UpdateExpression':
      return node.firstChild?.name === 'UpdateOp' ? JAVA_PRECEDENCE.unary : JAVA_PRECEDENCE.postfix
    case 'ArrayCreationExpression':
      return JAVA_PRECEDENCE.newArray
    default:
      return JAVA_PRECEDENCE.primary
  }
}

/**
 * The lowest precedence an expression may have to stand in the place of
 * `node` without parentheses. Compare it with `javaExpressionPrecedence` of
 * the replacement. It only keeps the grouping: `a - -b` still needs its space.
 */
export function requiredJavaPrecedence(source: string, node: JavaSyntaxNode): number {
  const parent = node.parent
  if (!parent) return 0
  const parts = children(parent).filter((child) => !COMMENT_NODES.has(child.name))
  const index = parts.findIndex((child) => child.from === node.from && child.to === node.to)
  switch (parent.name) {
    case 'BinaryExpression':
    case 'InstanceofExpression': {
      const run = javaOperandRun(source, node)
      const operand = run?.operands.findIndex((candidate) => candidate.from === node.from && candidate.to === node.to) ?? -1
      if (!run || operand < 0) return JAVA_PRECEDENCE.primary
      const before = run.operators[operand - 1]
      const after = run.operators[operand]
      const right = before ? before.precedence + (REGROUPABLE_LEVELS.has(before.precedence) ? 0 : 1) : 0
      return Math.max(right, after ? after.precedence : 0)
    }
    case 'UnaryExpression':
      return JAVA_PRECEDENCE.unary
    case 'CastExpression':
      // `(Integer) -x` subtracts, `(int) -x` negates.
      return parts.some((part) => part.name === 'PrimitiveType') ? JAVA_PRECEDENCE.unary : JAVA_PRECEDENCE.postfix
    case 'TernaryExpression':
      return index === 0 ? JAVA_PRECEDENCE.or : index === parts.length - 1 ? JAVA_PRECEDENCE.ternary : 0
    case 'AssignmentExpression':
      return index === 0 ? JAVA_PRECEDENCE.primary : 0
    case 'UpdateExpression':
      return JAVA_PRECEDENCE.primary
    case 'ArrayAccess':
      return index === 0 ? JAVA_PRECEDENCE.primary : 0
    case 'FieldAccess':
    case 'MethodInvocation':
    case 'MethodReference':
    case 'ObjectCreationExpression':
      return JAVA_PRECEDENCE.newArray
    default:
      return 0
  }
}
