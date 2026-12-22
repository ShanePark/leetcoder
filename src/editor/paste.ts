import { isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, indentString, syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState, type SelectionRange, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ClipboardBridge } from '../clipboard'
import { formatJavaDocClipboard, recallCopy } from './editing'
import { indentationColumn, indentJavaLines, leadingSpace, properColumn, shiftJavaLines } from './editing/indentation'
import { javaTokenAround, scanJava, type JavaScan, type JavaToken } from './java-structure'

/** Text goes into a string unescaped when this runs out, so it is long. */
const PARSE_BUDGET_MS = 1000

interface StringContentRange {
  from: number
  to: number
}

interface JavaUnicodeEscape {
  end: number
  value: number
}

function javaUnicodeEscapeAt(source: string, slashEnd: number, contentTo: number): JavaUnicodeEscape | null {
  if (source[slashEnd] !== 'u') return null
  let digitsStart = slashEnd + 1
  while (digitsStart < contentTo && source[digitsStart] === 'u') digitsStart += 1
  const digits = source.slice(digitsStart, digitsStart + 4)
  if (!/^[\da-fA-F]{4}$/.test(digits)) return null
  return { end: digitsStart + 4, value: Number.parseInt(digits, 16) }
}

// Java processes Unicode escapes before tokenization, so these values can
// make the parser's raw-source string boundaries unreliable.
function hasContextChangingUnicodeEscape(source: string, contentFrom: number, contentTo: number): boolean {
  for (let index = contentFrom; index < contentTo;) {
    if (source[index] !== '\\') {
      index += 1
      continue
    }

    let slashEnd = index + 1
    while (slashEnd < contentTo && source[slashEnd] === '\\') slashEnd += 1
    if ((slashEnd - index) % 2 === 1) {
      const escape = javaUnicodeEscapeAt(source, slashEnd, contentTo)
      if (escape && [0x000a, 0x000d, 0x0022, 0x005c].includes(escape.value)) return true
    }
    index = slashEnd
  }
  return false
}

function stringContentForRange(
  source: string,
  tree: ReturnType<typeof syntaxTree>,
  range: { from: number; to: number },
): StringContentRange | null {
  const node = tree.resolveInner(range.from, 1)
  if (node.name !== 'StringLiteral'
    || source[node.from] !== '"'
    || source[node.to - 1] !== '"') {
    return null
  }

  const content = { from: node.from + 1, to: node.to - 1 }
  if (hasContextChangingUnicodeEscape(source, content.from, content.to)
    || range.from < content.from || range.to > content.to
    || splitsJavaEscape(source, content.from, content.to, range.from)
    || splitsJavaEscape(source, content.from, content.to, range.to)) {
    return null
  }

  return content
}

/** Return whether a position would split a Java escape already in the source. */
function splitsJavaEscape(source: string, contentFrom: number, contentTo: number, position: number): boolean {
  let precedingBackslashes = 0
  for (let index = position - 1; index >= contentFrom && source[index] === '\\'; index -= 1) {
    precedingBackslashes += 1
  }
  if (precedingBackslashes % 2 === 1) {
    return true
  }

  for (let index = contentFrom; index < contentTo;) {
    if (source[index] !== '\\') {
      index += 1
      continue
    }

    let slashEnd = index + 1
    while (slashEnd < contentTo && source[slashEnd] === '\\') slashEnd += 1
    const slashCount = slashEnd - index
    if (slashCount % 2 === 1) {
      const escapeStart = slashEnd - 1
      const next = source[slashEnd]
      if (next === 'u') {
        const escape = javaUnicodeEscapeAt(source, slashEnd, contentTo)
        if (escape && escapeStart < position && position < escape.end) return true
        if (escape?.value === 0x005c && position === escape.end) return true
      } else if (next >= '0' && next <= '7') {
        const maxDigits = next <= '3' ? 3 : 2
        let escapeEnd = slashEnd + 1
        while (escapeEnd < contentTo && escapeEnd < slashEnd + maxDigits
          && source[escapeEnd] >= '0' && source[escapeEnd] <= '7') {
          escapeEnd += 1
        }
        if (escapeStart < position && position < escapeEnd) return true
      }
    }
    index = slashEnd
  }

  return false
}

/** Escape clipboard characters so they remain the same value inside a Java string literal. */
export function escapeJavaStringContent(text: string): string {
  const escaped: string[] = []
  for (const character of text) {
    switch (character) {
      case '"': escaped.push('\\"'); break
      case '\\': escaped.push('\\\\'); break
      case '\b': escaped.push('\\b'); break
      case '\t': escaped.push('\\t'); break
      case '\n': escaped.push('\\n'); break
      case '\f': escaped.push('\\f'); break
      case '\r': escaped.push('\\r'); break
      default: {
        const codePoint = character.codePointAt(0) ?? 0
        if (codePoint < 0x20 || codePoint === 0x7f) {
          escaped.push(`\\${codePoint.toString(8).padStart(3, '0')}`)
        } else {
          escaped.push(character)
        }
      }
    }
  }
  return escaped.join('')
}

