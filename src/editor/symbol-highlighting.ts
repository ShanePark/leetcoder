import { syntaxTree } from '@codemirror/language'
import { StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'
import { JavaSymbols, javaNameAt, type JavaNameRange } from './java-symbols'
import { javaRenameRanges } from './rename-session'

interface SymbolHighlights {
  ranges: readonly JavaNameRange[]
  decorations: DecorationSet
}

const emptyHighlights: SymbolHighlights = { ranges: [], decorations: Decoration.none }
const symbolMark = Decoration.mark({ class: 'cm-symbolHighlight' })

function markRanges(all: readonly JavaNameRange[]): SymbolHighlights {
  // A name being typed can be empty.
  const ranges = all.filter(({ from, to }) => from < to)
  return {
    ranges,
    decorations: Decoration.set(ranges.map(({ from, to }) => symbolMark.range(from, to))),
  }
}

function highlightsFor(state: EditorState): SymbolHighlights {
  const renamed = javaRenameRanges(state)
  if (renamed) return markRanges(renamed)
  const selection = state.selection.main
  if (state.selection.ranges.length !== 1 || !selection.empty) return emptyHighlights
  const name = javaNameAt(state, selection.head)
  if (!name) return emptyHighlights
  const symbols = new JavaSymbols(state, syntaxTree(state))
  const symbol = symbols.symbolAt(name)
  if (!symbol) return emptyHighlights
  const places = symbols.places(symbol.name)
  return markRanges(symbols.occurrences(symbols.family(symbol, places), places))
}

/** Mark every place in the file that names the same thing as the word at the cursor. */
export const javaSymbolHighlights = StateField.define<SymbolHighlights>({
  create: highlightsFor,
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.selection) return value
    const selection = transaction.state.selection.main
    if (!transaction.docChanged && transaction.state.selection.ranges.length === 1
      && selection.empty && value.ranges.some(({ from, to }) => from <= selection.head && selection.head <= to)) {
      return value
    }
    return highlightsFor(transaction.state)
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})
