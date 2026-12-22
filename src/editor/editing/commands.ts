import { nextSnippetField } from '@codemirror/autocomplete'
import { copyLineDown, isolateHistory, toggleComment } from '@codemirror/commands'
import { ensureSyntaxTree, getIndentation, indentString } from '@codemirror/language'
import { countColumn, EditorSelection, type ChangeSpec, type SelectionRange, Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  acceptJavaTemplateCompletion,
  expandJavaLiveTemplate,
  expandJavaPostfixTemplate,
} from '../../completions/templates'
import { javaFormatEdits } from '../../java-format'
import { javaLanguage } from '../../java-language'
import { diffLines } from '../../line-diff'
import { importFoldEffects } from '../import-folding'
import { leaveJavaBracket } from '../leave-bracket'
import { leaveJavaRename } from '../rename'

/** Compute one CodeMirror change for replacing the differing source suffix. */
export function minimalDocumentChange(before: string, after: string) {
  let from = 0
  while (from < before.length && from < after.length && before[from] === after[from]) from += 1

  let beforeTo = before.length
  let afterTo = after.length
  while (beforeTo > from && afterTo > from && before[beforeTo - 1] === after[afterTo - 1]) {
    beforeTo -= 1
    afterTo -= 1
  }
  return { from, to: beforeTo, insert: after.slice(from, afterTo) }
}

/**
 * Changes for each differing run of lines, aligned by a longest common
 * subsequence of lines. A single span would cover every line between the first
 * and last edit and collapse any cursor inside it to the span's start.
 */
export function lineDocumentChanges(before: string, after: string) {
  const changes: Array<{ from: number; to: number; insert: string }> = []
  let offset = 0
  let removed = ''
  let inserted = ''
  const flush = () => {
    if (removed === '' && inserted === '') return
    const change = minimalDocumentChange(removed, inserted)
    changes.push({ from: offset + change.from, to: offset + change.to, insert: change.insert })
    offset += removed.length
    removed = ''
    inserted = ''
  }
  for (const entry of diffLines(before, after)) {
    if (entry.kind === 'equal') {
      flush()
      offset += entry.line.length
    } else if (entry.kind === 'delete') {
      removed += entry.line
    } else {
      inserted += entry.line
    }
  }
  flush()
  return changes
}

/** Time to finish parsing the document for a reformat, in milliseconds. */
const REFORMAT_PARSE_BUDGET = 1000

/**
 * Reformat the selected lines, or the whole document and its imports. Without
 * a complete syntax tree nothing changes.
 */
export function reformatJavaDocument(view: EditorView, onError?: (message: string) => void): boolean {
  const { state } = view
  const tree = ensureSyntaxTree(state, state.doc.length, REFORMAT_PARSE_BUDGET)
  if (!tree) {
    onError?.('Could not parse the Java source safely.')
    return true
  }

  const { from, to, head, empty } = state.selection.main
  // A selection that ends at the start of a line does not include that line.
  const lastSelected = to > from && to === state.doc.lineAt(to).from ? to - 1 : to
  const edits = javaFormatEdits(state.doc.toString(), tree, empty
    ? { cursor: head }
    : { range: { from: state.doc.lineAt(from).from, to: state.doc.lineAt(lastSelected).to } })
  if (edits.length === 0) return true
  const changes = state.changes(edits)
  view.dispatch({
    changes,
    effects: importFoldEffects(state, changes, changes.apply(state.doc).toString()),
    userEvent: 'format',
    annotations: isolateHistory.of('full'),
  })
  return true
}

/**
 * Tab accepts the selected completion, goes to the next template field, expands
 * the abbreviation before the cursor, or leaves the bracket or string around it.
 */
export function expandJavaTemplateOnTab(view: EditorView): boolean {
  return acceptJavaTemplateCompletion(view)
    || nextSnippetField(view)
    || expandJavaLiveTemplate(view)
    || expandJavaPostfixTemplate(view)
    || leaveJavaBracket(view)
}

/**
 * Tab after code on the line fills up to the next tab stop at the cursor. In
 * front of the code, or with a selection, it is left to indent the line.
 */
