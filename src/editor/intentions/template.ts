import { closeCompletion, completionStatus } from '@codemirror/autocomplete'
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorState,
  type Extension,
  type Transaction,
} from '@codemirror/state'
import { Decoration, EditorView, keymap, type DecorationSet } from '@codemirror/view'
import { documentLoad } from '../document-load'

interface TemplateRange {
  from: number
  to: number
}

/** Fields the user steps through after a generated edit, then the final selection. */
export interface JavaTemplateSession {
  fields: readonly TemplateRange[]
  final: TemplateRange
  active: number
}

function mapRange(range: TemplateRange, changes: ChangeDesc): TemplateRange {
  // Typing at either edge of a field extends it, so an emptied field still
  // captures the replacement text.
  return { from: changes.mapPos(range.from, -1), to: changes.mapPos(range.to, 1) }
}

function mapSession(session: JavaTemplateSession, changes: ChangeDesc): JavaTemplateSession {
  return {
    fields: session.fields.map((field) => mapRange(field, changes)),
    final: { from: changes.mapPos(session.final.from, -1), to: changes.mapPos(session.final.to, 1) },
    active: session.active,
  }
}

export const setJavaTemplate = StateEffect.define<JavaTemplateSession | null>({
  map: (value, changes) => value && mapSession(value, changes),
})

function selectionInsideActiveField(session: JavaTemplateSession, transaction: Transaction): boolean {
  const field = session.fields[session.active]
  return Boolean(field) && transaction.newSelection.ranges.every((range) => (
    field!.from <= range.from && range.to <= field!.to
  ))
}

/** The active create-method template, if any. */
export const javaTemplateState = StateField.define<JavaTemplateSession | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setJavaTemplate)) return effect.value
    }
    if (!value || transaction.annotation(documentLoad)) return null
    const mapped = transaction.docChanged ? mapSession(value, transaction.changes) : value
    if ((transaction.docChanged || transaction.selection) && !selectionInsideActiveField(mapped, transaction)) {
      return null
    }
    return mapped
  },
  provide: (field) => EditorView.decorations.from(field, (value): DecorationSet => {
    if (!value) return Decoration.none
    return Decoration.set(value.fields.map((range, index) => (
      Decoration.mark({
        class: index === value.active ? 'cm-template-field cm-template-field-active' : 'cm-template-field',
        inclusiveStart: true,
        inclusiveEnd: true,
      }).range(range.from, range.to)
    )).filter((range) => range.from < range.to), true)
  }),
})

function moveToField(view: EditorView, session: JavaTemplateSession, index: number): boolean {
  if (index >= session.fields.length) {
    view.dispatch({
      selection: EditorSelection.single(session.final.to, session.final.from),
      effects: setJavaTemplate.of(null),
      scrollIntoView: true,
    })
    return true
  }
  const field = session.fields[index]!
  view.dispatch({
    selection: EditorSelection.single(field.from, field.to),
    effects: setJavaTemplate.of({ ...session, active: index }),
    scrollIntoView: true,
  })
  return true
}

function activeSession(state: EditorState): JavaTemplateSession | null {
  return state.field(javaTemplateState, false) ?? null
}

/**
 * Move to the next template field, or finish at the final selection after the
 * last one. Fields hold new names, so an open completion popup is closed
 * rather than accepted.
 */
export function nextJavaTemplateField(view: EditorView): boolean {
  const session = activeSession(view.state)
  if (!session) return false
  closeCompletion(view)
  return moveToField(view, session, session.active + 1)
}

/** Move back to the previous template field. */
export function previousJavaTemplateField(view: EditorView): boolean {
  const session = activeSession(view.state)
  if (!session) return false
  closeCompletion(view)
  return session.active > 0 ? moveToField(view, session, session.active - 1) : true
}

/** Leave the template, keeping the current text and cursor. Escape first closes an open completion popup. */
export function exitJavaTemplate(view: EditorView): boolean {
  if (!activeSession(view.state) || completionStatus(view.state) !== null) return false
  view.dispatch({ effects: setJavaTemplate.of(null) })
  return true
}

const javaTemplateTheme = EditorView.baseTheme({
  '.cm-template-field': {
    outline: '1px solid var(--text-dim)',
    borderRadius: '2px',
  },
  '.cm-template-field-active': {
    outline: '1px solid var(--accent)',
    backgroundColor: 'var(--accent-soft)',
  },
})

export const javaTemplateExtension: Extension = [
  javaTemplateState,
  javaTemplateTheme,
  Prec.highest(keymap.of([
    { key: 'Enter', run: nextJavaTemplateField },
    { key: 'Tab', run: nextJavaTemplateField, shift: previousJavaTemplateField },
    { key: 'Escape', run: exitJavaTemplate },
  ])),
]
