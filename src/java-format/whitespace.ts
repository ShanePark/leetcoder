import type { Tree } from '@lezer/common'
import { readJavaSyntax } from '../java-recovery'
import { CONTINUATION, INDENT, javaEmptyLineColumn, type JavaLines, javaTokenColumn } from './indentation'
import { CONTROL_STATEMENTS, DECLARATIONS, isBody, type JavaNode, javaRoot, PARENTHESES } from './tree'

export interface WhitespaceEdit {
  from: number
  to: number
  insert: string
}

/** Blank lines in a row that survive a reformat. */
const MAX_BLANK_LINES = 2
const TAB_COLUMNS = 4

/**
 * How two neighbouring tokens are separated: always on one line, on one line
 * unless the author broke it, or always on two lines.
 */
interface Separation {
  lines: 'join' | 'keep' | 'break'
  space: 0 | 1
  /** Blank lines that may stay, when fewer than usual. */
  blankLines?: number
}

const TIGHT: Separation = { lines: 'join', space: 0 }
const SPACED: Separation = { lines: 'join', space: 1 }
const TIGHT_OR_BROKEN: Separation = { lines: 'keep', space: 0 }
const SPACED_OR_BROKEN: Separation = { lines: 'keep', space: 1 }
const BROKEN: Separation = { lines: 'break', space: 0 }

/** Members that a blank line sets apart from their neighbours. */
const SPACED_MEMBERS: ReadonlySet<string> = new Set([
  'MethodDeclaration', 'ConstructorDeclaration', 'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration',
  'AnnotationTypeDeclaration', 'StaticInitializer',
])

const MEMBER_PARENTS: ReadonlySet<string> = new Set([
  'Program', 'ClassBody', 'InterfaceBody', 'AnnotationTypeBody', 'EnumBodyDeclarations',
])

/** Parts that touch each other, such as the dots of a chain, unless the author broke the line. */
const TIGHT_PARENTS: ReadonlySet<string> = new Set([
  'MethodInvocation', 'FieldAccess', 'MethodReference', 'GenericType', 'ScopedTypeName', 'ScopedIdentifier',
  'ArrayType', 'Dimension', 'ArrayAccess', 'TypeArguments', 'TypeParameters', 'ArrayInitializer', 'ClassLiteral',
  'ElementValueArrayInitializer',
])

/** Words and operators with one space between them unless the author broke the line. */
const SPACED_PARENTS: ReadonlySet<string> = new Set([
  'AssignmentExpression', 'BinaryExpression', 'TernaryExpression', 'InstanceofExpression', 'LambdaExpression',
  'VariableDeclarator', 'Resource', 'SwitchLabel', 'LocalVariableDeclaration', 'FieldDeclaration',
  'ConstantDeclaration', 'MethodDeclaration', 'ConstructorDeclaration', 'ClassDeclaration', 'InterfaceDeclaration',
  'EnumDeclaration', 'AnnotationTypeDeclaration', 'ReturnStatement', 'ThrowStatement', 'BreakStatement',
  'ContinueStatement', 'AssertStatement', 'LabeledStatement', 'Throws', 'Superclass', 'SuperInterfaces',
  'ExtendsInterfaces', 'InterfaceTypeList', 'TypeBound', 'TypeParameter',
  'CatchType', 'Wildcard', 'FormalParameter', 'CatchFormalParameter', 'ElementValuePair', 'AnnotatedType',
])

/** Statements and clauses with a header and a body that share one line. */
const HEADED_STATEMENTS: ReadonlySet<string> = new Set([
  'SwitchStatement', 'SynchronizedStatement', 'TryStatement', 'TryWithResourcesStatement', 'CatchClause',
])

function isAnnotation(node: JavaNode | undefined): boolean {
  return node?.name === 'Annotation' || node?.name === 'MarkerAnnotation'
}

