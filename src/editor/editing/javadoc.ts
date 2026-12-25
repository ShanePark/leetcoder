import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { ClipboardBridge } from '../../clipboard'
import { aiInsertionEffect } from '../ai-pending'
import { javaStatementStart, javaTokenAround, scanJava } from '../java-structure'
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

const JAVA_TYPE_DECLARATION = /^[ \t]*(?:(?:@(?!interface\b)[\w$.]+(?:[ \t]*\([^()]*\))?|public|protected|private|abstract|final|static|strictfp|sealed|non-sealed)[ \t]+)*(?:class|interface|@interface|enum|record)[ \t]+[A-Za-z_$][\w$]*/

/** The line of the first annotation written above a type declaration, or the declaration's own line. */
function firstDeclarationLine(source: string, declaration: SourceLine): SourceLine {
  const { code } = scanJava(source)
  const { from } = javaStatementStart(code, declaration.from)
  const annotations = code.slice(from, declaration.from)
  const line = lineAt(source, from + annotations.search(/\S|$/))
  return /^\s*@[\w$.]+\s*(?:\([^;{}]*\)\s*|@[\w$.]+\s*)*$/.test(annotations) && /^[ \t]*@/.test(line.text)
    ? line : declaration
}

function javaDocBodyCursor(line: SourceLine): number | null {
  const match = /^([ \t]*)\* (.*)$/.exec(line.text)
  if (!match) {
    return null
  }
  return line.from + match[1].length + 2
}

function existingJavaDocCursor(source: string, declaration: SourceLine): number | null {
  let line = previousLine(source, declaration.from)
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
 * Plan the JavaDoc edit for a cursor on the line that declares a type. Body
 * lines fill a new JavaDoc and leave the cursor where it was; without them
 * the cursor goes to the empty body line.
 */
export function planJavaDocInsertion(
  source: string,
  position: number,
  body: readonly string[] = [],
): JavaDocInsertion | null {
  const typeLine = lineAt(source, position)
  if (isInsideCommentOrString(source, typeLine.from) || !JAVA_TYPE_DECLARATION.test(typeLine.text)) {
    return null
  }

  const declaration = firstDeclarationLine(source, typeLine)
  const existingCursor = existingJavaDocCursor(source, declaration) ?? existingJavaDocCursor(source, typeLine)
  if (existingCursor !== null) {
    return { from: existingCursor, insert: '', cursor: existingCursor }
  }

  const indent = /^[ \t]*/.exec(declaration.text)?.[0] ?? ''
  const lineBreak = lineBreakFor(source, declaration)
  if (body.length) {
    const insert = [`${indent}/**`, ...body.map((line) => `${indent} * ${line}`), `${indent} */`, '']
      .join(lineBreak)
    return { from: declaration.from, insert, cursor: position + insert.length }
  }
  const lines = [
    `${indent}/**`,
    `${indent} * `,
    `${indent} */`,
  ]
  const insert = `${lines.join(lineBreak)}${lineBreak}`
  const cursor = declaration.from + lines[0].length + lineBreak.length + lines[1].length
  return { from: declaration.from, insert, cursor }
}

/**
 * Insert or enter the JavaDoc of the type declared on the cursor line. A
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
      ...(planned.insert
        ? {
            changes: { from: planned.from, insert: planned.insert },
            userEvent: 'input',
            annotations: isolateHistory.of('full'),
          }
        : {}),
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

/** What a new line of the JavaDoc around a position starts with, or null outside its text. */
function javaDocLinePrefix(source: string, position: number): string | null {
  const comment = javaTokenAround(scanJava(source), position)
  if (comment?.kind !== 'blockComment' || position < comment.from + 3
    || !/^\/\*\*(?!\/)/.test(source.slice(comment.from, comment.to))) {
    return null
  }
  const line = lineAt(source, position)
  if (line.from <= comment.from) {
    return `${line.text.slice(0, comment.from - line.from).replace(/[^\t]/g, ' ')} * `
  }
  const star = /^[ \t]*\*(?!\/)/.exec(line.text)?.[0]
  return star !== undefined && position >= line.from + star.length ? `${star} ` : null
}

/** Format a clipboard payload when it is pasted into JavaDoc text. */
export function formatJavaDocClipboard(text: string, source: string, position: number): string {
  const prefix = javaDocLinePrefix(source, position)
  if (prefix === null) {
    return text
  }
  let lines = text.split(/\r\n?|\n/)
  if (lines.length > 1) {
    while (lines.length > 1 && !lines[lines.length - 1]) lines.pop()
    // Lines copied from another JavaDoc bring its stars along.
    if (lines.every((line, index) => (index === 0 && !/^\s*\*/.test(line)) || /^\s*(?:\/\*\*|\*|$)/.test(line))) {
      lines = lines
        .filter((line) => !/^\s*(?:\/\*\*|\*+\/)\s*$/.test(line))
        .map((line) => line.replace(/^\s*(?:\/\*\*|\*(?!\/)) ?/, ''))
    }
  }
  const spaced = /(?:^|\n)[ \t]*(?:\/\*)?\*$/.test(source.slice(0, position)) ? ' ' : ''
  return spaced + lines.join(`\n${prefix}`).replaceAll('*/', '*&#47;')
}
