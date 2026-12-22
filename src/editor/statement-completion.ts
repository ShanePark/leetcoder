import { javaLanguage } from '../java-language'
import {
  getIndentation,
  indentString,
  indentUnit,
  syntaxTree,
} from '@codemirror/language'
import { isolateHistory } from '@codemirror/commands'
import { countColumn, EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { maskJavaCommentsAndLiterals } from '../completions/source'
import { createJavaTypeModel, type JavaTypeModel } from '../java-types'
import { openJavaLine } from './editing/enter'
import {
  closersFor,
  closingJavaBrace,
  continuesJavaBlock,
  enclosingJavaBrace,
  javaBraceAt,
  javaStatementEnd,
  javaStatementStart,
  javaTokenAround,
  scanJava,
  type JavaStatementEnd,
  type JavaStatementStart,
} from './java-structure'
import { javaTypeModel } from './type-model'

/** A source line represented with offsets into the original document. */
export interface SourceLine {
  from: number
  to: number
  text: string
}

/** Return the source line containing a document position. */
export function lineAt(source: string, position: number): SourceLine {
  const bounded = Math.max(0, Math.min(position, source.length))
  let from = bounded
  while (from > 0 && source[from - 1] !== '\n' && source[from - 1] !== '\r') {
    from -= 1
  }
  let to = bounded
  while (to < source.length && source[to] !== '\n' && source[to] !== '\r') {
    to += 1
  }
  return { from, to, text: source.slice(from, to) }
}

/** Preserve the line-ending convention used by a source fragment. */
export function lineBreakFor(source: string, line?: SourceLine): string {
  if (line) {
    const following = /^(?:\r\n|\r|\n)/.exec(source.slice(line.to))
    if (following) {
      return following[0]
    }
    const preceding = source.slice(Math.max(0, line.from - 2), line.from)
    if (preceding.endsWith('\r\n')) {
      return '\r\n'
    }
    if (preceding.endsWith('\r')) {
      return '\r'
    }
    if (preceding.endsWith('\n')) {
      return '\n'
    }
  }
  const match = /\r\n|\r|\n/.exec(source)
  return match?.[0] ?? '\n'
}

/** Return whether a source position is inside a Java comment or string. */
export function isInsideCommentOrString(source: string, position: number): boolean {
  return javaTokenAround(scanJava(source), position) !== null
}

type JavaSyntaxNode = ReturnType<typeof syntaxTree>['topNode']

function hasJavaSyntaxError(node: JavaSyntaxNode): boolean {
  if (node.type.isError) {
    return true
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (hasJavaSyntaxError(child)) {
      return true
    }
  }
  return false
}

export interface JavaStatementCompletion {
  /** Position at which completion text is inserted, before trailing spaces/comments. */
  semicolonFrom: number
  /** The missing `;`, or the missing `:` or ` ->` of a switch label. */
  semicolon: string
  /** Closing parentheses/brackets needed to make the statement syntactically complete. */
  closing: string
  /** Cursor position after completion, inside a newly opened block when present. */
  cursor: number
  /** The missing closing quote. */
  quote?: { from: number; insert: string }
  /** Expands the trailing identifier when it uniquely prefixes one visible symbol. */
  identifier?: { from: number; to: number; insert: string }
  /** Replaces the header's trailing text with a new empty block. */
  block?: { from: number; to: number; insert: string }
  /** Nothing is missing: where to open a new line instead. */
  newLine?: number
}

const BODY_NODES = new Set([
  'Block', 'ConstructorBody', 'SwitchBlock', 'ClassBody', 'InterfaceBody', 'EnumBody', 'AnnotationTypeBody',
])
const EMPTY_HEADER = /\b(if|while|for|switch|catch)\s*(?:\(\s*\))?$/
const HEADER_FILLER: Record<string, string> = { for: ';;', catch: 'E e' }

/** Parse code that has to be exactly one statement, or one member of a type, without errors. */
function parseSingleNode(text: string, member: boolean): JavaSyntaxNode | null {
  const tree = javaLanguage.parser.parse(member ? `${MEMBER_PREFIX}${text}}` : text)
  if (hasJavaSyntaxError(tree.topNode)) return null
  const container = member ? tree.topNode.firstChild?.getChild('ClassBody') : tree.topNode
  const first = (member ? container?.firstChild?.nextSibling : container?.firstChild) ?? null
  const next = first?.nextSibling
  return next && next.name !== '}' ? null : first
}

const MEMBER_PREFIX = 'class X {'

/**
 * Prepare a statement's masked code for the parser: contents of inner bodies do
 * not matter for its shape, and neither does syntax the grammar does not know.
 */
function statementShape(code: string, from: number, to: number): string {
  let text = ''
  let index = from
  for (let open = code.indexOf('{', from); open >= 0 && open < to; open = code.indexOf('{', index)) {
    const brace = javaBraceAt(code, open)
    const close = brace.holds === 'values' ? open : closingJavaBrace(code, open)
    if (close < 0 || close >= to) break
    text += code.slice(index, open + 1)
    if (close > open) text += `${code.slice(open + 1, close).replace(/[^\r\n]/g, ' ')}}`
    if (brace.holds === 'cases' && brace.expression) {
      const keyword = text.lastIndexOf('switch')
      text = text.slice(0, keyword) + '$'.repeat(text.length - keyword)
    }
    index = close + 1
  }
  text += code.slice(index, to)
  return text
    .replace(/^(\s*)yield(?=\s+[^\s=])/, '$1throw')
    .replace(/(\binstanceof\s+(?:final\s+)?[\w$.]+(?:<[^()]*?>)?\s+)([A-Za-z_$][\w$]*)/g, (_, type: string, name: string) => (
      type.replace('final', '     ') + ' '.repeat(name.length)
    ))
}

interface JavaBodyOwner {
  /** Offset of the keyword or declaration whose line the closing brace aligns with. */
  from: number
  node: JavaSyntaxNode
}

/** Return what owns the body that starts at the end of `header`, when the header is complete. */
function bodyOwnerAfter(header: string, member: boolean): JavaBodyOwner | null {
  const lead = header === 'else' ? 'if($);' : ''
  const tail = /\bdo$/.test(header) ? ' {} while ($);' : ' {}'
  const node = parseSingleNode(`${lead}${header}${tail}`, member)
  if (!node) return null
  const shift = member ? MEMBER_PREFIX.length : lead.length
  let root = node
  while (root.parent) root = root.parent
  let body: JavaSyntaxNode | null = root.resolveInner(shift + header.length + 2, -1)
  if (!BODY_NODES.has(body.name)) body = body.parent
  if (!body || !BODY_NODES.has(body.name) || body.from !== shift + header.length + 1) return null
  const owner = body.parent
  if (!owner || ['ObjectCreationExpression', 'LambdaExpression', 'LabeledStatement'].includes(owner.name)) return null
  const keyword = body.prevSibling?.name === 'else' ? body.prevSibling : owner
  return { from: keyword.from - shift, node: owner }
}

/** Return the one visible symbol name that a trailing, undeclared identifier abbreviates. */
function expandTrailingIdentifier(
  { source, position, types }: CompletionRequest,
  statement: string,
  statementFrom: number,
  parsed: string,
): JavaStatementCompletion['identifier'] | null {
  if (position !== statementFrom + statement.length) {
    return null
  }
  const prefix = /[A-Za-z_$][\w$]*$/.exec(statement)?.[0]
  if (!prefix) {
    return null
  }
  // The parse rejects keywords, declared names, labels, types, and members
  // after `.` or `::`, leaving only bare expression identifiers.
  const node = javaLanguage.parser.parse(parsed).resolveInner(statement.length, -1)
  if (node.name !== 'Identifier' || node.from !== statement.length - prefix.length
    || node.parent?.name === 'FieldAccess' || node.parent?.name === 'MethodReference') {
    return null
  }
  const masked = maskJavaCommentsAndLiterals(source)
  // A name used anywhere else is known to exist even when its declaration is not found here.
  const uses = masked.matchAll(new RegExp(`(?<![\\w$.]|\\.\\s)${prefix.replaceAll('$', '\\$')}(?![\\w$])`, 'g'))
  if ([...uses].some((use) => use.index !== position - prefix.length)) return null
  const visible = types().visibleVariables(position)
  const matches = [...new Set(visible.map(({ name }) => name))].filter((name) => name.startsWith(prefix))
  return matches.length === 1
    ? { from: position - prefix.length, to: position, insert: matches[0] }
    : null
}

/** Plan the minimal syntax completion for the current Java statement. `types` returns the type model of `source`. */
export function planJavaStatementCompletion(
  source: string,
  position: number,
  indentationUnit = '    ',
  types = (): JavaTypeModel => createJavaTypeModel(source),
): JavaStatementCompletion | null {
  const scan = scanJava(source)
  const line = lineAt(source, position)
  const around = javaTokenAround(scan, position)
  if (around && around.kind !== 'string' && around.kind !== 'character') return null
  const open = scan.tokens.find((token) => !token.closed && token.from >= line.from && token.to <= line.to)
  if (!open) return planCompletionIn({ source, code: scan.code, position, indentationUnit, types })

  const beforeClosers = position > open.from && /^[\])};,\s]*$/.test(source.slice(position, line.to))
  const at = beforeClosers ? position : open.from + source.slice(open.from, open.to).trimEnd().length
  const quote = { from: at, insert: source[open.from] }
  const repaired = source.slice(0, at) + quote.insert + source.slice(at)
  const repairedScan = scanJava(repaired)
  if (repairedScan.tokens.some((token) => token.from === open.from && !token.closed)) return null
  const plan = planCompletionIn({
    source: repaired,
    code: repairedScan.code,
    position,
    indentationUnit,
    types: () => createJavaTypeModel(repaired),
  })
  if (!plan) return null
  // The planned offsets count the new quote; edits need offsets in the document without it.
  const original = (offset: number): number => offset > at ? offset - 1 : offset
  return {
    ...plan,
    quote,
    semicolonFrom: original(plan.semicolonFrom),
    ...(plan.newLine === undefined ? {} : { newLine: undefined, cursor: plan.newLine }),
    ...(plan.block
      ? { block: { ...plan.block, from: original(plan.block.from), to: original(plan.block.to) } }
      : {}),
  }
}

