import { isolateHistory } from '@codemirror/commands'
import { forceParsing, getIndentation, IndentContext, indentString } from '@codemirror/language'
import {
  EditorSelection,
  type EditorState,
  type SelectionRange,
  type TransactionSpec,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { javaLanguage } from '../../java-language'
import {
  closersFor,
  javaBlockOwner,
  javaStatementEnd,
  javaStatementStart,
  javaTokenAround,
  scanJava,
  unclosedJavaBraces,
  type JavaScan,
  type JavaToken,
} from '../java-structure'
import { indentationColumn, leadingSpace } from './indentation'

interface LineBreak {
  changes: Array<{ from: number; to?: number; insert: string }>
  /** Cursor offset in the document after the changes. */
  cursor: number
}

/** Text that moves its line when it is typed first on it, besides what the language itself lists. */
export const javaReindentOnInput = javaLanguage.data.of({
  indentOnInput: /^\s*(?:(?:else|catch|finally) |\.)$/,
})

const PARSE_BUDGET_MS = 200
const BRACKET_PAIRS = new Set(['()', '[]', '{}'])

/**
 * Break the line at every cursor. A split string is joined with `+`, a split
 * comment stays a comment, and a `{` without its `}` gets one.
 */
export function insertJavaNewline(view: EditorView): boolean {
  if (view.state.readOnly) return false
  forceParsing(view, view.state.selection.main.to, PARSE_BUDGET_MS)
  view.dispatch({ ...breakLines(view.state), scrollIntoView: true, userEvent: 'input' })
  return true
}

/** Open a line at one position, as Enter would there, in its own undo step. */
export function openJavaLine(view: EditorView, position: number, userEvent: string): void {
  openLines(view, [EditorSelection.cursor(position)], userEvent)
}

/** Open a line below every cursor's line without splitting it. */
export function startNewJavaLine(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const { doc, selection } = view.state
  openLines(view, selection.ranges.map((range) => EditorSelection.cursor(doc.lineAt(range.head).to)), 'input')
  return true
}

/** Open a line above every cursor's line. */
export function startNewJavaLineAbove(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const { doc, selection } = view.state
  if (doc.lineAt(selection.main.head).number === 1) {
    view.dispatch({
      changes: { from: 0, insert: '\n' },
      selection: { anchor: 0 },
      scrollIntoView: true,
      userEvent: 'input',
      annotations: isolateHistory.of('full'),
    })
    return true
  }
  openLines(view, selection.ranges.map((range) => (
    EditorSelection.cursor(Math.max(0, doc.lineAt(range.head).from - 1))
  )), 'input')
  return true
}

function openLines(view: EditorView, cursors: SelectionRange[], userEvent: string): void {
  forceParsing(view, Math.max(...cursors.map((cursor) => cursor.head)), PARSE_BUDGET_MS)
  const { state } = view
  // Merge cursors that end up at the same place, as they would open the same line.
  const selection = EditorSelection.create(cursors
    .filter((cursor, index) => cursors.findIndex((other) => other.head === cursor.head) === index))
  view.dispatch({
    ...breakLines(state.update({ selection }).state),
    scrollIntoView: true,
    userEvent,
    annotations: isolateHistory.of('full'),
  })
}

function breakLines(state: EditorState): TransactionSpec {
  const scan = scanJava(state.doc.toString())
  return state.changeByRange((range) => {
    const { changes, cursor } = lineBreakAt(state, scan, range)
    return { changes, range: EditorSelection.cursor(cursor) }
  })
}

function lineBreakAt(state: EditorState, scan: JavaScan, range: SelectionRange): LineBreak {
  const token = range.empty ? javaTokenAround(scan, range.head) : null
  return (token && breakInToken(state, scan, token, range.head)) ?? breakInCode(state, scan, range)
}

function breakInToken(state: EditorState, scan: JavaScan, token: JavaToken, position: number): LineBreak | null {
  if (token.kind === 'string') return token.closed ? splitString(state, scan, token, position) : null
  if (token.kind === 'lineComment') return splitLineComment(state, scan, token, position)
  if (token.kind === 'blockComment') return breakInBlockComment(state, scan, token, position)
  if (token.kind === 'textBlock') {
    const line = state.doc.lineAt(position)
    return line.from > token.from ? insertion(position, position, `\n${leadingSpace(line.text)}`) : null
  }
  return null
}

function insertion(from: number, to: number, before: string, after = ''): LineBreak {
  return { changes: [{ from, to, insert: before + after }], cursor: from + before.length }
}

const ESCAPE = /\\(?:u+[\da-fA-F]{4}|[0-3]?[0-7]{1,2}|[^])/y

function splitString(state: EditorState, { code }: JavaScan, token: JavaToken, position: number): LineBreak {
  const source = state.doc.sliceString(token.from, token.to)
  let at = 1
  while (token.from + at < position) {
    ESCAPE.lastIndex = at
    at += ESCAPE.exec(source)?.[0].length ?? 1
  }
  // A call on the string has to apply to the joined string.
  const called = /^\s*\./.test(code.slice(token.to))
  const indent = lineIndentation(state, token.from, false)
  const split = insertion(token.from + at, token.from + at, `" +\n${indent}"`)
  return called
    ? {
        changes: [{ from: token.from, insert: '(' }, ...split.changes, { from: token.to, insert: ')' }],
        cursor: split.cursor + 1,
      }
    : split
}

function splitLineComment(
  state: EditorState, { code }: JavaScan, token: JavaToken, position: number,
): LineBreak | null {
  const line = state.doc.lineAt(position)
  const rest = state.doc.sliceString(position, token.to)
  if (!rest.trim() || position < token.from + 2) return null
  // Closers that were pushed into the comment by typing it before them are code.
  if (/^\s*[)\]}]+[;,]?\s*$/.test(rest)) {
    const last = code.slice(0, token.from).trimEnd().length - 1
    const opensBlock = code[last] === '{' && last >= line.from
    const { open } = javaStatementStart(code, opensBlock ? last : token.from)
    const missing = `${opensBlock ? '}' : ''}${closersFor(code, open)}`
    if (missing && rest.trim().replace(/[;,]$/, '') === missing) {
      const freed = state.update({ changes: { from: position, to: token.to, insert: `\n${rest.trim()}` } }).state
      return opensBlock
        ? openBlock(freed, code, last, position, token.to, rest.trim())
        : insertion(position, token.to, `\n${leadingSpace(line.text)}`, rest.trim())
    }
  }
  const prefix = /^\/\/+[ \t]?/.exec(state.doc.sliceString(token.from, token.to))![0]
  const before = state.doc.sliceString(token.from, position)
  return insertion(
    position - (before.length - before.trimEnd().length),
    position + leadingSpace(rest).length,
    `\n${leadingSpace(line.text)}${prefix}`,
  )
}