/** Whether every selection stays inside ordinary string content. */
function pastesIntoStrings(state: EditorState): boolean {
  const { ranges } = state.selection
  const tree = ensureSyntaxTree(state, Math.max(...ranges.map((range) => range.to)), PARSE_BUDGET_MS)
  const source = state.doc.toString()
  return tree !== null && ranges.every((range) => stringContentForRange(source, tree, range))
}

/** Escape a paste only when every selection stays inside ordinary string content. */
export function escapeJavaStringPaste(text: string, state: EditorState): string | null {
  return pastesIntoStrings(state) ? escapeJavaStringContent(text) : null
}

interface PastedText {
  from: number
  insert: string
}

/** Paste into a string: every pasted line gets a string of its own. */
function pasteIntoString(state: EditorState, range: SelectionRange, text: string): PastedText {
  const lines = text.replace(/\r\n?/g, '\n').split(/(?<=\n)(?!$)/)
  const probe = state.update({ changes: { from: range.from, insert: '" +\n"' }, filter: false }).state
  const line = state.doc.lineAt(range.from)
  const indent = lines.length === 1 ? ''
    : indentString(state, properColumn(probe, range.from + 4) ?? indentationColumn(state, line.text))
  return { from: range.from, insert: lines.map(escapeJavaStringContent).join(`" +\n${indent}"`) }
}

function withoutSharedIndentation(lines: readonly string[]): string[] {
  const shared = Math.min(...lines.filter((line) => line.trim()).map((line) => leadingSpace(line).length))
  return lines.map((line) => line.slice(Math.min(shared, line.length)))
}

/** Paste into a line comment: every pasted line stays one. */
function pasteIntoLineComment(state: EditorState, comment: JavaToken, range: SelectionRange, text: string): PastedText {
  const indent = leadingSpace(state.doc.lineAt(range.from).text)
  const prefix = /^\/\/+[ \t]?/.exec(state.doc.sliceString(comment.from, comment.to))![0]
  const [first, ...rest] = text.replace(/\n+$/, '').split('\n')
  const insert = [first, ...withoutSharedIndentation(rest).map((content) => (
    indent + (content.startsWith('//') ? content : `${prefix}${content}`)
  ))].join('\n')
  return { from: range.from, insert }
}

/** Paste into a block comment that is no JavaDoc: the pasted lines stand where the line of the cursor does. */
function pasteIntoBlockComment(state: EditorState, comment: JavaToken, range: SelectionRange, text: string): PastedText {
  if (!text.includes('\n')) return { from: range.from, insert: text }
  const line = state.doc.lineAt(range.from)
  const prefix = line.from <= comment.from
    ? line.text.slice(0, comment.from - line.from).replace(/[^\t]/g, ' ')
    : /^[ \t]*(?:\*(?!\/)[ \t]?)?/.exec(line.text.slice(0, range.from - line.from))![0]
  const lines = text.split('\n')
  const [first, ...rest] = leadingSpace(text) ? withoutSharedIndentation(lines) : [lines[0], ...withoutSharedIndentation(lines.slice(1))]
  const insert = [first, ...rest.map((content, index) => (
    content.trim() || index === rest.length - 1 ? prefix + content : prefix.trimEnd()
  ))].join('\n')
  return { from: range.from, insert }
}

/**
 * Paste code: move its lines, as one block, to the indentation their new place
 * asks for. Code that was indented in another way gets the usual one.
 */