interface CompletionRequest {
  source: string
  /** The source as masked by `scanJava`. */
  code: string
  position: number
  indentationUnit: string
  types: () => JavaTypeModel
}

function planCompletionIn(request: CompletionRequest): JavaStatementCompletion | null {
  const { source, code, position } = request
  const line = lineAt(source, position)
  const lineCode = code.slice(line.from, line.to)
  if (!lineCode.trim()) return null
  const lineStart = line.from + lineCode.search(/\S/)
  let caret = Math.max(lineStart + 1, Math.min(position, line.from + lineCode.trimEnd().length))
  const skipSpaces = (): void => {
    while (caret > lineStart + 1 && /\s/.test(code[caret - 1])) caret -= 1
  }
  skipSpaces()
  if (code[caret - 1] === ';') {
    caret -= 1
    skipSpaces()
  }
  if (code[caret - 1] === '{' && javaBraceAt(code, caret - 1).holds !== 'values') return newLineAt(caret)
  // An earlier line without its `;` or bracket must not stop this line from being completed.
  for (const limit of [0, lineStart]) {
    const start = javaStatementStart(code, caret, limit)
    for (const singleLine of [false, true]) {
      const plan = planStatement(request, caret, start, singleLine)
      if (plan) return plan
    }
  }
  return null
}

