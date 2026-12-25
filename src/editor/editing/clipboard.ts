import { deleteLine } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ClipboardBridge } from '../../clipboard'

/** The line blocks `deleteLine` would remove for the current selection. */
export function selectedLineBlocks(state: EditorState): Array<{ from: number; to: number }> {
  const blocks: Array<{ from: number; to: number }> = []
  for (const range of state.selection.ranges) {
    const startLine = state.doc.lineAt(range.from)
    let endLine = state.doc.lineAt(range.to)
    if (range.to > range.from && endLine.from === range.to) {
      endLine = state.doc.lineAt(range.to - 1)
    }
    const from = startLine.from
    const to = Math.min(state.doc.length, endLine.to + 1)
    const previous = blocks[blocks.length - 1]
    if (previous && previous.to >= from) {
      previous.to = to
    } else {
      blocks.push({ from, to })
    }
  }
  return blocks
}

/** What the clipboard text does not tell about the last copy in the editor. */
export interface CopiedCode {
  /** The text of each selection, or of each line copied without one. */
  pieces: string[]
  wholeLines: boolean
}

let lastCopy: (CopiedCode & { text: string }) | null = null

const comparable = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/\n$/, '')

/** Return how the clipboard text was copied, when it still is the last text copied here. */
export function recallCopy(text: string): CopiedCode | null {
  return lastCopy && comparable(lastCopy.text) === comparable(text) ? lastCopy : null
}

/** Read what copying takes, and remember it for the paste. */
function takeCopy(state: EditorState): string {
  const selected = state.selection.ranges.filter((range) => !range.empty)
  const wholeLines = selected.length === 0
  const pieces = (wholeLines ? selectedLineBlocks(state) : selected)
    .map((range) => state.sliceDoc(range.from, range.to))
  const text = pieces.join(wholeLines ? '' : state.lineBreak)
  if (text) lastCopy = { text, pieces, wholeLines }
  return text
}

/** Remember a copy that the browser makes itself. */
export function rememberNativeCopy(_event: Event, view: EditorView): boolean {
  takeCopy(view.state)
  return false
}

/** Copy the selected text, or the current line when there is no selection. */
export function copySelectedText(
  state: EditorState,
  clipboard: Pick<ClipboardBridge, 'writeText'>,
): boolean {
  const text = takeCopy(state)
  if (!text) {
    return false
  }
  void clipboard.writeText(text)
  return true
}

/** Cut the selection, or the whole line when there is no selection. */
export function cutSelectionOrLine(
  view: EditorView,
  clipboard: Pick<ClipboardBridge, 'writeText'>,
): boolean {
  const { state } = view
  const text = takeCopy(state)
  if (!text) {
    return false
  }
  void clipboard.writeText(text)
  if (state.selection.ranges.every((range) => range.empty)) {
    return deleteLine(view)
  }
  view.dispatch({ ...state.replaceSelection(''), userEvent: 'delete.cut' })
  return true
}
