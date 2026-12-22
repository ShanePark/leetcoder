import { CONTROL_STATEMENTS, DECLARATIONS, isBody, type JavaNode, PARENTHESES } from './tree'

/** Columns added inside a body, and for a line that continues an expression or a declaration. */
export const INDENT = 4
export const CONTINUATION = 8

/** Where lines start: in the document while typing, in the new layout while formatting. */
export interface JavaLines {
  startsLine(node: JavaNode): boolean
  /** The column of the first character of `node`. */
  column(node: JavaNode): number
}

/** Lists whose later lines align with a first item that follows the opening parenthesis. */
const ALIGNED_LISTS: ReadonlySet<string> = new Set(['FormalParameters', 'ResourceSpecification', 'ForSpec'])

/** Statements whose clauses stand at the column of the statement itself. */
const FLAT_STATEMENTS: ReadonlySet<string> = new Set([
  'LabeledStatement', 'TryStatement', 'TryWithResourcesStatement', 'CatchClause', 'FinallyClause',
  'SwitchStatement', 'SynchronizedStatement', 'StaticInitializer',
])

/** Nodes that add no columns of their own to anything inside them. */
const LEVEL_PARENTS: ReadonlySet<string> = new Set(['Program', 'EnumBodyDeclarations', 'Modifiers', '⚠'])

const CLOSERS: ReadonlySet<string> = new Set(['}', ')', ']'])

function isCallChain(node: JavaNode | undefined): boolean {
  return node?.name === 'MethodInvocation' || node?.name === 'FieldAccess'
}

function previousCode(parent: JavaNode, index: number): JavaNode | undefined {
  let previous = index - 1
  while (previous >= 0 && (parent.children[previous].isComment || parent.children[previous].isError)) previous -= 1
  return parent.children[previous]
}

/** Columns between the line `parent` starts on and a line that starts with its child `name` at `index`. */
function childIndentation(parent: JavaNode, name: string, index: number, isComment: boolean): number {
  if (CLOSERS.has(name) || name === '{') return 0
  if (parent.name === 'SwitchBlock') {
    const previous = previousCode(parent, index)?.name
    // Only a case can come first, and a block after a case label stands at the label.
    const atLabel = name === 'SwitchLabel' || previous === '{' || (name === 'Block' && previous === 'SwitchLabel')
    return atLabel ? INDENT : 2 * INDENT
  }
  if (isBody(parent)) return INDENT
  if (LEVEL_PARENTS.has(parent.name) || index === 0) return 0
  if (name.endsWith('Body') || name === 'Block' || name === 'SwitchBlock') return 0
  if (CONTROL_STATEMENTS.has(parent.name)) {
    if (name === 'else' || name === 'while' || isComment) return 0
    if (name === 'ParenthesizedExpression' || name === 'ForSpec') return CONTINUATION
    return name === 'IfStatement' && previousCode(parent, index)?.name === 'else' ? 0 : INDENT
  }
  if (FLAT_STATEMENTS.has(parent.name)) return 0
  if (DECLARATIONS.has(parent.name) || parent.name === 'LocalVariableDeclaration') {
    const previous = previousCode(parent, index)
    if (isComment || !previous || previous.name === 'Modifiers') return 0
  }
  return CONTINUATION
}

function indentationOf(node: JavaNode): number {
  return node.parent ? childIndentation(node.parent, node.name, node.index, node.isComment) : 0
}

/** Whether a line that starts with `node` continues an expression or a declaration. */
function isContinuation(node: JavaNode): boolean {
  return node.parent !== null && !isBody(node.parent) && indentationOf(node) === CONTINUATION
}

/**
 * The last line before the child of `parent` at `end` that starts with a part
 * of the same construct. Operands and chained calls nest to the left, so their
 * earlier lines are found by following the first child.
 */
function lineBefore(parent: JavaNode, end: number, step: number, lines: JavaLines): JavaNode | null {
  for (let index = end - 1; index > 0; index -= 1) {
    const part = parent.children[index]
    if (!part.isComment && indentationOf(part) === step && lines.startsLine(part)) return part
  }
  const first = parent.children[0]
  const continues = parent.name === 'BinaryExpression'
    ? first?.name === 'BinaryExpression'
    : isCallChain(parent) && isCallChain(first)
  return continues && end > 0 ? lineBefore(first, first.children.length, step, lines) : null
}

function hasEarlierLine(node: JavaNode, lines: JavaLines): boolean {
  const siblings = node.parent!.children
  for (let index = node.index - 1; index > 0; index -= 1) {
    if (lines.startsLine(siblings[index])) return true
  }
  return false
}

/**
 * Columns for a line inside `node`, `extra` columns away from what `node`
 * itself gets. `start` is where that line starts.
 */
function columnInside(node: JavaNode, start: number, extra: number, lines: JavaLines): number {
  let columns = extra
  for (let child = node; child.parent; child = child.parent) {
    const parent = child.parent
    if (child.from < start && child.name !== 'EnumBodyDeclarations' && lines.startsLine(child)) {
      return lines.column(child) + columns
    }
    const leads = child.from === start
    if (leads && ALIGNED_LISTS.has(parent.name) && child.index > 1 && !CLOSERS.has(child.name)) {
      const first = parent.children[1]
      if (!lines.startsLine(first)) return lines.column(first) + columns
    }
    // A continuation line follows the one above it. A statement follows its body instead.
    const previous = !leads || isContinuation(child)
      ? lineBefore(parent, child.index, indentationOf(child), lines)
      : null
    if (previous) return lines.column(previous) + columns
    // The members of an enum start after its constants, wherever those stand.
    if (leads || child.name === 'EnumBodyDeclarations' || hasEarlierLine(child, lines)) {
      columns += indentationOf(child)
    }
  }
  return columns
}