function newLineAt(position: number): JavaStatementCompletion {
  return { semicolonFrom: position, semicolon: '', closing: '', cursor: position, newLine: position }
}

/** The line end after a finished statement, or the statement's end when more code follows it. */
function newLineAfter({ source, code }: CompletionRequest, end: number): JavaStatementCompletion {
  const line = lineAt(source, end)
  return newLineAt(code.slice(end, line.to).trim() ? end : line.to)
}

function planStatement(
  request: CompletionRequest,
  caret: number,
  start: JavaStatementStart,
  singleLine: boolean,
): JavaStatementCompletion | null {
  const { source, code, position } = request
  let from = start.from + (/\S/.exec(code.slice(start.from))?.index ?? 0)
  if (from >= caret && code[from] !== ';') return null

  const label = /^(?:(?:case\b(?:[^:;{}]|::)*?|default\s*)(?::(?!:)|->)\s*)+/.exec(code.slice(from))?.[0]
  if (label && from + label.trimEnd().length <= caret) {
    from += label.length
    if (from >= caret && !label.trimEnd().endsWith('->')) return newLineAfter(request, from - label.length + label.trimEnd().length)
  }

  // A branch without braces is a statement of its own.
  const otherwise = /^else\s+(?=[^\s{])/.exec(code.slice(from, caret))?.[0]
  if (otherwise) from += otherwise.length

  const beforeBlockEnd = code[caret - 1] === '}' ? enclosingJavaBrace(code, caret - 1) : -1
  if (beforeBlockEnd >= from && !javaBraceAt(code, beforeBlockEnd).expression) {
    const after = code.slice(caret)
    if (/^\s*;/.test(after)) return newLineAfter(request, caret + after.indexOf(';') + 1)
    if (!/^\s*while\b/.test(after) || !continuesJavaBlock(code, beforeBlockEnd, after)) {
      return continuesJavaBlock(code, beforeBlockEnd, after) ? null : newLineAfter(request, caret)
    }
  }

  const end = javaStatementEnd(code, caret, start.open, from, singleLine)
  const { to } = end
  const closing = closersFor(code, end.open)
  if (end.stop === 'semicolon' && !closing) return newLineAfter(request, end.at + 1)

  const container = enclosingJavaBrace(code, from)
  const member = container >= 0 ? javaBraceAt(code, container).holds === 'members' : false
  const text = statementShape(code, from, to)
  if (end.stop !== 'semicolon') {
    const plan = planLabel(request, text, from, to, container)
      ?? planHeader(request, text, from, end, closing, member || /^(?:\w+\s+)*record\s+\w/.test(text))
      ?? planExpressionBody(request, text, from, caret, to, closing, member)
    if (plan) return plan
  } else if (/^[)\]}]/.test(code.slice(end.at + 1).trimStart()) && !lineBreakBetween(code, end.at)) {
    return null
  }

  if (end.stop === 'none' && !closing && parseSingleNode(text, member)) return newLineAfter(request, to)
  const complete = `${text}${closing};`
  const node = parseSingleNode(complete, member)
  if (!node || /^(?:@|;)/.test(complete)) return null
  const identifier = expandTrailingIdentifier(request, source.slice(from, to), from, complete)
  const growth = identifier ? identifier.insert.length - (identifier.to - identifier.from) : 0
  const semicolon = end.stop === 'semicolon' ? '' : ';'
  return {
    semicolonFrom: to,
    semicolon,
    closing,
    cursor: growth + closing.length + (semicolon ? to + 1 : end.at + 1),
    ...(identifier ? { identifier } : {}),
  }
}

