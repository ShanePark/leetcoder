import { LOOPS } from '../../java-refactor/selection'
import { directChild, statementEnd } from './analysis'
import { negatedCondition, plainCondition } from './conditions'
import { canCompleteNormally } from './flow'
import {
  containsNode,
  enclosingNode,
  endsBlock,
  followingStatements,
  hasComment,
  headerEnd,
  ifParts,
  indentationAt,
  isCleanlyParsed,
  isComment,
  movedBody,
  movedText,
  onlyStatement,
  parts,
  replacement,
  type IfParts,
} from './statements'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

/** Statements that stay a branch of their own without braces. */
const PLAIN_STATEMENTS = new Set([
  'Block', 'BreakStatement', 'ContinueStatement', 'ExpressionStatement', 'ReturnStatement', 'ThrowStatement',
])

function text(source: string, node: JavaSyntaxNode): string {
  return source.slice(node.from, node.to)
}

/** The jump that has the same effect as reaching the end of a block, or null. */
function endJump(block: JavaSyntaxNode): 'continue;' | 'return;' | null {
  const owner = block.parent
  if (block.name === 'ConstructorBody') return 'return;'
  if (!owner) return null
  if (LOOPS.has(owner.name)) return 'continue;'
  // The end of a lambda body is reachable only when the lambda returns nothing.
  return owner.name === 'LambdaExpression' || (owner.name === 'MethodDeclaration' && directChild(owner, 'void'))
    ? 'return;' : null
}

/** `if (c) { a } else { b }` -> `if (!c) { b } else { a }`. */
function swappedBranches(source: string, statement: JavaSyntaxNode, branches: IfParts): string | null {
  const { parentheses, condition, then, elseKeyword, otherwise } = branches
  // A comment between the branches would describe the wrong one.
  if (!elseKeyword || !otherwise || hasComment(statement)) return null
  const { indent, inner } = indentationAt(source, statement)
  // Each branch keeps the line break or space in front of it.
  let first = source.slice(elseKeyword.to, statementEnd(source, otherwise))
  const braced = !PLAIN_STATEMENTS.has(otherwise.name)
  if (braced) {
    // Without braces an `if` in here would take the `else` that follows.
    const moved = movedText(source, otherwise.from, otherwise.to, inner)
    if (moved === null) return null
    first = ` {\n${inner}${moved}\n${indent}}`
  }
  const endsWithBrace = braced || otherwise.name === 'Block'
  const keyword = endsWithBrace === (then.name === 'Block')
    ? source.slice(statementEnd(source, then), elseKeyword.to)
    : endsWithBrace ? ' else' : `\n${indent}else`
  return source.slice(statement.from, condition.from) + negatedCondition(source, condition)
    + source.slice(condition.to, parentheses.to) + first + keyword + source.slice(parentheses.to, statementEnd(source, then))
}

/** Everything after a statement up to the end of its block, comments included. */
function restOfBlock(source: string, statement: JavaSyntaxNode, indent: string): { to: number; moved: string } | null {
  const first = statement.nextSibling
  let last = first
  while (last?.nextSibling && last.nextSibling.name !== '}') last = last.nextSibling
  const moved = first && last && movedText(source, first.from, last.to, indent)
  return moved ? { to: statementEnd(source, last!), moved } : null
}

