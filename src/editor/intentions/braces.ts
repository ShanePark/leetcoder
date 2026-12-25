import { LOOPS } from '../../java-refactor/selection'
import { statementEnd } from './analysis'
import { canCompleteNormally, hasJumpTo } from './flow'
import {
  containsNode,
  declaredNames,
  enclosingNode,
  endsBlock,
  followingStatements,
  hasComment,
  headerEnd,
  ifParts,
  indentationAt,
  isCleanlyParsed,
  loopParts,
  movedBody,
  movedText,
  onlyStatement,
  parts,
  replacement,
  SEQUENCE_NODES,
  statementsIn,
} from './statements'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

/** The body of a control statement, together with the code that introduces it. */
interface Controlled {
  statement: JavaSyntaxNode
  keyword: 'if' | 'else' | 'for' | 'while' | 'do'
  /** The last token before the body. */
  header: JavaSyntaxNode
  body: JavaSyntaxNode
  /** The keyword behind the body, `else` or the `while` of a `do`. */
  tail: JavaSyntaxNode | null
}

function controlledBodies(statement: JavaSyntaxNode): Controlled[] {
  if (statement.name === 'IfStatement') {
    const branches = ifParts(statement)
    if (!branches) return []
    const { parentheses, then, elseKeyword, otherwise } = branches
    const result: Controlled[] = [{ statement, keyword: 'if', header: parentheses, body: then, tail: elseKeyword }]
    if (elseKeyword && otherwise) {
      result.push({ statement, keyword: 'else', header: elseKeyword, body: otherwise, tail: null })
    }
    return result
  }
  const loop = LOOPS.has(statement.name) ? loopParts(statement) : null
  if (!loop) return []
  if (!loop.header) {
    const [first, , tail] = parts(statement)
    return [{ statement, keyword: 'do', header: first!, body: loop.body, tail: tail ?? null }]
  }
  const keyword = statement.name === 'WhileStatement' ? 'while' : 'for'
  return [{ statement, keyword, header: loop.header, body: loop.body, tail: null }]
}

function controlledAt(context: JavaIntentionContext): Controlled | null {
  const { position } = context
  const atHeader = (statement: JavaSyntaxNode): Controlled | undefined => controlledBodies(statement).find((candidate) => {
    const from = candidate.keyword === 'else' ? candidate.header.from : statement.from
    return from <= position && position <= headerEnd(candidate.header, candidate.body)
  })
  const statement = enclosingNode(context, (node) => atHeader(node) !== undefined)
  return (statement && atHeader(statement)) ?? null
}

/** Whether an `else` placed behind a statement would belong to an `if` inside it. */
function takesElse(statement: JavaSyntaxNode): boolean {
  if (statement.name === 'IfStatement') {
    const otherwise = ifParts(statement)?.otherwise
    return !otherwise || takesElse(otherwise)
  }
  if (statement.name === 'LabeledStatement') return takesElse(parts(statement).at(-1)!)
  const loop = statement.name !== 'DoStatement' && LOOPS.has(statement.name) ? loopParts(statement) : null
  return loop !== null && takesElse(loop.body)
}

/** Whether an `else` follows a statement, directly or behind the statements it ends. */
function isFollowedByElse(controlled: Controlled): boolean {
  if (controlled.keyword === 'if' && controlled.tail) return true
  let node = controlled.statement
  while (node.parent && !SEQUENCE_NODES.has(node.parent.name)) {
    const branches = node.parent.name === 'IfStatement' ? ifParts(node.parent) : null
    if (branches?.elseKeyword && branches.then.from === node.from) return true
    node = node.parent
  }
  return false
}