function pasteIntoCode(state: EditorState, range: SelectionRange, text: string): PastedText {
  const { doc } = state
  const line = doc.lineAt(range.from)
  const before = doc.sliceString(line.from, range.from)
  const after = doc.sliceString(range.to, doc.lineAt(range.to).to)
  const lines = text.split('\n')
  const startsLine = before.trim() === ''
  if (!text.trim() || (lines.length === 1 && (!startsLine || after.trim() !== ''))) return { from: range.from, insert: text }

  const from = startsLine ? line.from : range.from
  /** The proper column of a pasted line, given the lines pasted above it. */
  const columnOf = (index: number, pasted: string[]): number => {
    const probe = state.update({ changes: { from, to: range.to, insert: pasted.join('\n') }, filter: false }).state
    const position = from + pasted.slice(0, index).reduce((length, content) => length + content.length + 1, 0)
    return properColumn(probe, position) ?? indentationColumn(state, line.text)
  }
  // Code commented out at the start of its line does not show how deep the block was.
  const columns = lines.map((content) => (
    content.trim() && !content.startsWith('//') ? indentationColumn(state, content) : Infinity
  ))
  const start = columns[0] === Infinity ? 0 : columns[0]
  const base = Math.min(...columns.slice(1))
  let shift = startsLine ? columnOf(0, lines) - start : 0
  const [first] = shiftJavaLines(state, lines[0], shift)
  if (startsLine) lines[0] = first
  // Text copied from the first character of its first line says nothing about that line's old
  // indentation, so one of the lines below it has to tell how far the block moves.
  if (base !== Infinity && (!startsLine || (start === 0 && base > 0))) {
    shift = columnOf(columns.indexOf(base, 1), lines) - base
  }
  const shifted = shiftJavaLines(state, text, shift)
  shifted[0] = lines[0]
  if (startsLine && lines.length > 1 && !lines.at(-1)!.trim()) shifted[shifted.length - 1] = before
  const block = shifted.join('\n')
  const probe = state.update({ changes: { from, to: range.to, insert: block }, filter: false }).state
  const indented = probe.changes(indentJavaLines(probe, from, from + block.trimEnd().length))
  return { from, insert: indented.apply(probe.doc).sliceString(from, indented.mapPos(from + block.length, 1)) }
}

function pasteAt(state: EditorState, scan: JavaScan, range: SelectionRange, text: string): PastedText {
  const token = javaTokenAround(scan, range.from)
  if (token !== (range.empty ? token : javaTokenAround(scan, range.to))) return { from: range.from, insert: text }
  if (!token) return pasteIntoCode(state, range, text)
  if (token.kind === 'lineComment' && range.from >= token.from + 2) return pasteIntoLineComment(state, token, range, text)
  if (token.kind === 'blockComment') {
    const documented = formatJavaDocClipboard(text, state.doc.toString(), range.from)
    return documented === text ? pasteIntoBlockComment(state, token, range, text) : { from: range.from, insert: documented }
  }
  if (token.kind === 'character' && token.closed) {
    return { from: range.from, insert: escapeJavaStringContent(text).replaceAll('\\"', '"').replaceAll("'", "\\'") }
  }
  return { from: range.from, insert: text }
}

/** Plan a paste so that the text stays what it was where it lands: code, a comment, or a string. */
export function planJavaPaste(state: EditorState, clipboardText: string): TransactionSpec {
  const text = clipboardText.replace(/\r\n?/g, '\n')
  const { ranges } = state.selection
  const copy = recallCopy(text)
  const lines = text.split('\n')
  const pieces = ranges.length === 1 ? null
    : copy?.pieces.length === ranges.length ? copy.pieces
      : lines.length === ranges.length ? lines : null
  const isolated = { userEvent: 'input.paste', scrollIntoView: true, annotations: isolateHistory.of('full') }
  let next = 0
  if (copy?.wholeLines && ranges.every((range) => range.empty)) {
    let lastLine = -1
    return {
      ...state.changeByRange((range) => {
        const line = state.doc.lineAt(range.head)
        if (line.from === lastLine) return { range }
        lastLine = line.from
        const block = (pieces ? pieces[next++] : text).replace(/\n$/, '')
        const { insert } = pasteIntoCode(state, EditorSelection.cursor(line.from), `${block}\n`)
        return { changes: { from: line.from, insert }, range: EditorSelection.cursor(range.head + insert.length) }
      }),
      ...isolated,
    }
  }
  const scan = scanJava(state.doc.toString())
  const inStrings = pastesIntoStrings(state)
  return {
    ...state.changeByRange((range) => {
      const piece = pieces ? pieces[next++] : text
      const { from, insert } = inStrings ? pasteIntoString(state, range, piece) : pasteAt(state, scan, range, piece)
      return { changes: { from, to: range.to, insert }, range: EditorSelection.cursor(from + insert.length) }
    }),
    ...isolated,
  }
}

/** Handle native paste only when its result differs from inserting the clipboard text. */
export function handleJavaPaste(event: ClipboardEvent, view: EditorView): boolean {
  const { state } = view
  if (state.readOnly) return false
  const clipboard = event.clipboardData
  if (!clipboard) return false

  const text = clipboard.getData('text/plain') || clipboard.getData('text/uri-list')
  if (!text) return false

  const plan = planJavaPaste(state, text)
  if (state.update(plan).newDoc.eq(state.update(state.replaceSelection(state.toText(text))).newDoc)) return false

  event.preventDefault()
  view.dispatch(plan)
  return true
}

/** Read and paste clipboard text as native paste does. */
export function pasteJavaClipboard(
  view: EditorView,
  clipboard: Pick<ClipboardBridge, 'readText'>,
): boolean {
  void clipboard.readText().then((text) => {
    if (text && !view.state.readOnly) view.dispatch(planJavaPaste(view.state, text))
  })
  return true
}
