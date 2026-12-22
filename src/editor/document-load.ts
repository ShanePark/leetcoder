import { history } from '@codemirror/commands'
import { Annotation, Compartment, type Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

/**
 * Marks a transaction that puts another document, or the version of this one
 * that changed on disk, into the editor. A running edit session, such as a
 * rename, ends there instead of following its ranges into the new text.
 */
export const documentLoad = Annotation.define<true>()

const undoHistory = new Compartment()

/** Undo history that `resetUndoHistory` can empty. */
export const resettableHistory: Extension = undoHistory.of(history())

/**
 * Forget every recorded edit. A replacement that merely stays out of the
 * history still leaves the earlier edits in it, and undoing one would write
 * the previous document's text into the current one.
 */
export function resetUndoHistory(view: EditorView): void {
  view.dispatch({ effects: undoHistory.reconfigure([]) })
  view.dispatch({ effects: undoHistory.reconfigure(history()) })
}