/** The column for a line that starts with `token`. */
export function javaTokenColumn(token: JavaNode, lines: JavaLines): number {
  return columnInside(token, token.from, 0, lines)
}

/** The deepest node that starts at `position`, or null inside a token. */
export function javaTokenAt(root: JavaNode, position: number): JavaNode | null {
  let node = root
  for (;;) {
    const child = node.children.find((candidate) => candidate.to > position && candidate.to > candidate.from)
    if (!child) return node.children.length === 0 && node.from === position ? node : null
    if (child.from > position) return null
    node = child
  }
}

/** The last token before `position` that is not a comment. */
function codeBefore(node: JavaNode, position: number): JavaNode | null {
  if (node.children.length === 0) return node
  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    const child = node.children[index]
    if (child.from >= position || child.to === child.from || child.isComment) continue
    const found = codeBefore(child, position)
    if (found) return found
  }
  return null
}

/** The token that `position` splits, such as a comment or a text block. */
export function javaTokenAround(root: JavaNode, position: number): JavaNode | null {
  let node: JavaNode | undefined = root
  while (node && node.children.length > 0) {
    node = node.children.find((child: JavaNode) => child.from < position && child.to > position)
  }
  return node ?? null
}

const OPENERS: ReadonlyMap<string, string> = new Map([['{', '}'], ['(', ')'], ['[', ']']])

const TERMINATED: ReadonlySet<string> = new Set([
  'ExpressionStatement', 'LocalVariableDeclaration', 'FieldDeclaration', 'ConstantDeclaration', 'ReturnStatement',
  'ThrowStatement', 'BreakStatement', 'ContinueStatement', 'AssertStatement', 'ExplicitConstructorInvocation',
])

/** Parts of a control statement that its body follows. */
const CONTROL_HEADERS: ReadonlySet<string> = new Set(['ParenthesizedExpression', 'ForSpec', 'else', 'do'])

type Opening = 'content' | 'continuation' | 'flat' | null

/** What may still follow `child` inside `parent`, or null when `parent` is complete there. */
function openingAfter(parent: JavaNode, child: JavaNode): Opening {
  const siblings = parent.children
  const isLast = siblings.slice(child.index + 1).every((sibling) => sibling.to === sibling.from || sibling.isComment)
  if (parent.name === 'Program') return 'content'
  if (parent.name === 'Modifiers' || parent.isError) return isLast ? null : 'flat'
  if (child.name === 'Modifiers') return 'flat'
  if (CONTROL_STATEMENTS.has(parent.name)) {
    const endsLoop = parent.name === 'DoStatement' && child.name === 'ParenthesizedExpression'
    if (CONTROL_HEADERS.has(child.name) && !endsLoop) return 'content'
    return isLast ? null : 'flat'
  }
  if (TERMINATED.has(parent.name)) return child.name === ';' ? null : 'continuation'
  if (DECLARATIONS.has(parent.name)) return isLast && (isBody(child) || child.name === ';') ? null : 'flat'
  if (!isLast) return 'content'

  const opener = siblings.find((sibling) => OPENERS.has(sibling.name))
  if (opener && !siblings.some((sibling) => sibling.name === OPENERS.get(opener.name))) return 'content'
  return parent.name === 'LabeledStatement' && child.name === ':' ? 'flat' : null
}

/** The last continuation line before `position` in an unfinished statement, outside its brackets. */
function lastContinuation(node: JavaNode, position: number, lines: JavaLines): JavaNode | null {
  for (let index = node.children.length - 1; index >= 0; index -= 1) {
    const child = node.children[index]
    if (child.isComment || child.from >= position || child.to === child.from) continue
    if (index > 0 && isContinuation(child) && lines.startsLine(child)) return child
    const brackets = PARENTHESES.has(child.name) || isBody(child) || child.name === 'ArrayInitializer'
      || child.name === 'LambdaExpression'
    const found = brackets ? null : lastContinuation(child, position, lines)
    if (found) return found
  }
  return null
}

/** The column for new code on an empty line at `position`. */
export function javaEmptyLineColumn(root: JavaNode, position: number, lines: JavaLines): number {
  const before = codeBefore(root, position)
  if (!before) return 0
  for (let child = before; child.parent; child = child.parent) {
    const parent = child.parent
    const opening = openingAfter(parent, child)
    if (!opening) continue
    if (opening === 'flat') return columnInside(parent, position, 0, lines)
    if (opening === 'continuation') {
      const above = lastContinuation(parent, position, lines)
      return above ? lines.column(above) : columnInside(parent, position, CONTINUATION, lines)
    }

    const first = parent.children[1]
    if (ALIGNED_LISTS.has(parent.name) && child.index > 0 && !lines.startsLine(first)) return lines.column(first)
    const step = childIndentation(parent, '', child.index + 1, false)
    const above = isBody(parent) ? null : lineBefore(parent, child.index + 1, step, lines)
    return above ? lines.column(above) : columnInside(parent, position, step, lines)
  }
  return 0
}