/** Whether only a line end separates the offset after `at` from the next code. */
function lineBreakBetween(code: string, at: number): boolean {
  return /^[ \t]*[\r\n]/.test(code.slice(at + 1))
}

/** Complete `case X` and `default` the way the labels beside it are written. */
function planLabel(
  { code }: CompletionRequest, text: string, from: number, to: number, container: number,
): JavaStatementCompletion | null {
  if (!/^(?:case\s[^:;{}]*|default)$/.test(text) || container < 0 || javaBraceAt(code, container).holds !== 'cases') return null
  const siblings = code.slice(container, from) + code.slice(to)
  const semicolon = /\b(?:case\b[^:;{}]*?|default\s*)->/.test(siblings) ? ' ->' : ':'
  return { semicolonFrom: to, semicolon, closing: '', cursor: to + semicolon.length }
}

/** Open the missing body of a control statement, method, or type, or go to its existing one. */
function planHeader(
  request: CompletionRequest,
  text: string,
  from: number,
  end: JavaStatementEnd,
  closing: string,
  member: boolean,
): JavaStatementCompletion | null {
  const { source, code, position, indentationUnit } = request
  const { to } = end
  const written = `${text}${closing}`
  const empty = EMPTY_HEADER.exec(written)
  const header = empty
    ? `${written.slice(0, empty.index)}${empty[1]} (${HEADER_FILLER[empty[1]] ?? '$'})`
    : written
  const owner = bodyOwnerAfter(header, member)
  if (!owner) return empty?.[1] === 'while' ? planDoCondition(text, from, to, closing, header) : null
  const hasParentheses = empty !== null && written.endsWith(')')
  const inParentheses = from + text.lastIndexOf('(') + 1
  if (owner.node.name === 'MethodDeclaration' && isBodiless(code, text, from)) {
    return end.stop === 'body' ? null
      : { semicolonFrom: to, semicolon: ';', closing, cursor: to + closing.length + 1 }
  }
  if (end.stop === 'body') {
    if (hasParentheses) return { semicolonFrom: to, semicolon: '', closing, cursor: inParentheses }
    if (closing) return { semicolonFrom: to, semicolon: '', closing, cursor: to + closing.length }
    return newLineInBody(request, end.at)
  }

  const headerLine = lineAt(source, from + Math.min(owner.from, text.length - 1))
  const indent = /^[\t ]*/.exec(headerLine.text)![0]
  const line = lineAt(source, to)
  if (!member && !empty) {
    // An indented next line is the body; a sibling at the header's indent stays outside the new block.
    const body = indentedBodyAfter(source, code, line.to, indent)
    if (body >= 0) {
      if (closing) return { semicolonFrom: to, semicolon: '', closing, cursor: to + closing.length }
      const bodyEnd = endOfStatement(source, code, body)
      return bodyEnd < 0 ? null : newLineAfter(request, bodyEnd)
    }
  }

  const lineBreak = lineBreakFor(source, line)
  const trailing = code.slice(to, line.to).trim() ? '' : source.slice(to, line.to).trimEnd()
  const parentheses = empty ? hasParentheses ? closing : ' ()' : closing
  const tail = /\bdo$/.test(text) ? ' while ();' : ''
  const opening = `${parentheses} {${trailing}${lineBreak}`
  const identifier = empty ? null
    : expandTrailingIdentifier(request, source.slice(from, to), from, `${text}${closing};`)
  const growth = identifier ? identifier.insert.length - (identifier.to - identifier.from) : 0
  return {
    semicolonFrom: to,
    semicolon: '',
    closing,
    cursor: empty
      ? hasParentheses ? inParentheses : to + ' ('.length
      : to + opening.length + indent.length + indentationUnit.length + growth,
    block: {
      from: to,
      to: code.slice(to, line.to).trim() ? to : line.to,
      insert: empty
        ? `${opening}${indent}}`
        : `${opening}${indent}${indentationUnit}${lineBreak}${indent}}${tail}`,
    },
    ...(identifier ? { identifier } : {}),
  }
}

