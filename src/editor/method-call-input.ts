import type { EditorView } from '@codemirror/view'
import { javaIdentifierAt } from '../completions'

/**
 * Insert a typed `(` at the cursor when the browser reports a stale range.
 *
 * A completion can update CodeMirror's selection before WebView updates its
 * native selection. If that stale range still points at the completed
 * identifier, insert the call at the current cursor instead of letting the
 * browser's input change use the old position.
 */
export function handleJavaIdentifierCallInput(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  const selection = view.state.selection.main
  if (text !== '(' || view.state.selection.ranges.length !== 1 || !selection.empty || view.compositionStarted) {
    return false
  }
  const identifier = javaIdentifierAt(view.state.doc.toString(), selection.head)
  const staleRange = identifier
    && identifier.to === selection.head
    && from === identifier.from
    && (to === identifier.from || to === identifier.to)
  if (!staleRange) {
    return false
  }
  const next = view.state.sliceDoc(selection.head, selection.head + 1)
  if (next && !/[\s)\]}:;>]/.test(next)) {
    return false
  }
  view.dispatch({
    changes: { from: selection.head, insert: '()' },
    selection: { anchor: selection.head + 1 },
    scrollIntoView: true,
    userEvent: 'input.type',
  })
  return true
}
