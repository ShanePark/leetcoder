import { ensureSyntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { simpleTypeName } from '../java-types'
import { JAVA_KEYWORDS } from '../java-refactor/names'
import { JavaSymbols, javaNameAt, type JavaNameRange, type JavaSymbol } from './java-symbols'
import { isJavaRenameActive, startJavaRename } from './rename-session'

export {
  cancelJavaRename,
  finishJavaRename,
  isJavaRenameActive,
  javaRenameExtension,
  leaveJavaRename,
  startLinkedName,
} from './rename-session'

export interface JavaRenamePlan {
  name: string
  /** Every place that has to change, in the order of the file. */
  ranges: JavaNameRange[]
  /** The file is named after this type. */
  isFileType: boolean
}

export interface JavaRenameFailure {
  reason: string
}

const NO_NAME = 'Place the cursor on a name to rename it.'

function lineNumber(state: EditorState, position: number): number {
  return state.doc.lineAt(position).number
}

/** The public top-level type is what the file is named after. */
function isFileType({ model }: JavaSymbols, symbol: JavaSymbol): boolean {
  const { declaration } = symbol
  return symbol.kind === 'type' && declaration !== null
    && model.visibleTypes(0).some((type) => type.declaration.from === declaration.from)
    && /\bpublic\s+(?:[\w-]+\s+)*$/.test(model.source.slice(0, declaration.from))
}

/** The class outside this file whose method one of `family` overrides, or null. */
function overriddenLibraryType({ model }: JavaSymbols, state: EditorState, family: readonly JavaSymbol[]): string | null {
  for (const symbol of family) {
    if (symbol.kind !== 'method' || !symbol.declaration) continue
    const above = model.superMethods(symbol.method)
    const library = above.find(({ declaration }) => declaration === null)
    if (library) return simpleTypeName({ kind: 'class', name: library.declaringType, args: [] })
    // The annotation tells about a supertype that is not known.
    const before = state.sliceDoc(0, symbol.declaration.from)
    if (above.length === 0 && /@Override\b[^;{}]*$/.test(before)) return 'a class'
  }
  return null
}

/**
 * Find every place that has to change with the name at `position`. A place
 * whose meaning is not known but could be the same symbol fails the whole
 * rename, so that no use is left behind.
 */
export function planJavaRename(state: EditorState, position: number): JavaRenamePlan | JavaRenameFailure {
  const range = javaNameAt(state, position)
  if (!range) return { reason: NO_NAME }
  const tree = ensureSyntaxTree(state, state.doc.length, 1000)
  if (!tree) return { reason: 'Could not parse the Java source safely.' }
  const symbols = new JavaSymbols(state, tree)
  const name = state.sliceDoc(range.from, range.to)
  const symbol = symbols.symbolAt(range)
  if (!symbol) {
    const isName = !JAVA_KEYWORDS.has(name) && !symbols.isInText(range.from)
    return { reason: isName ? `Could not find out what '${name}' stands for.` : NO_NAME }
  }
  if (!symbol.declaration) return { reason: `'${name}' is declared outside this file.` }

  const places = symbols.places(name)
  const hidden = places.find((place) => symbols.isStatementBody(place.range))
  if (hidden) {
    return { reason: `The statement before '${name}' in line ${lineNumber(state, hidden.range.from)} is not finished.` }
  }
  const family = symbols.family(symbol, places)
  const overridden = overriddenLibraryType(symbols, state, family)
  if (overridden) return { reason: `'${name}' overrides a method of ${overridden} outside this file.` }
  const unclear = places.find((place) => symbols.isUnclear(place, family))
  if (unclear) {
    return { reason: `Could not find out whether '${name}' in line ${lineNumber(state, unclear.range.from)} is the same.` }
  }
  return { name, ranges: symbols.occurrences(family, places), isFileType: isFileType(symbols, symbol) }
}

/** Whether `renameJavaSymbol` can rename the symbol at the current cursor. */
export function canRenameJavaSymbol(state: EditorState): boolean {
  return state.selection.ranges.length === 1 && !('reason' in planJavaRename(state, state.selection.main.head))
}

/**
 * Type a new name for the symbol at the cursor over its declaration and uses.
 * The file's public type is renamed together with the file, which
 * `onRenameFile` starts.
 */
export function renameJavaSymbol(
  view: EditorView,
  onError?: (message: string) => void,
  onRenameFile?: () => void,
): boolean {
  const { state } = view
  if (isJavaRenameActive(state)) return true
  const position = state.selection.main.head
  const plan = state.selection.ranges.length === 1 ? planJavaRename(state, position) : { reason: NO_NAME }
  if ('reason' in plan) {
    onError?.(plan.reason)
    return true
  }
  if (plan.isFileType) {
    if (onRenameFile) onRenameFile()
    else onError?.('This class has the name of the file. Rename the file instead.')
    return true
  }
  const { ranges } = plan
  // A running AI request locks lines and would drop the change to them alone.
  const changes = ranges.map(({ from, to }) => ({ from, to, insert: state.sliceDoc(from, to) }))
  if (!state.update({ changes }).docChanged) {
    onError?.('A use of this name is locked while tests are generated.')
    return true
  }
  startJavaRename(view, ranges, Math.max(0, ranges.findIndex(({ from, to }) => from <= position && position <= to)), onError)
  return true
}