/** Add the parentheses and `;` after a `do` block's `while`. */
function planDoCondition(
  text: string, from: number, to: number, closing: string, header: string,
): JavaStatementCompletion | null {
  if (parseSingleNode(`${header};`, false)?.name !== 'DoStatement') return null
  const written = /\($/.test(text.trimEnd()) || text.endsWith(')')
  return {
    semicolonFrom: to,
    semicolon: written ? ';' : ' ();',
    closing,
    cursor: written ? from + text.lastIndexOf('(') + 1 : to + ' ('.length,
  }
}

/** Give a lambda or a switch expression whose header ends before the cursor an empty body. */
function planExpressionBody(
  { source, indentationUnit }: CompletionRequest,
  text: string,
  from: number,
  caret: number,
  to: number,
  closing: string,
  member: boolean,
): JavaStatementCompletion | null {
  const before = text.slice(0, caret - from)
  const after = text.slice(caret - from)
  // The grammar reads no switch expression, so any value stands in for it.
  const complete = before.endsWith('->') ? `${before} {}`
    : before.replace(/([=(,?:]\s*|->\s*|\breturn\s+|^throw\s+)switch\s*\([^{};]*\)$/, '$1$$')
  if (complete === before || /[^\s)\]}]/.test(after)
    || !parseSingleNode(`${complete}${after}${closing};`, member)) return null
  const line = lineAt(source, caret)
  const indent = /^[\t ]*/.exec(line.text)![0]
  const lineBreak = lineBreakFor(source, line)
  const opening = ` {${lineBreak}${indent}${indentationUnit}`
  return {
    semicolonFrom: to,
    semicolon: '',
    closing: '',
    cursor: caret + opening.length,
    block: { from: caret, to, insert: `${opening}${lineBreak}${indent}}${after.trim()}${closing};` },
  }
}

/** Whether a method ends with `;`: abstract and native ones, and most in an interface. */
function isBodiless(code: string, text: string, from: number): boolean {
  if (/\b(?:abstract|native)\b/.test(text)) return true
  const container = enclosingJavaBrace(code, from)
  const declaration = code.slice(0, container).split(/[;{}]/).at(-1)!
  return /\binterface\s/.test(declaration) && !/\b(?:default|static|private)\b/.test(text)
}

function newLineInBody(request: CompletionRequest, open: number): JavaStatementCompletion | null {
  const { source, code } = request
  const line = lineAt(source, open)
  const close = closingJavaBrace(code, open)
  if (close === open + 1) return newLineAt(close)
  if (!code.slice(open + 1, line.to).trim()) {
    const next = lineAt(source, line.to + lineBreakFor(source, line).length)
    return newLineAt(next.from > line.to && next.to < source.length && !next.text.trim() ? next.from : line.to)
  }
  if (close < 0 || close > line.to || continuesJavaBlock(code, open, code.slice(close + 1))) return null
  return newLineAfter(request, close + 1)
}

