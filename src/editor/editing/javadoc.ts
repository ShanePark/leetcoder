import type { EditorView } from '@codemirror/view'
import type { ClipboardBridge } from '../../clipboard'
import { aiInsertionEffect } from '../ai-pending'
import {
  isInsideCommentOrString,
  lineAt,
  lineBreakFor,
  type SourceLine,
} from '../statement-completion'

function previousLine(source: string, lineFrom: number): SourceLine | null {
  if (lineFrom <= 0) {
    return null
  }
  let to = lineFrom - 1
  if (source[to] === '\n' && to > 0 && source[to - 1] === '\r') {
    to -= 1
  }
  let from = to
  while (from > 0 && source[from - 1] !== '\n' && source[from - 1] !== '\r') {
    from -= 1
  }
  return { from, to, text: source.slice(from, to) }
}

export interface JavaDocInsertion {
  from: number
  insert: string
  cursor: number
}

const JAVA_CLASS_DECLARATION = /^[ \t]*(?:(?:public|protected|private|abstract|final|static|strictfp|sealed|non-sealed)[ \t]+)*class[ \t]+[A-Za-z_$][\w$]*/

function javaDocBodyCursor(line: SourceLine): number | null {
  const match = /^([ \t]*)\* (.*)$/.exec(line.text)
  if (!match) {
    return null
  }
  return line.from + match[1].length + 2
}

function existingJavaDocCursor(source: string, classLine: SourceLine): number | null {
  let line = previousLine(source, classLine.from)
  if (!line || (!/^[ \t]*\*\/[ \t]*$/.test(line.text)
    && !/^[ \t]*\/\*\*.*\*\/[ \t]*$/.test(line.text))) {
    return null
  }

  const closingLine = line
  let lastBodyCursor: number | null = null
  while (line) {
    const opening = /^[ \t]*\/\*\*/.exec(line.text)
    if (opening) {
      const openingEnd = line.text.indexOf('/**') + 3
      const closing = line.text.indexOf('*/', openingEnd)
      if (closing >= 0) {
        if (lastBodyCursor !== null) {
          return lastBodyCursor
        }
        let cursor = openingEnd
        while (cursor < closing && /[ \t]/.test(line.text[cursor] ?? '')) {
          cursor += 1
        }
        return line.from + cursor
      }
      return lastBodyCursor ?? (closingLine.from + closingLine.text.search(/\*\//))
    }

    if (line === closingLine && /^[ \t]*\*\/[ \t]*$/.test(line.text)) {
      line = previousLine(source, line.from)
      continue
    }

    const bodyCursor = javaDocBodyCursor(line)
    if (bodyCursor !== null && lastBodyCursor === null) {
      lastBodyCursor = bodyCursor
    } else if (!/^[ \t]*$/.test(line.text) && !/^[ \t]*\*\*?[ \t]*$/.test(line.text)) {
      return null
    }
    line = previousLine(source, line.from)
  }
  return null
}

/**
 * The lines of a copied submission result such as `Runtime`, `5ms`,
 * `Beats68.50%`, or null for any other clipboard text.
 */
export function javaDocResultLines(text: string): string[] | null {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trim()).filter(Boolean)
  return lines.length > 1 && lines[0] === 'Runtime' && !lines.some((line) => line.includes('*/'))
    ? lines
    : null
}

/**
 * Plan the JavaDoc edit for a cursor on a Java class declaration line. Body
 * lines fill a new JavaDoc and leave the cursor where it was; without them
 * the cursor goes to the empty body line.
 */
export function planJavaDocInsertion(
  source: string,
  position: number,
  body: readonly string[] = [],
): JavaDocInsertion | null {
  const classLine = lineAt(source, position)
  if (isInsideCommentOrString(source, classLine.from) || !JAVA_CLASS_DECLARATION.test(classLine.text)) {
    return null
  }

  const existingCursor = existingJavaDocCursor(source, classLine)
  if (existingCursor !== null) {
    return { from: existingCursor, insert: '', cursor: existingCursor }
  }

  const indent = /^[ \t]*/.exec(classLine.text)?.[0] ?? ''
  const lineBreak = lineBreakFor(source, classLine)
  if (body.length) {
    const insert = [`${indent}/**`, ...body.map((line) => `${indent} * ${line}`), `${indent} */`, '']
      .join(lineBreak)
    return { from: classLine.from, insert, cursor: position + insert.length }
  }
  const lines = [
    `${indent}/**`,
    `${indent} * `,
    `${indent} */`,
  ]
  const insert = `${lines.join(lineBreak)}${lineBreak}`
  const cursor = classLine.from + lines[0].length + lineBreak.length + lines[1].length
  return { from: classLine.from, insert, cursor }
}

/**
 * Insert or enter the JavaDoc of the class declared on the cursor line. A
 * copied submission result on the clipboard becomes the body of a new one,
 * briefly highlighted because it arrives without being typed.
 */
export function insertClassJavaDoc(view: EditorView, clipboard: Pick<ClipboardBridge, 'readText'>): boolean {
  const { state } = view
  const selection = state.selection.main
  if (!selection.empty) {
    return false
  }
  const source = state.doc.toString()
  const edit = planJavaDocInsertion(source, selection.head)
  if (!edit) {
    return false
  }
  const apply = (planned: JavaDocInsertion, highlight = false): void => {
    view.dispatch({
      ...(planned.insert ? { changes: { from: planned.from, insert: planned.insert } } : {}),
      selection: { anchor: planned.cursor },
      ...(highlight ? { effects: aiInsertionEffect(planned.from, planned.from + planned.insert.length) } : {}),
    })
  }
  if (!edit.insert) {
    apply(edit)
    return true
  }
  void clipboard.readText().catch(() => '').then((text) => {
    // Drop the edit if the user typed or moved while the clipboard was read.
    if (view.state.doc !== state.doc || !view.state.selection.eq(state.selection)) {
      return
    }
    const result = javaDocResultLines(text)
    const filled = result && planJavaDocInsertion(source, selection.head, result)
    if (filled) {
      apply(filled, true)
    } else {
      apply(edit)
    }
  })
  return true
}

function isJavaDocBodyAt(source: string, position: number): { prefix: string } | null {
  const line = lineAt(source, position)
  const body = /^([ \t]*)\* /.exec(line.text)
  if (!body || position < line.from + body[0].length) {
    return null
  }
  const beforeLine = source.slice(0, line.from)
  if (beforeLine.lastIndexOf('/**') <= beforeLine.lastIndexOf('*/')) {
    return null
  }
  return { prefix: `${body[1]}* ` }
}

/** Format a multiline clipboard payload when it is pasted into JavaDoc text. */
export function formatJavaDocClipboard(text: string, source: string, position: number): string {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (!normalized.includes('\n')) {
    return text
  }
  const body = isJavaDocBodyAt(source, position)
  if (!body) {
    return text
  }
  const withoutTrailingNewlines = normalized.replace(/\n+$/, '')
  const lines = withoutTrailingNewlines.split('\n')
  return [lines[0], ...lines.slice(1).map((line) => `${body.prefix}${line}`)].join('\n')
}
