import { ChangeSet, Text } from '@codemirror/state'
import { javaTokenAt, javaTokenColumn, type JavaLines } from '../java-format/indentation'
import { javaRoot } from '../java-format/tree'
import { readJavaSyntax } from '../java-recovery'
import type { JavaRange, JavaRefactorChange } from './types'
import { leadingIndent, lineStart } from './syntax'

/** Code whose lines keep their distance to the line it starts on, which stood at `column`. */
export interface JavaKeptLines {
  from: number
  to: number
  column: number
}

/** A change before layout. A line that it starts without indentation gets the standard one. */
export interface JavaDraftChange extends JavaRefactorChange {
  /** Offsets of the new name in `insert`. */
  names?: readonly number[]
  /** Existing code in `insert`, at these offsets. */
  copied?: readonly JavaKeptLines[]
}

export interface JavaDraft {
  changes: JavaDraftChange[]
  /** Code that stays in the document but may get another indentation. */
  moved: JavaKeptLines[]
}

const TAB_WIDTH = 4

function width(indentation: string): number {
  let columns = 0
  for (const character of indentation) columns += character === '\t' ? TAB_WIDTH - columns % TAB_WIDTH : 1
  return columns
}

/** The column at which the line of `position` starts. */
export function lineColumn(source: string, position: number): number {
  return width(leadingIndent(source, position))
}

/** Indent the lines that a draft adds or moves, and find the new name in the document it produces. */
export function layOutJavaDraft(
  source: string,
  { changes, moved }: JavaDraft,
  nameLength: number,
): { changes: JavaRefactorChange[]; nameRanges: JavaRange[] } {
  const sorted = [...changes].sort((left, right) => left.from - right.from || left.to - right.to)
  const names: number[] = []
  const kept: JavaKeptLines[] = []
  const added = new Set<number>()
  let shift = 0
  for (const { from, to, insert, names: offsets = [], copied = [] } of sorted) {
    const at = from + shift
    names.push(...offsets.map((offset) => at + offset))
    kept.push(...copied.map((code) => ({ from: at + code.from, to: at + code.to, column: code.column })))
    for (let start = insert.indexOf('\n') + 1; start > 0; start = insert.indexOf('\n', start) + 1) {
      const isWholeLine = start === insert.length && to === lineStart(source, to)
      const isCopied = copied.some((code) => code.from < start && start <= code.to)
      if (!isWholeLine && !isCopied && !/[ \t]/.test(insert[start] ?? '')) added.add(at + start)
    }
    shift += insert.length - (to - from)
  }

  const written = ChangeSet.of(sorted.map(({ from, to, insert }) => ({ from, to, insert })), source.length)
  const text = written.apply(Text.of(source.split('\n'))).toString()
  kept.push(...moved.map((code) => ({
    from: written.mapPos(code.from, 1), to: written.mapPos(code.to, -1), column: code.column,
  })))

  const root = javaRoot(text, readJavaSyntax(text).tree)
  const columns = new Map<number, number>()
  const indentationAt = (start: number): string => /^[ \t]*/.exec(text.slice(start, start + 200))![0]
  const columnOf = (start: number): number => columns.get(start) ?? width(indentationAt(start))
  const lines: JavaLines = {
    startsLine: (node) => text.slice(lineStart(text, node.from), node.from).trim() === '',
    column: (node) => {
      const start = lineStart(text, node.from)
      return columnOf(start) + node.from - start - indentationAt(start).length
    },
  }
  const starts = new Set(added)
  for (const code of kept) {
    for (let start = text.indexOf('\n', code.from) + 1; start > 0 && start <= code.to; start = text.indexOf('\n', start) + 1) starts.add(start)
  }
  const indented = [...text.matchAll(/^[ \t](?=[ \t]*\S)/gm)].filter(({ index }) => !starts.has(index))
  /** Whether the lines beside a new one, those above it first, start with tabs. */
  const hasTabs = (start: number): boolean => (indented.filter(({ index }) => index < start).at(-1) ?? indented[0])?.[0] === '\t'
  const indentations: JavaRefactorChange[] = []
  for (const start of [...starts].sort((left, right) => left - right)) {
    const indentation = indentationAt(start)
    const code = start + indentation.length
    if (code === text.length || text[code] === '\n') continue
    const block = added.has(start) ? null : kept.find((candidate) => candidate.from < start && start <= candidate.to)
    const token = block ? null : javaTokenAt(root, code)
    const column = block
      ? Math.max(0, columnOf(start) + columnOf(lineStart(text, block.from)) - block.column)
      : token ? javaTokenColumn(token, lines) : 0
    columns.set(start, column)
    if (column === width(indentation)) continue
    const tabs = hasTabs(start) ? Math.floor(column / TAB_WIDTH) : 0
    indentations.push({ from: start, to: code, insert: '\t'.repeat(tabs) + ' '.repeat(column - tabs * TAB_WIDTH) })
  }

  const laidOut = ChangeSet.of(indentations, text.length)
  const result: JavaRefactorChange[] = []
  written.compose(laidOut).iterChanges((from, to, _fromNew, _toNew, inserted) => {
    result.push({ from, to, insert: inserted.toString() })
  })
  return {
    changes: result,
    nameRanges: names.map((name) => {
      const from = laidOut.mapPos(name, 1)
      return { from, to: from + nameLength }
    }),
  }
}