/** Return the start of a statement indented under the header line before `lineEnd`, or -1. */
function indentedBodyAfter(source: string, code: string, lineEnd: number, indent: string): number {
  const offset = code.slice(lineEnd).search(/\S/)
  if (offset < 0) return -1
  const body = lineEnd + offset
  if (/^(?:\}|(?:else|case|default|catch|finally)\b)/.test(code.slice(body, body + 10))) return -1
  const bodyIndent = /^[\t ]*/.exec(lineAt(source, body).text)![0]
  return countColumn(bodyIndent, 4) > countColumn(indent, 4) ? body : -1
}

/** Return the end of the statement at an offset, including the body after its header, or -1. */
function endOfStatement(source: string, code: string, from: number): number {
  const end = javaStatementEnd(code, from, [], from)
  if (end.stop === 'semicolon') return end.open.length === 0 ? end.at + 1 : -1
  if (end.stop === 'body') {
    const close = closingJavaBrace(code, end.at)
    if (close < 0) return -1
    const keyword = continuesJavaBlock(code, end.at, code.slice(close + 1))
      ? /^\s*\w+/.exec(code.slice(close + 1))![0] : null
    return keyword === null ? close + 1 : endOfStatement(source, code, close + 1 + keyword.length)
  }
  const line = lineAt(source, end.to)
  const body = indentedBodyAfter(source, code, line.to, /^[\t ]*/.exec(lineAt(source, from).text)![0])
  return body < 0 ? end.to : endOfStatement(source, code, body)
}

/**
 * Complete the current Java statement: add what its syntax lacks, open a missing
 * body, or open a new line when nothing is missing.
 */
export function completeJavaStatement(view: EditorView): boolean {
  const { state } = view
  const selection = state.selection.main
  if (state.selection.ranges.length !== 1 || state.readOnly) {
    return false
  }
  const plan = planJavaStatementCompletion(
    state.doc.toString(), selection.head, state.facet(indentUnit), () => javaTypeModel(state),
  )
  if (!plan) {
    return false
  }
  if (plan.newLine !== undefined) {
    const line = state.doc.lineAt(plan.newLine)
    // The first line of a body may be blank already.
    if (line.text.trim() === '') {
      const columns = getIndentation(state, line.from)
      const insert = columns === null ? line.text : indentString(state, columns)
      view.dispatch({
        ...(insert === line.text ? {} : { changes: { from: line.from, to: line.to, insert } }),
        selection: { anchor: line.from + insert.length },
        scrollIntoView: true,
        userEvent: 'input.completeStatement',
        annotations: isolateHistory.of('full'),
      })
      return true
    }
    openJavaLine(view, plan.newLine, 'input.completeStatement')
    return true
  }
  const insert = plan.block ? '' : `${plan.closing}${plan.semicolon}`
  const changes = [
    ...(plan.quote ? [plan.quote] : []),
    ...(plan.block ? [plan.block] : []),
    ...(plan.identifier ? [plan.identifier] : []),
    ...(insert ? [{ from: plan.semicolonFrom, insert }] : []),
  ]
  view.dispatch({
    ...(changes.length > 0 ? { changes } : {}),
    selection: { anchor: plan.cursor },
    scrollIntoView: true,
    userEvent: 'input.completeStatement',
    annotations: isolateHistory.of('full'),
  })
  return true
}

/** Move every cursor to its physical line end, correcting blank-line indent when known. */
export function moveToJavaLineEnd(view: EditorView): boolean {
  const { state } = view
  const changes: Array<{ from: number; to: number; insert: string }> = []
  const lines = new Set<number>()
  for (const range of state.selection.ranges) {
    const line = state.doc.lineAt(range.head)
    if (line.text.trim() !== '' || lines.has(line.number)) {
      continue
    }
    lines.add(line.number)
    const columns = getIndentation(state, line.from)
    if (columns === null) {
      continue
    }
    const indent = indentString(state, columns)
    if (indent !== line.text) {
      changes.push({ from: line.from, to: line.to, insert: indent })
    }
  }
  if (changes.length > 0) {
    view.dispatch({ changes, userEvent: 'input.indent' })
  }
  const selection = EditorSelection.create(
    view.state.selection.ranges.map((range) => (
      EditorSelection.cursor(view.state.doc.lineAt(range.head).to)
    )),
  )
  view.dispatch({ selection })
  return true
}