function breakInBlockComment(
  state: EditorState, scan: JavaScan, token: JavaToken, position: number,
): LineBreak | null {
  const { doc } = state
  const line = doc.lineAt(position)
  const first = line.from <= token.from
  const before = line.text.slice(first ? token.from - line.from : 0, position - line.from)
  const rest = line.text.slice(position - line.from)
  if (first && before.length < 2) return null
  if (!first && !/^[ \t]*\*/.test(before)) {
    return insertion(position, position, `\n${leadingSpace(line.text)}`)
  }
  const indent = first
    ? line.text.slice(0, token.from - line.from).replace(/[^\t]/g, ' ')
    : leadingSpace(line.text).replace(/ $/, '')
  const from = position - (before.length - before.trimEnd().length)
  const text = doc.sliceString(token.from, token.to)
  // An unclosed comment swallows the code after it, up to the end of the next comment.
  if (first && (!token.closed || text.indexOf('/*', 2) >= 0) && !rest.trim()) {
    const tags = /^\/\*\*\s*$/.test(before) ? javaDocTags(doc.toString(), token.from) : []
    return insertion(from, line.to, `\n${indent} * `, `${tags.map((tag) => `\n${indent} * ${tag}`).join('')}\n${indent} */`)
  }
  const closesHere = rest.trim() === '*/'
  return insertion(from, position + leadingSpace(rest).length, `\n${indent} * `, closesHere ? `\n${indent} ` : '')
}

