import { ensureSyntaxTree, getIndentation, IndentContext, indentString } from '@codemirror/language'
import { countColumn, type EditorState } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { scanJava } from '../java-structure'

const PARSE_BUDGET_MS = 200

export const leadingSpace = (text: string): string => /^[ \t]*/.exec(text)![0]

export function indentationColumn(state: EditorState, text: string): number {
  return countColumn(leadingSpace(text), state.tabSize)
}

/** The column the code of the line at a position belongs at, or null when that is not known. */
export function properColumn(state: EditorState, position: number): number | null {
  const line = state.doc.lineAt(position)
  return ensureSyntaxTree(state, line.to, PARSE_BUDGET_MS) ? getIndentation(state, line.from) : null
}

/**
 * Move the lines of a piece of code by a number of columns, keeping the lines
 * that start inside a text block. Blank lines lose their spaces.
 */
export function shiftJavaLines(state: EditorState, text: string, columns: number): string[] {
  const { tokens } = scanJava(text)
  let offset = 0
  return text.split('\n').map((line) => {
    const start = offset
    offset += line.length + 1
    if (tokens.some((token) => token.kind === 'textBlock' && token.from < start && start < token.to)) return line
    const code = line.trimStart()
    return code && indentString(state, Math.max(0, indentationColumn(state, line) + columns)) + code
  })
}

/** Whether the parser understands all code between two positions, and no body starts or ends there alone. */
function isWholeCode(tree: Tree, from: number, to: number): boolean {
  let isWhole = true
  tree.iterate({
    from,
    to,
    enter: ({ type, from: start, to: end }) => {
      if (type.isError ? start < to : /(?:Block|Body|Declarations)$/.test(type.name) && end > from && start < to
        && (start < from) === (end <= to)) isWhole = false
      return isWhole
    },
  })
  return isWhole
}

/** Whether the line at a position starts with a statement, a member, or a part of one, and continues no expression. */
function startsStatement(tree: Tree, position: number): boolean {
  let node = tree.resolveInner(position, 1)
  while (node.parent?.from === position) node = node.parent
  if (node.name === '}') return /(?:Block|Body)$/.test(node.parent!.name)
  return /(?:Statement|Declaration|Clause|Label|Body)$|^(?:Block|SwitchBlock|StaticInitializer|EnumConstant|else)$/.test(node.name)
}

/**
 * Edits that indent every line that starts between two positions as Reformat would, or none when each statement
 * stands right already: then its author may have aligned the lines that continue one. Broken code gets none either.
 */
export function indentJavaLines(state: EditorState, from: number, to: number): { from: number; to: number; insert: string }[] {
  const { doc } = state
  const tree = ensureSyntaxTree(state, doc.lineAt(to).to, PARSE_BUDGET_MS)
  if (!tree || !isWholeCode(tree, from, to)) return []
  const lines = []
  for (let number = doc.lineAt(from).number; number <= doc.lineAt(to).number; number += 1) {
    const line = doc.line(number)
    if (line.from >= from && line.text.trim()) lines.push({ line, column: indentationColumn(state, line.text) })
  }
  const isMisplaced = lines.some(({ line, column }) => (
    startsStatement(tree, line.from + leadingSpace(line.text).length) && getIndentation(state, line.from) !== column
  ))
  if (!isMisplaced) return []

  const columns = new Map<number, number>()
  const context = new IndentContext(state, { overrideIndentation: (start) => columns.get(start) ?? -1 })
  let shift = 0
  return lines.flatMap(({ line, column }) => {
    if (tree.resolve(line.from, 1).name === 'TextBlock' && tree.resolve(line.from, -1).name === 'TextBlock') return []
    // The later lines of a comment have no column of their own and follow its first one.
    const proper = getIndentation(context, line.from) ?? Math.max(0, column + shift)
    shift = proper - column
    columns.set(line.from, proper)
    return [{ from: line.from, to: line.from + leadingSpace(line.text).length, insert: indentString(state, proper) }]
  })
}