/** `() -> { run(); }` and `new Node() {}` stay on one line when they were written on one. */
function staysOnOneLine(body: JavaNode, source: string): boolean {
  const owner = body.parent?.name
  const isShort = owner === 'LambdaExpression'
    ? body.children.length <= 3
    : (owner === 'ObjectCreationExpression' || owner === 'EnumConstant') && body.children.length === 2
  return isShort && isBody(body) && !source.slice(body.from, body.to).includes('\n')
}

/**
 * Whether an operator is a bracket of type arguments. No comparison is a statement, but the parser reads the
 * declaration `a.b.c.d.E<T> x;` as one because its type has so many names.
 */
function isTypeBracket(operator: JavaNode, source: string): boolean {
  if (!/^(?:<|>+)$/.test(source.slice(operator.from, operator.to))) return false
  let expression = operator.parent!
  while (expression.parent?.name === 'BinaryExpression') expression = expression.parent
  const owner = expression.parent?.name
  return owner === 'ExpressionStatement' || (owner === 'ForSpec' && expression.index === 1)
}

/** How to separate `left` and `right`, neighbours in `parent`. Null leaves the whitespace as it is. */
function separation(parent: JavaNode, left: JavaNode, right: JavaNode, source: string): Separation | null {
  const { name } = parent
  if (right.name === ',') return TIGHT_OR_BROKEN
  if (left.name === ',') return right.name === '}' || right.name === ')' ? TIGHT_OR_BROKEN : SPACED_OR_BROKEN
  if (name === 'SwitchBlock' && left.name === 'SwitchLabel' && right.name === 'Block') return SPACED
  if (staysOnOneLine(parent, source)) return parent.children.length === 2 ? TIGHT : SPACED
  if (name === 'EnumBody') {
    if (left.name !== 'EnumBodyDeclarations') return TIGHT_OR_BROKEN
    // `enum E {A, B;}` has a semicolon there but no member.
    return left.children.length > 1 || source.slice(parent.from, parent.to).includes('\n') ? BROKEN : TIGHT
  }
  if (MEMBER_PARENTS.has(name) || isBody(parent)) return right.name === ';' ? null : BROKEN

  if (PARENTHESES.has(name)) return insideParentheses(parent, left, right, source)
  if (right.name === ';' && (name === 'DoStatement' || !CONTROL_STATEMENTS.has(name))) return TIGHT
  if (right.name === 'FormalParameters' || right.name === 'ArgumentList') return TIGHT
  if (isBody(right)) return SPACED

  if (CONTROL_STATEMENTS.has(name)) {
    if (right.name === 'ParenthesizedExpression' || right.name === 'ForSpec') return SPACED
    if (left.name === 'Block' || (left.name === 'else' && right.name === 'IfStatement')) return SPACED
    return SPACED_OR_BROKEN
  }
  if (left.name === 'Modifiers' && DECLARATIONS.has(name)) {
    return isAnnotation(left.children.at(-1)) ? { ...BROKEN, blankLines: 0 } : SPACED
  }
  switch (name) {
    case 'Modifiers': {
      const own = isAnnotation(left) && parent.parent !== null && DECLARATIONS.has(parent.parent.name)
      return own ? BROKEN : SPACED_OR_BROKEN
    }
    case 'PackageDeclaration':
    case 'ImportDeclaration':
      return left.name === '.' || right.name === '.' ? TIGHT : SPACED
    case 'MarkerAnnotation':
    case 'Annotation':
    case 'UpdateExpression':
      return TIGHT
    case 'SpreadParameter':
      return right.name === '...' ? TIGHT : SPACED
    case 'EnumConstant':
      return left.name === 'Modifiers' ? SPACED_OR_BROKEN : TIGHT
    case 'ObjectCreationExpression':
      if (left.name === '.' || right.name === '.') return TIGHT_OR_BROKEN
      return right.name === 'TypeArguments' && left.name !== 'new' ? TIGHT : SPACED
    case 'ArrayCreationExpression':
      return left.name === 'new' ? SPACED : TIGHT_OR_BROKEN
    case 'UnaryExpression':
      if (parent.parent?.children[parent.index - 1]?.isError) return null
      // `- -x` must not become `--x`.
      return source[left.to - 1] === source[right.from] && /[+-]/.test(source[right.from]) ? SPACED : TIGHT_OR_BROKEN
  }
  if ((name === 'VariableDeclarator' || name === 'FormalParameter') && right.name === 'Dimension') return TIGHT
  if (right.name === 'AssignOp') return SPACED
  if (right.name === ':' && (name === 'LabeledStatement' || name === 'SwitchLabel')) return TIGHT
  if (right.name === 'TypeParameters' && (name === 'ClassDeclaration' || name === 'InterfaceDeclaration')) return TIGHT
  if (HEADED_STATEMENTS.has(name)) return SPACED
  if (name === 'BinaryExpression' && (isTypeBracket(left, source) || isTypeBracket(right, source))) return null
  if (TIGHT_PARENTS.has(name)) return TIGHT_OR_BROKEN
  return SPACED_PARENTS.has(name) ? SPACED_OR_BROKEN : null
}