/** List the tags documenting the method declared after a just opened JavaDoc comment. */
function javaDocTags(source: string, opening: number): string[] {
  const { code } = scanJava(`${source.slice(0, opening)}   ${source.slice(opening + 3)}`)
  const from = opening + code.slice(opening).search(/\S/)
  if (from < opening) return []
  const header = code.slice(from, javaStatementEnd(code, from, [], from).to)
  const body = javaLanguage.parser.parse(`class X {${header} {}}`).topNode.firstChild?.getChild('ClassBody')
  const method = body?.getChild('MethodDeclaration') ?? body?.getChild('ConstructorDeclaration')
  if (!method) return []
  const text = (from: number, to: number): string => `class X {${header}`.slice(from, to)
  const list = method.getChild('FormalParameters')
  const parameters = [...(list?.getChildren('FormalParameter') ?? []), ...(list?.getChildren('SpreadParameter') ?? [])]
    .map((parameter) => (parameter.getChild('VariableDeclarator') ?? parameter).getChild('Definition'))
    .filter((name) => name !== null)
    .map((name) => `@param ${text(name.from, name.to)}`)
  const thrown = (method.getChild('Throws')?.getChildren('Type') ?? [])
    .map((type) => `@throws ${text(type.from, type.to)}`)
  const returns = method.name === 'MethodDeclaration' && !method.getChild('void')
  return [...parameters, ...(returns ? ['@return'] : []), ...thrown]
}

/** The indentation of a line that starts with the code at a position. */
function lineIndentation(state: EditorState, position: number, betweenBrackets: boolean): string {
  const context = new IndentContext(state, { simulateBreak: position, simulateDoubleBreak: betweenBrackets })
  const line = state.doc.lineAt(position)
  return indentString(state, getIndentation(context, position)
    ?? indentationColumn(state, line.text))
}

function breakInCode(state: EditorState, { code }: JavaScan, range: SelectionRange): LineBreak {
  const { doc } = state
  const line = doc.lineAt(range.from)
  const lastLine = doc.lineAt(range.to)
  const before = line.text.slice(0, range.from - line.from).trimEnd()
  const rest = lastLine.text.slice(range.to - lastLine.from)
  const to = range.to + leadingSpace(rest).length
  const open = line.from + before.length - 1
  if (range.empty && code[open] === '{' && before && !/^\s*}/.test(rest) && unclosedJavaBraces(code) > 0) {
    return openBlock(state, code, open, range.from, lastLine.to, rest.trim(), true)
  }
  if (range.empty && before && BRACKET_PAIRS.has(code[open] + (code[to] ?? ''))) {
    const closerIndent = leadingSpace(doc.lineAt(javaBlockOwner(code, open)).text)
    return insertion(open + 1, to, `\n${lineIndentation(state, range.from, true)}`, `\n${closerIndent}`)
  }
  // After `,` or an operator the new line is for what is still missing there, not for the closer behind the cursor.
  const context = /^\s*[)\]}]/.test(rest) && /(?:,|->|[^+]\+|[^-]-|[=*/%&|^<?:])$/.test(before)
    ? state.update({ changes: { from: range.from, to: range.to, insert: '$' } }).state
    : state
  // A blank line loses its spaces, and so does the end of a split line, but above code they are where to type.
  const from = before || !rest.trim() ? line.from + before.length : range.from
  return insertion(from, to, `\n${lineIndentation(context, range.from, false)}`)
}

/** Put the rest of a line into the block its `{` opens, or after the block when it only closes brackets. */
function openBlock(
  state: EditorState, code: string, open: number, position: number, to: number, rest: string, addBrace = false,
): LineBreak {
  const { doc } = state
  const closerIndent = leadingSpace(doc.lineAt(javaBlockOwner(code, open)).text)
  const from = position - /[ \t]*$/.exec(doc.sliceString(open, position))![0].length
  const body = `\n${lineIndentation(state, position, true)}`
  const brace = addBrace ? '}' : ''
  return !rest || /^[)\]};,]/.test(rest)
    ? insertion(from, to, body, `\n${closerIndent}${brace}${rest}`)
    : insertion(from, to, body, `${rest}\n${closerIndent}${brace}`)
}
