import { EditorSelection, Prec, type EditorState } from '@codemirror/state'
import { EditorView, keymap, type Command } from '@codemirror/view'
import { javaTemplateState } from './intentions/template'
import type { JavaNameRange } from './java-symbols'
import { javaRenameRanges } from './rename-session'

/** The fields of the active snippet, which only their highlighting makes known. */
function snippetFields(state: EditorState): readonly JavaNameRange[] {
  const fields: JavaNameRange[] = []
  for (const decorations of state.facet(EditorView.decorations)) {
    if (typeof decorations === 'function') continue
    decorations.between(0, state.doc.length, (from, to, { spec }) => {
      if (spec.class === 'cm-snippetField') fields.push({ from, to })
    })
  }
  return fields
}

/** Go to an end of the name or template field being filled in, unless the cursor is there already. */
function moveToFieldEdge(forward: boolean, extend: boolean): Command {
  return (view) => {
    const { state } = view
    const fields = javaRenameRanges(state) ?? state.field(javaTemplateState, false)?.fields ?? snippetFields(state)
    const ranges = state.selection.ranges.map((range) => {
      const field = fields.find(({ from, to }) => from <= range.from && range.to <= to)
      if (!field) return null
      const edge = forward ? field.to : field.from
      return extend ? EditorSelection.range(range.anchor, edge) : EditorSelection.cursor(edge)
    })
    if (ranges.some((range) => range === null)) return false
    const selection = EditorSelection.create(ranges as NonNullable<typeof ranges[number]>[], state.selection.mainIndex)
    if (selection.eq(state.selection)) return false
    view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' })
    return true
  }
}

export const moveToFieldEnd = moveToFieldEdge(true, false)

const toStart = { run: moveToFieldEdge(false, false), shift: moveToFieldEdge(false, true) }
const toEnd = { run: moveToFieldEnd, shift: moveToFieldEdge(true, true) }

/** Home and End stay in the field being filled in; pressed again there, they go on to the line. */
export const fieldEnds = Prec.highest(keymap.of([
  { key: 'Home', ...toStart },
  { mac: 'Cmd-ArrowLeft', ...toStart },
  { key: 'End', ...toEnd },
  { mac: 'Cmd-ArrowRight', ...toEnd },
]))