function insideParentheses(
  parent: JavaNode, left: JavaNode, right: JavaNode, source: string,
): Separation {
  if (parent.name === 'CastExpression') return left.name === '(' || right.name === ')' ? TIGHT : SPACED_OR_BROKEN
  if (parent.name === 'ForSpec') {
    if (left.name === '(') return right.name === ';' ? TIGHT : TIGHT_OR_BROKEN
    // An empty part keeps its space: `for (; ; )`. A declaration ends with its own semicolon.
    if (right.name === ';' || right.name === ')') return source[left.to - 1] === ';' ? SPACED_OR_BROKEN : TIGHT_OR_BROKEN
    return SPACED_OR_BROKEN
  }
  if (left.name === '(') return TIGHT_OR_BROKEN
  if (right.name === ')') return left.name === ';' ? SPACED_OR_BROKEN : TIGHT_OR_BROKEN
  return right.name === ';' ? TIGHT_OR_BROKEN : SPACED_OR_BROKEN
}

interface Token {
  node: JavaNode
  /** The neighbours in one parent that the whitespace before this token separates. */
  left: JavaNode | null
  right: JavaNode | null
  /** The parser had to guess here, so the whitespace may mean something it did not see. */
  uncertain: boolean
}

interface JavaTokens {
  tokens: Token[]
  /** Nodes with something that the parser skipped or missed directly inside. */
  unreadable: Set<JavaNode>
  /** Those and the nodes around them. */
  broken: Set<JavaNode>
  /** Every opening brace has its closing one. */
  balanced: boolean
}

function readTokens(root: JavaNode, source: string): JavaTokens {
  const tokens: Token[] = []
  const unreadable = new Set<JavaNode>()
  const broken = new Set<JavaNode>()
  let balanced = true
  let uncertain = false
  const visit = (node: JavaNode, insideError: boolean): void => {
    const isError = insideError || node.isError
    let previous: JavaNode | null = null
    for (const child of node.children) {
      const gap = tokens.length
      visit(child, isError)
      if (tokens.length > gap && previous) {
        tokens[gap].left = previous
        tokens[gap].right = child
      }
      if (tokens.length > gap) previous = child
      if (child.isError) unreadable.add(node)
      if (child.isError || broken.has(child)) broken.add(node)
    }
    const opens = node.children.some((child) => child.name === '{')
    if (opens && !node.children.some((child) => child.name === '}')) balanced = false
    if (isError) uncertain = true
    // An error node, or the root of a file without code, may hold nothing but whitespace.
    if (node.children.length > 0 || source.slice(node.from, node.to).trim() === '') return
    if (insideError || node.isError) balanced &&= !/^[{}]$/.test(source.slice(node.from, node.to))
    tokens.push({ node, left: null, right: null, uncertain })
    uncertain = isError
  }
  visit(root, false)
  return { tokens, unreadable, broken, balanced }
}

