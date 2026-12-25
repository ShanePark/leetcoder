import { EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { maskJavaCommentsAndLiterals } from '../completions/source'

/** Where the closing bracket or quote directly after a position ends, or null when none follows it there. */
function closerEnd(state: EditorState, source: string, position: number): number | null {
  const line = state.doc.lineAt(position)
  if (source.slice(line.from, position).trim() === '') return null
  const next = source[position]
  if (next === undefined || !')]}>"\''.includes(next)) return null

  // The added letter is masked exactly when the position is inside a comment or literal.
  const before = maskJavaCommentsAndLiterals(`${source.slice(0, position)}x`)
  if (next === '"' || next === "'") {
    if (before.endsWith('x')) return null
    // The quote ends the literal when the code after it is not masked any more.
    const end = source.startsWith('"""', position) ? position + 3 : position + 1
    return maskJavaCommentsAndLiterals(`${source.slice(0, end)}x`).endsWith('x') ? end : null
  }
  if (!before.endsWith('x')) return null
  // A `>` after anything but type arguments compares.
  if (next === '>' && !/[A-Z][\w$]*\s*<[\w$\s,<>?.[\]&]*$/.test(before.slice(line.from, -1))) return null
  return position + 1
}

/** Move every cursor past the closing bracket or quote that directly follows it. */
export function leaveJavaBracket(view: EditorView): boolean {
  const { state } = view
  const source = state.doc.toString()
  const ends = state.selection.ranges.map(({ empty, head }) => empty ? closerEnd(state, source, head) : null)
  if (ends.some((end) => end === null)) return false
  view.dispatch({
    selection: EditorSelection.create(ends.map((end) => EditorSelection.cursor(end!)), state.selection.mainIndex),
    scrollIntoView: true,
    userEvent: 'select',
  })
  return true
}