function addBraces(context: JavaIntentionContext, controlled: Controlled): JavaIntention | null {
  const { source } = context
  const { keyword, header, body, tail } = controlled
  if (body.name === 'Block' || body.name === ';' || (keyword === 'else' && body.name === 'IfStatement')) return null
  const { indent, inner } = indentationAt(source, header)
  const moved = movedText(source, body.from, body.to, inner)
  if (moved === null) return null
  const before = source.slice(header.to, body.from)
  const comment = before.trim()
  if (comment && (!comment.startsWith('//') || comment.includes('\n'))) return null
  const end = statementEnd(source, body)
  // A comment behind the statement stays with it.
  const behind = /^[ \t]*\/\/.*/.exec(source.slice(end))?.[0] ?? ''
  const between = tail ? source.slice(end + behind.length, tail.from) : ''
  if (between.trim()) return null
  const text = `${comment ? ` { ${comment}` : ' {'}\n${inner}${moved}${behind}\n${indent}}${tail ? ' ' : ''}`
  return anchored(controlled, replacement(
    context,
    { id: 'add-braces', label: `Add braces to '${keyword}' statement` },
    { from: header.to, to: tail ? tail.from : end + behind.length },
    text,
  ))
}

function removeBraces(context: JavaIntentionContext, controlled: Controlled): JavaIntention | null {
  const { source } = context
  const { keyword, header, body, tail } = controlled
  if (body.name !== 'Block' || source.slice(header.to, body.from).trim()) return null
  const only = onlyStatement(body)
  if (!only || only.name === ';' || only.name.endsWith('Declaration')) return null
  if (takesElse(only) && isFollowedByElse(controlled)) return null
  if (tail && source.slice(body.to, tail.from).trim()) return null
  const { indent, inner } = indentationAt(source, header)
  const ownLine = source.slice(body.from, only.from).includes('\n') && !(keyword === 'else' && only.name === 'IfStatement')
  const moved = movedText(source, only.from, only.to, ownLine ? inner : indent)
  if (moved === null) return null
  const text = `${ownLine ? `\n${inner}` : ' '}${moved}${tail ? (ownLine ? `\n${indent}` : ' ') : ''}`
  return anchored(controlled, replacement(
    context,
    { id: 'remove-braces', label: `Remove braces from '${keyword}' statement` },
    { from: header.to, to: tail ? tail.from : body.to },
    text,
  ))
}

/** Keep the cursor on the statement; the edit itself starts behind its header. */
function anchored(controlled: Controlled, action: JavaIntention): JavaIntention {
  const from = controlled.keyword === 'else' ? controlled.header.from : controlled.statement.from
  return { ...action, anchor: from, plan: { ...action.plan, selection: { from, to: from } } }
}

/** Names a loop header or a condition declares for its body. */
function headerNames(source: string, controlled: Controlled): string[] {
  if (controlled.header.name !== 'ForSpec') return []
  return [
    ...declaredNames(source, parts(controlled.header)),
    ...controlled.header.getChildren('Definition').map((name) => source.slice(name.from, name.to)),
  ]
}

function mentions(source: string, nodes: readonly JavaSyntaxNode[], names: readonly string[]): boolean {
  return names.length > 0 && nodes.some((root) => containsNode(root, (node) => (
    (node.name === 'Identifier' || node.name === 'Definition') && names.includes(source.slice(node.from, node.to))
  )))
}

/** Replace a control statement by its body. */
function unwrap(context: JavaIntentionContext, controlled: Controlled): JavaIntention | null {
  const { source } = context
  const { statement, keyword, header, body, tail } = controlled
  const parent = statement.parent
  if (!parent || hasComment(statement) || (keyword === 'if' && tail) || body.name === ';') return null
  const loop = LOOPS.has(statement.name)
  if (loop && (hasJumpTo(source, statement, 'BreakStatement') || hasJumpTo(source, statement, 'ContinueStatement'))) return null
  const statements = statementsIn(body)
  if (statements.length === 0 || mentions(source, [body], headerNames(source, controlled))) return null

  const following = followingStatements(statement)
  const inSequence = SEQUENCE_NODES.has(parent.name)
  if (inSequence ? mentions(source, following, declaredNames(source, statements)) : keyword === 'else') return null
  // Code behind it could become unreachable, or a method could lose its last `return`.
  const completed = canCompleteNormally(source, statement)
  if (canCompleteNormally(source, body) !== completed
    && !(completed && endsBlock(context, statement) && endsLoopBody(statement))) return null

  const { indent } = indentationAt(source, statement)
  const moved = inSequence ? movedBody(source, body, indent) : movedText(source, body.from, body.to, indent)
  if (moved === null) return null
  const from = keyword === 'else' ? statementEnd(source, ifParts(statement)!.then) : statement.from
  return anchored(controlled, replacement(
    context,
    { id: 'unwrap', label: `Unwrap '${keyword}'` },
    { from, to: statementEnd(source, statement) },
    keyword === 'else' ? `\n${indent}${moved}` : moved,
  ))
}

/** Whether nothing but the next round of a loop depends on the end of this statement. */
function endsLoopBody(statement: JavaSyntaxNode): boolean {
  const owner = statement.parent?.name === 'Block' ? statement.parent.parent : statement.parent
  return owner !== null && owner !== undefined && owner.name !== 'DoStatement' && LOOPS.has(owner.name)
}

/** Actions for the control statement whose header holds the cursor. */
export function braceIntentions(context: JavaIntentionContext): JavaIntention[] {
  const controlled = controlledAt(context)
  if (!controlled || !isCleanlyParsed(context, controlled.statement)) return []
  return [addBraces(context, controlled), removeBraces(context, controlled), unwrap(context, controlled)]
    .filter((action): action is JavaIntention => action !== null)
}