export function insertJavaTab(view: EditorView): boolean {
  const { state } = view
  if (state.readOnly || state.selection.ranges.some(({ empty, head }) => {
    const line = state.doc.lineAt(head)
    return !empty || state.sliceDoc(line.from, head).trim() === ''
  })) return false
  view.dispatch(state.update(state.changeByRange(({ head }) => {
    const line = state.doc.lineAt(head)
    const column = countColumn(state.sliceDoc(line.from, head), state.tabSize)
    const width = state.tabSize - column % state.tabSize
    return { changes: { from: head, insert: ' '.repeat(width) }, range: EditorSelection.cursor(head + width) }
  }), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** Whether joining two lines, by replacing what is between their texts, needs a space there. */
function needsSpaceBetween(doc: Text, before: string, after: string, from: number, to: number): boolean {
  if (before === '' || after === '' || /[([.]$/.test(before) || /^[)\];,.]/.test(after)
    || (before.endsWith('{') && after.startsWith('}'))) return false
  const joined = doc.replace(from, to, Text.of([' ']))
  const source = joined.toString()
  const range = joined.lineAt(from)
  return !javaFormatEdits(source, javaLanguage.parser.parse(source), { range })
    .some((edit) => edit.from === from && edit.insert === '')
}

/**
 * Backspace with only spaces before the cursor: beyond the proper indentation,
 * go back to it; at or before it, remove the blank line above or join the
 * previous line. Returns false (so the default Backspace runs) unless every
 * cursor qualifies on a distinct line.
 */
export function smartBackspaceInIndentation(view: EditorView): boolean {
  const { state } = view
  const lines = new Set<number>()
  const edits: Array<{ changes: ChangeSpec; cursor: number }> = []
  for (const range of state.selection.ranges) {
    if (!range.empty || state.readOnly) return false
    const line = state.doc.lineAt(range.head)
    const before = line.text.slice(0, range.head - line.from)
    if (line.number === 1 || lines.has(line.number) || before.trim() !== '') return false
    lines.add(line.number)
    const text = line.text.trimStart()
    const textFrom = line.to - text.length
    const proper = getIndentation(state, line.from) ?? (text ? null : countColumn(line.text, state.tabSize))
    if (proper === null) return false
    if (countColumn(before, state.tabSize) > proper) {
      const insert = indentString(state, proper)
      edits.push({ changes: { from: line.from, to: textFrom, insert }, cursor: line.from + insert.length })
      continue
    }
    const previous = state.doc.line(line.number - 1)
    if (!previous.text.trim()) {
      // Of two blank lines one stays, ready to be typed on.
      const indent = text ? before : indentString(state, proper)
      const changes = text ? { from: previous.from, to: line.from } : { from: previous.from, to: line.to, insert: indent }
      edits.push({ changes, cursor: previous.from + indent.length })
      continue
    }
    const from = text ? previous.from + previous.text.trimEnd().length : previous.to
    const insert = needsSpaceBetween(state.doc, previous.text.trimEnd(), text, from, textFrom) ? ' ' : ''
    edits.push({ changes: { from, to: textFrom, insert }, cursor: from + insert.length })
  }
  let index = 0
  view.dispatch({
    ...state.changeByRange(() => {
      const { changes, cursor } = edits[index++]
      return { changes, range: EditorSelection.cursor(cursor) }
    }),
    scrollIntoView: true,
    userEvent: 'delete.backward',
  })
  return true
}

/** Duplicate selections inside a line right after themselves, and whole lines otherwise. */
export function duplicateLineOrSelection(view: EditorView): boolean {
  const { state } = view
  if (state.readOnly) return false
  const isolated = isolateHistory.of('full')
  if (!state.selection.ranges.every((range) => !range.empty && range.to <= state.doc.lineAt(range.from).to)) {
    // A running rename would hold back the lines that `copyLineDown` plans.
    leaveJavaRename(view)
    return copyLineDown({ state: view.state, dispatch: (transaction) => view.dispatch({
      changes: transaction.changes,
      selection: transaction.newSelection,
      scrollIntoView: true,
      userEvent: 'input.copyline',
      annotations: isolated,
    }) })
  }
  view.dispatch({
    ...state.changeByRange((range) => ({
      changes: { from: range.to, insert: state.sliceDoc(range.from, range.to) },
      range: EditorSelection.range(range.anchor + range.to - range.from, range.head + range.to - range.from),
    })),
    scrollIntoView: true,
    userEvent: 'input.copyline',
    annotations: isolated,
  })
  return true
}

/** Toggle line comments; without a selection the cursor goes on to the next line. */
export function toggleJavaComment(view: EditorView): boolean {
  // A running rename would hold back the changes that `toggleComment` plans.
  leaveJavaRename(view)
  const { state } = view
  const { doc, selection } = state
  const next = (range: SelectionRange, changed: Text): SelectionRange | null => {
    const line = doc.lineAt(range.head)
    if (line.number === doc.lines) return null
    const below = changed.line(line.number + 1)
    return EditorSelection.cursor(Math.min(below.from + range.head - line.from, below.to))
  }
  return toggleComment({ state, dispatch: (transaction) => view.dispatch({
    changes: transaction.changes,
    selection: selection.ranges.every((range) => range.empty)
      ? EditorSelection.create(
          selection.ranges.map((range, index) => (
            next(range, transaction.newDoc) ?? transaction.newSelection.ranges[index]
          )),
          selection.mainIndex,
        )
      : transaction.newSelection,
    scrollIntoView: true,
    userEvent: 'input',
    annotations: isolateHistory.of('full'),
  }) })
}
