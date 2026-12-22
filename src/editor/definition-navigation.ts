import { ensureSyntaxTree } from '@codemirror/language'
import {
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type EditorState,
} from '@codemirror/state'
import { Decoration, EditorView } from '@codemirror/view'
import { documentLoad } from './document-load'
import { JAVA_KEYWORDS } from '../java-refactor/names'
import { JavaSymbols, javaNameAt, type JavaNameRange } from './java-symbols'

/** The name at `position` and where it is declared, or why there is nowhere to go; null away from names. */
function findDefinition(
  state: EditorState,
  position: number,
): { name: JavaNameRange, definition: JavaNameRange } | { reason: string } | null {
  const name = javaNameAt(state, position)
  if (!name) return null
  const tree = ensureSyntaxTree(state, name.to, 50)
  if (!tree) return { reason: 'Could not parse the Java source safely.' }
  const symbols = new JavaSymbols(state, tree)
  const constructor = symbols.model.methodOf(name)
  const symbol = symbols.symbolAt(name)
  // A creation leads to the constructor, if the class declares one.
  const definition = (constructor?.isConstructor ? constructor.declaration : null) ?? symbol?.declaration
  if (definition) return { name, definition }
  const text = state.sliceDoc(name.from, name.to)
  if (symbol || constructor) return { reason: `'${text}' is declared outside this file.` }
  return JAVA_KEYWORDS.has(text) || symbols.isInText(name.from) ? null : { reason: `Could not find the declaration of '${text}'.` }
}

/** Resolve the definition targeted by a modifier-assisted editor click. */
export function javaDefinitionAt(state: EditorState, position: number): JavaNameRange | null {
  const found = findDefinition(state, position)
  return found && 'definition' in found ? found.definition : null
}

/** Resolve the identifier range that should be highlighted on hover. */
export function javaDefinitionHoverRange(state: EditorState, position: number): JavaNameRange | null {
  const found = findDefinition(state, position)
  return found && 'name' in found ? found.name : null
}

export const setDefinitionHover = StateEffect.define<JavaNameRange | null>()

export const definitionHover = StateField.define<ReturnType<typeof RangeSet.of<Decoration>>>({
  create: () => Decoration.none,
  update(value, transaction) {
    value = value.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(setDefinitionHover)) {
        continue
      }
      if (!effect.value || effect.value.from >= effect.value.to) {
        return Decoration.none
      }
      const builder = new RangeSetBuilder<Decoration>()
      builder.add(
        effect.value.from,
        effect.value.to,
        Decoration.mark({ class: 'cm-definition-link' }),
      )
      return builder.finish()
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field),
})

/** Cursor positions that `goBack` and `goForward` return to, the nearest one last. */
interface DefinitionJumps {
  back: readonly number[]
  forward: readonly number[]
}

const NO_JUMPS: DefinitionJumps = { back: [], forward: [] }
const setJumps = StateEffect.define<DefinitionJumps>()

/** Where the jumps to a definition in this document started. */
export const definitionJumps = StateField.define<DefinitionJumps>({
  create: () => NO_JUMPS,
  update(jumps, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setJumps)) return effect.value
    }
    if (transaction.annotation(documentLoad)) return NO_JUMPS
    if (!transaction.docChanged) return jumps
    const map = (position: number): number => transaction.changes.mapPos(position)
    return { back: jumps.back.map(map), forward: jumps.forward.map(map) }
  },
})

function jump(view: EditorView, position: number, jumps: DefinitionJumps): boolean {
  view.dispatch({
    selection: { anchor: position },
    effects: [EditorView.scrollIntoView(position, { y: 'center' }), setJumps.of(jumps)],
    userEvent: 'select.definition',
  })
  return true
}

/** Whether `goToDefinition` has a definition or a reason to show for `position`. */
export function isDefinitionTarget(state: EditorState, position: number): boolean {
  return findDefinition(state, position) !== null
}

/**
 * Go to the definition of the name at `position`. The cursor goes to
 * `position` itself when that is the definition or when there is nowhere to
 * go. Returns false away from names.
 */
export function goToDefinition(view: EditorView, position: number, onError?: (message: string) => void): boolean {
  const { state } = view
  const found = findDefinition(state, position)
  if (!found) return false
  if ('definition' in found && (position < found.definition.from || found.definition.to < position)) {
    const { back } = state.field(definitionJumps)
    return jump(view, found.definition.from, { back: [...back, position], forward: [] })
  }
  if (state.selection.main.head !== position) view.dispatch({ selection: { anchor: position }, userEvent: 'select' })
  if ('reason' in found) onError?.(found.reason)
  return true
}

/** Return to where the last jump started. */
export function goBack(view: EditorView): boolean {
  const { back, forward } = view.state.field(definitionJumps)
  const position = back.at(-1)
  if (position === undefined) return false
  return jump(view, position, { back: back.slice(0, -1), forward: [...forward, view.state.selection.main.head] })
}

/** Repeat the jump that `goBack` took back. */
export function goForward(view: EditorView): boolean {
  const { back, forward } = view.state.field(definitionJumps)
  const position = forward.at(-1)
  if (position === undefined) return false
  return jump(view, position, { back: [...back, view.state.selection.main.head], forward: forward.slice(0, -1) })
}