interface TextRange {
  from: number
  to: number
}

interface LiteralText extends TextRange {
  isClosed: boolean
}

/**
 * Strings, characters, text blocks, and block comments in document order. Next
 * to an error, after an escaped text block delimiter, or without an end, the
 * parser reads their text as code. A string without an end stops at the end of
 * its line.
 */
function literalText(source: string): LiteralText[] {
  const ranges: LiteralText[] = []
  const literals = /"""(?:\\[\s\S]|(?!""")[^\\])*(?:"""|\\?$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\/\/[^\n]*|\/\*(?:(?!\*\/)[\s\S])*(?:\*\/)?/g
  for (const match of source.matchAll(literals)) {
    const text = match[0]
    if (text.startsWith('//')) continue
    const end = text.startsWith('/*') ? '*/' : text.startsWith('"""') ? '"""' : text[0]
    const from = match.index
    if (text.length >= 2 * end.length && text.endsWith(end)) {
      ranges.push({ from, to: from + text.length, isClosed: true })
    } else if (end.length > 1) {
      return [...ranges, { from, to: source.length, isClosed: false }]
    } else {
      const lineEnd = source.indexOf('\n', from)
      ranges.push({ from, to: lineEnd < 0 ? source.length : lineEnd, isClosed: false })
    }
  }
  return ranges
}

/** Whether a comment or a string has no end, so that code may be hidden in it. */
export function hasUnterminatedText(source: string): boolean {
  return literalText(source).some((range) => !range.isClosed)
}

/** The braces of every `switch` with `case 1 -> …`, which the parser cannot read. */
function arrowSwitches(tokens: readonly Token[], source: string): TextRange[] {
  const ranges: TextRange[] = []
  const open: Array<{ from: number; first: string; hasArrow: boolean }> = []
  for (const { node } of tokens) {
    const text = source.slice(node.from, node.to)
    const inner = open.at(-1)
    if (text === '{' || text === '(' || text === '[') {
      open.push({ from: node.from, first: '', hasArrow: false })
    } else if (text === '}' || text === ')' || text === ']') {
      const closed = open.pop()
      if (closed?.hasArrow) ranges.push({ from: closed.from, to: node.to })
      if (text === '}' && open.length > 0) open[open.length - 1].first = ''
    } else if (inner && (text === ';' || text === ':')) {
      inner.first = ''
    } else if (inner && source.startsWith('->', node.from)) {
      inner.hasArrow ||= inner.first === 'case' || inner.first === 'default'
    } else if (inner && !inner.first && !node.isComment) {
      inner.first = text
    }
  }
  return ranges
}

function columnsOf(whitespace: string): number {
  return whitespace.replace(/\t/g, ' '.repeat(TAB_COLUMNS)).length
}

function lineBreaksIn(whitespace: string): number {
  return whitespace.split('\n').length - 1
}

/** Columns before the first character on the line of `position`. */
function lineIndentation(source: string, position: number): number {
  const from = source.lastIndexOf('\n', position - 1) + 1
  return columnsOf(/^[ \t]*/.exec(source.slice(from, position))![0])
}

/** Move the later lines of a block comment along with its first one. */
function blockCommentEdits(source: string, comment: JavaNode, column: number): WhitespaceEdit[] {
  const [first, ...rest] = source.slice(comment.from, comment.to).split('\n')
  const lineFrom = source.lastIndexOf('\n', comment.from - 1) + 1
  const shift = column - columnsOf(source.slice(lineFrom, comment.from))
  const hasStars = rest.every((line) => /^\s*(?:\*|$)/.test(line))
  const edits: WhitespaceEdit[] = []
  let from = comment.from + first.length + 1
  for (const line of rest) {
    const whitespace = /^[ \t]*/.exec(line)![0]
    if (whitespace !== line) {
      const columns = hasStars ? column + 1 : Math.max(0, columnsOf(whitespace) + shift)
      const insert = ' '.repeat(columns)
      if (insert !== whitespace) edits.push({ from, to: from + whitespace.length, insert })
    }
    from += line.length + 1
  }
  return edits
}

const CLOSING: ReadonlyMap<string, string> = new Map([['}', '{'], [')', '('], [']', '[']])

/** What may change in the whitespace before a token. */
type Freedom = 'all' | 'indentation' | 'nothing'

export interface JavaFormatOptions {
  /** Whole lines to format, instead of the whole file. */
  range?: TextRange | null
  /**
   * Cursor offset. An edit around it is split there, so that it maps to the
   * same line, and its blank line gets the indentation for new code.
   */
  cursor?: number | null
}

/**
 * Edits that bring the whitespace of a Java file to the standard layout. They
 * replace nothing but whitespace, so no token, comment, or literal can change.
 */
export function javaWhitespaceEdits(
  source: string, tree: Tree, { range = null, cursor = null }: JavaFormatOptions = {},
): WhitespaceEdit[] {
  const syntax = readJavaSyntax(source, tree)
  const root = javaRoot(source, syntax.tree)
  const { tokens, unreadable, broken, balanced } = readTokens(root, source)
  if (tokens.length === 0) return range || source === '' ? [] : [{ from: 0, to: source.length, insert: '' }]

  const literals = literalText(source)
  const switches = arrowSwitches(tokens, source)
  // The space behind an unfinished statement belongs to it as well.
  const unfinished = syntax.unfinished.map(({ from, to }) => ({ from, to: to + 1 }))
  const isInside = (ranges: readonly TextRange[], from: number, to: number): boolean => (
    ranges.some((candidate) => from < candidate.to && to > candidate.from)
  )

  // Decide every line break and space first: indentation depends on which tokens start a line.
  let literal = 0
  const freedom: Freedom[] = tokens.map(({ node }, index) => {
    const from = index === 0 ? 0 : tokens[index - 1].node.to
    while (literal < literals.length && literals[literal].to <= from) literal += 1
    if (literal < literals.length && literals[literal].from < node.from) return 'nothing'
    if (range && (node.from < range.from || node.from > range.to)) return 'nothing'
    return range && from < range.from ? 'indentation' : 'all'
  })
  const gaps = tokens.map(({ node }, index) => source.slice(index === 0 ? 0 : tokens[index - 1].node.to, node.from))
  const breaks = gaps.map(lineBreaksIn)
  for (let index = 1; index < tokens.length; index += 1) {
    const previous = tokens[index - 1].node
    const { node, left, right, uncertain } = tokens[index]
    if (freedom[index] !== 'all' || !left || !right) continue
    const written = breaks[index]
    // Without its closing brace the rest of a file belongs to the wrong block.
    if (!balanced && written > 0) {
      freedom[index] = 'nothing'
      continue
    }
    if (uncertain || isInside(switches, previous.to, node.from) || isInside(unfinished, previous.to, node.from)) {
      freedom[index] = 'indentation'
      continue
    }
    if (previous.isComment || node.isComment) {
      if (written === 0) freedom[index] = 'nothing'
      breaks[index] = Math.min(written, MAX_BLANK_LINES + 1)
      continue
    }
    const rule = separation(left.parent!, left, right, source)
    // A statement the parser cut short may be the first half of the next one, or both may be parts of one.
    const isCut = (): boolean => ((broken.has(left) || broken.has(right)) && !/[;{}]/.test(source[previous.to - 1]))
      || (right.syntax !== null && !syntax.isCertain(right.syntax))
    if (!rule || (rule.lines === 'break' && written === 0 && (!balanced || isCut()))) {
      freedom[index] = 'indentation'
      continue
    }
    const most = (rule.blankLines ?? MAX_BLANK_LINES) + 1
    breaks[index] = rule.lines === 'join' ? 0 : Math.min(Math.max(written, rule.lines === 'break' ? 1 : 0), most)
    const joinsWords = /[\w$]/.test(source[previous.to - 1]) && /[\w$]/.test(source[node.from])
    gaps[index] = rule.space === 1 || joinsWords ? ' ' : ''
  }
  for (const index of blankLineGaps(tokens, breaks)) {
    if (freedom[index] === 'all') breaks[index] = Math.max(breaks[index], 2)
  }

  const indexAt = new Map(tokens.map(({ node }, index) => [node.from, index]))
  const columns: number[] = []
  const lineStarts: number[] = []
  const startsLine = (index: number): boolean => index === 0 || breaks[index] > 0
  const lines: JavaLines = {
    startsLine: (node) => {
      const index = indexAt.get(node.from)
      return index !== undefined && startsLine(index)
    },
    column: (node) => columns[indexAt.get(node.from)!],
  }

  const openBrackets: number[] = []
  /** Position in `openBrackets` of the bracket that `closer` closes, or -1. */
  const openingOf = (closer: string): number => {
    let position = openBrackets.length - 1
    while (position >= 0 && source[tokens[openBrackets[position]].node.from] !== CLOSING.get(closer)) position -= 1
    return position
  }
  /** The column by brackets alone, or further right when the line was written so. */
  const recoveredColumn = (index: number): number => {
    const { node } = tokens[index]
    const text = source.slice(node.from, node.to)
    const opening = CLOSING.has(text) ? openBrackets[openingOf(text)] : openBrackets.at(-1)
    if (opening === undefined) return 0
    const line = lineStarts[opening]
    if (CLOSING.has(text)) return columns[line]
    const step = source[tokens[opening].node.from] === '{' ? INDENT : CONTINUATION
    const written = lineBreaksIn(source.slice(tokens[index - 1].node.to, node.from)) > 0
      ? lineIndentation(source, node.from) - lineIndentation(source, tokens[line].node.from)
      : 0
    return columns[line] + Math.max(step, written)
  }

  /** Whether the construct around `token` has a part that the parser could not read. */
  const isUnreadable = (token: JavaNode): boolean => {
    for (let node = token.parent; node && !isBody(node) && node.name !== 'Program'; node = node.parent) {
      if (unreadable.has(node)) return true
      if (node.from < token.from && lines.startsLine(node)) return false
    }
    return false
  }

  const edits: WhitespaceEdit[] = []
  const replace = (from: number, to: number, insert: string): void => {
    if (source.slice(from, to) !== insert) edits.push({ from, to, insert })
  }
  const replaceGap = (from: number, to: number, insert: string): void => {
    if (cursor === null || cursor <= from || cursor >= to) {
      replace(from, to, insert)
      return
    }
    const row = lineBreaksIn(source.slice(from, cursor))
    const isOwnLine = row > 0 || from === 0 || source[from - 1] === '\n'
    let before = ''
    let indentation = ''
    if (isOwnLine && lineBreaksIn(source.slice(cursor, to)) === 0) {
      before = insert
    } else if (isOwnLine) {
      const isLast = to === source.length
      const blankLines = lineBreaksIn(insert) - (isLast ? 0 : 1)
      before = '\n'.repeat(Math.max(0, Math.min(row, blankLines)))
      if (before && !isLast) indentation = ' '.repeat(javaEmptyLineColumn(root, cursor, lines))
    }
    replace(from, cursor, before + indentation)
    replace(cursor, to, insert.slice(before.length))
  }
  let column = 0
  tokens.forEach(({ node }, index) => {
    const gapFrom = index === 0 ? 0 : tokens[index - 1].node.to
    const atStart = startsLine(index)
    lineStarts.push(atStart ? index : lineStarts[index - 1])
    if (!atStart) {
      column += columnsOf(gaps[index])
    } else if (freedom[index] === 'nothing') {
      column = lineIndentation(source, node.from)
    } else if (node.name === 'LineComment' && source[node.from - 1] === '\n') {
      // Code commented out by a shortcut keeps its marker in the first column.
      column = 0
    } else if (isInside(switches, node.from - 1, node.from) || isUnreadable(node)) {
      column = recoveredColumn(index)
    } else {
      column = javaTokenColumn(node, lines)
    }
    columns.push(column)

    if (freedom[index] !== 'nothing') {
      const from = atStart && freedom[index] === 'indentation' ? source.lastIndexOf('\n', node.from - 1) + 1 : gapFrom
      const lineBreaks = from === gapFrom && index > 0 ? '\n'.repeat(breaks[index]) : ''
      replaceGap(from, node.from, atStart ? lineBreaks + ' '.repeat(column) : gaps[index])
      if (node.name === 'BlockComment' && (!range || node.to <= range.to)) {
        edits.push(...blockCommentEdits(source, node, column))
      }
    }

    const text = source.slice(node.from, node.to)
    if (text === '{' || text === '(' || text === '[') openBrackets.push(index)
    if (CLOSING.has(text) && openingOf(text) >= 0) openBrackets.length = openingOf(text)
    const lastBreak = text.lastIndexOf('\n')
    column = lastBreak < 0 ? column + text.length : text.length - lastBreak - 1
  })

  if (range) {
    const lastLineEnd = range.from + source.slice(range.from, range.to).trimEnd().length
    const isAfterCode = tokens.some(({ node }) => node.to === lastLineEnd)
    if (isAfterCode && !isInside(literals, lastLineEnd, range.to)) {
      const lineEnd = source.slice(0, range.to).indexOf('\n', lastLineEnd)
      replace(lastLineEnd, lineEnd < 0 ? range.to : lineEnd, '')
    }
    return edits
  }
  const end = tokens[tokens.length - 1].node.to
  const isOpen = literals.length > 0 && !literals[literals.length - 1].isClosed
    && literals[literals.length - 1].to === source.length
  if (!isOpen) replaceGap(end, source.length, '\n')
  return edits
}

/** Tokens that a blank line goes in front of. */
function blankLineGaps(tokens: readonly Token[], breaks: readonly number[]): number[] {
  const gaps: number[] = []
  tokens.forEach(({ left, right }, index) => {
    if (!left || !right || !MEMBER_PARENTS.has(left.parent!.name)) return
    const isSpaced = SPACED_MEMBERS.has(left.name) || SPACED_MEMBERS.has(right.name)
    if (!left.isComment) {
      const isEdge = left.name === '{' || left.name === ';' || right.name === '}' || right.name === ';'
      const kindChanges = left.parent!.name === 'Program' && fileSection(left) !== fileSection(right)
      if (kindChanges || (isSpaced && !isEdge)) gaps.push(index)
      return
    }
    if (!SPACED_MEMBERS.has(right.name)) return

    // The comments above a member belong to it, so the blank line goes in front of the first one.
    let first = index - 1
    while (first > 0 && tokens[first - 1].node.isComment && tokens[first - 1].node.parent === left.parent
      && breaks[first] > 0) first -= 1
    if (first === 0) return
    // A comment at the end of a code line belongs to that line.
    if (breaks[first] === 0) first += 1
    const hasBlankLine = breaks.slice(first, index + 1).some((count) => count > 1)
    if (!hasBlankLine && tokens[first - 1].node.name !== '{') gaps.push(first)
  })
  return gaps
}

function fileSection(node: JavaNode): string {
  if (node.isComment) return 'comment'
  return node.name === 'PackageDeclaration' || node.name === 'ImportDeclaration' ? node.name : 'code'
}
