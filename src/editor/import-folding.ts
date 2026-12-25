import { codeFolding, foldedRanges, foldEffect, foldService, unfoldEffect } from '@codemirror/language'
import type { ChangeDesc, EditorState, StateEffect } from '@codemirror/state'
import { importBlockRange } from '../java-format'

/** The block to fold as one unit. A single import has nothing to hide. */
export function foldableImportBlock(source: string): { from: number; to: number } | null {
  const block = importBlockRange(source)
  return block && block.count > 1 ? { from: block.from, to: block.to } : null
}

/**
 * Fold the leading `import` block as one unit. Only its first line reports a
 * range, which is the shape CodeMirror's fold gutter and `foldable` expect.
 */
export const javaImportFolding = foldService.of((state, lineStart) => {
  const block = foldableImportBlock(state.doc.toString())
  return block?.from === lineStart ? block : null
})

/**
 * Effects that keep a folded import block folded as one unit when `changes`
 * turn the document of `state` into `updated`. Without them an import added
 * above or below the block would stay outside the fold.
 */
export function importFoldEffects(
  state: EditorState, changes: ChangeDesc, updated: string,
): StateEffect<{ from: number; to: number }>[] {
  if (foldedRanges(state).size === 0) return []
  const before = importBlockRange(state.doc.toString())
  if (!before) return []
  let isFolded = false
  foldedRanges(state).between(before.from, before.from, (from, to) => {
    if (from === before.from && to === before.to) isFolded = true
  })
  if (!isFolded) return []

  const mapped = { from: changes.mapPos(before.from, 1), to: changes.mapPos(before.to, -1) }
  const after = foldableImportBlock(updated)
  if (after && after.from === mapped.from && after.to === mapped.to) return [foldEffect.of(after)]
  return [unfoldEffect.of(mapped), ...(after ? [foldEffect.of(after)] : [])]
}

export const javaFolding = codeFolding({
  preparePlaceholder: (state, range) => (
    state.doc.sliceString(range.from, range.from + 6) === 'import' ? 'import \u2026' : '\u2026'
  ),
  placeholderDOM: (view, onclick, prepared) => {
    const element = document.createElement('span')
    element.className = 'cm-foldPlaceholder'
    element.textContent = typeof prepared === 'string' ? prepared : '\u2026'
    element.title = 'Expand'
    element.setAttribute('aria-label', 'Expand folded lines')
    // WebKitGTK draws the placeholder again while the button is down and then sends no click.
    element.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      onclick(event)
      view.focus()
    })
    return element
  },
})