function invertIf(context: JavaIntentionContext, statement: JavaSyntaxNode, branches: IfParts): JavaIntention | null {
  const { source } = context
  const action = { id: 'invert-if', label: "Invert 'if' condition" } as const
  if (branches.otherwise) {
    const swapped = swappedBranches(source, statement, branches)
    return swapped === null ? null : replacement(context, action, statement, swapped)
  }
  const block = statement.parent
  if (!block || (block.name !== 'Block' && block.name !== 'ConstructorBody') || hasComment(statement)) return null
  const { indent, inner } = indentationAt(source, statement)
  const { condition, parentheses } = branches
  const header = source.slice(statement.from, condition.from) + negatedCondition(source, condition) + source.slice(condition.to, parentheses.to)
  const jump = endJump(block)
  const following = followingStatements(statement)
  const single = onlyStatement(branches.then)
  const exitsOnly = single !== null && jump !== null && text(source, single) === jump

  if (endsBlock(context, statement)) {
    // Leave early instead of nesting the rest of the block.
    const body = movedBody(source, branches.then, indent)
    if (!jump || exitsOnly || body === null) return null
    return replacement(context, action, statement, `${header} ${jump}\n${indent}${body}`)
  }

  if (following.length === 0 || !isCleanlyParsed(context, following.at(-1)!)) return null
  const exits = !canCompleteNormally(source, branches.then)
  if (!exits || (!exitsOnly && canCompleteNormally(source, following.at(-1)!))) return null
  const rest = restOfBlock(source, statement, inner)
  if (!rest) return null
  const plain = branches.then.name !== 'Block' && following.length === 1
    && PLAIN_STATEMENTS.has(following[0]!.name) && !rest.moved.includes('\n')
  const nested = plain ? `${header} ${rest.moved}` : `${header} {\n${inner}${rest.moved}\n${indent}}`
  if (exitsOnly) return replacement(context, action, { from: statement.from, to: rest.to }, nested)
  const body = movedBody(source, branches.then, indent)
  return body === null
    ? null
    : replacement(context, action, { from: statement.from, to: rest.to }, `${nested}\n${indent}${body}`)
}

interface BooleanEffect {
  value: boolean
  /** The statement around the value: `return ` or `target = `. */
  prefix: string
}

/** `return true;` or `x = true;`, or null. */
function booleanEffect(source: string, statement: JavaSyntaxNode | null): BooleanEffect | null {
  if (!statement || hasComment(statement)) return null
  let value: JavaSyntaxNode | undefined
  if (statement.name === 'ReturnStatement') {
    value = parts(statement)[1]
  } else if (statement.name === 'ExpressionStatement' && parts(statement)[0]?.name === 'AssignmentExpression') {
    const [target, operator, assigned] = parts(parts(statement)[0]!)
    if (!target || !operator || text(source, operator) !== '=' || containsNode(target, (node) => (
      node.name === 'MethodInvocation' || node.name === 'UpdateExpression' || node.name === 'AssignmentExpression'
    ))) return null
    value = assigned
  }
  return value?.name === 'BooleanLiteral'
    ? { value: text(source, value) === 'true', prefix: source.slice(statement.from, value.from) }
    : null
}

/** `if (c) return true; return false;` -> `return c;`, and the same for an assignment. */
function simplifyIf(context: JavaIntentionContext, statement: JavaSyntaxNode, branches: IfParts): JavaIntention | null {
  const { source } = context
  const whenTrue = booleanEffect(source, onlyStatement(branches.then))
  if (!whenTrue || hasComment(statement)) return null
  const next = followingStatements(statement)[0]
  const second = branches.otherwise
    ? onlyStatement(branches.otherwise)
    : whenTrue.prefix.startsWith('return') && next && !isComment(statement.nextSibling!) ? next : null
  if (!second || !isCleanlyParsed(context, second)) return null
  const whenFalse = booleanEffect(source, second)
  if (!whenFalse || whenFalse.value === whenTrue.value || whenFalse.prefix !== whenTrue.prefix) return null
  const condition = whenTrue.value
    ? plainCondition(source, branches.condition)
    : negatedCondition(source, branches.condition)
  const result = `${whenTrue.prefix}${condition};`
  return replacement(
    context,
    { id: 'simplify-if', label: "Simplify 'if' statement", detail: result },
    { from: statement.from, to: statementEnd(source, branches.otherwise ? statement : second) },
    result,
  )
}

/** Actions for the `if` whose header holds the cursor. */
export function ifIntentions(context: JavaIntentionContext): JavaIntention[] {
  const { position } = context
  const statement = enclosingNode(context, (node) => {
    const branches = node.name === 'IfStatement' ? ifParts(node) : null
    return branches !== null && node.from <= position && position <= headerEnd(branches.parentheses, branches.then)
  })
  const branches = statement && ifParts(statement)
  if (!branches || !isCleanlyParsed(context, statement)) return []
  return [simplifyIf(context, statement, branches), invertIf(context, statement, branches)]
    .filter((action): action is JavaIntention => action !== null)
}
