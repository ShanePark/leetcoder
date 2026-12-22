import { acceptCompletion, nextSnippetField } from '@codemirror/autocomplete'
import { countColumn, EditorSelection, type ChangeSpec, type SelectionRange } from '@codemirror/state'
import { copyLineDown, isolateHistory, toggleComment } from '@codemirror/commands'
import { ensureSyntaxTree, getIndentation, indentString } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import { expandJavaPrintTemplate, expandJavaTestTemplate } from '../../completions'
import { javaFormatEdits } from '../../java-format'
import { diffLines } from '../../line-diff'
import { importFoldEffects } from '../import-folding'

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

/** Snippet navigation takes precedence over expanding a fresh abbreviation. */
export function expandJavaTemplateOnTab(view: EditorView): boolean {
  return nextSnippetField(view)
    || acceptCompletion(view)
    || expandJavaTestTemplate(view)
    || expandJavaPrintTemplate(view)
}

/**
 * Backspace on a whitespace-only line: at or before the proper indentation the
 * blank line is removed and the cursor joins the previous line's end; beyond it
 * the line is trimmed back to the proper indentation. Returns false (so the
 * default Backspace runs) unless every cursor qualifies on a distinct line.
 */
export function smartBackspaceOnBlankLine(view: EditorView): boolean {
  const { state } = view
  const lines = new Set<number>()
  const edits: Array<{ changes: ChangeSpec; cursor: number }> = []
  for (const range of state.selection.ranges) {
    if (!range.empty) return false
    const line = state.doc.lineAt(range.head)
    if (line.number === 1 || lines.has(line.number) || line.text.trim() !== '') return false
    lines.add(line.number)
    const column = countColumn(line.text.slice(0, range.head - line.from), state.tabSize)
    const proper = getIndentation(state, line.from) ?? countColumn(line.text, state.tabSize)
    if (column <= proper) {
      edits.push({ changes: { from: line.from - 1, to: line.to }, cursor: line.from - 1 })
    } else {
      const indent = indentString(state, proper)
      edits.push({ changes: { from: line.from, to: line.to, insert: indent }, cursor: line.from + indent.length })
    }
  }
  let index = 0
  view.dispatch(state.changeByRange((_range: SelectionRange) => {
    const { changes, cursor } = edits[index++]
    return { changes, range: EditorSelection.cursor(cursor) }
  }), { scrollIntoView: true, userEvent: 'delete.backward' })
  return true
}
