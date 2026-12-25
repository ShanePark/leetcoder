import { clearSnippet, hasNextSnippetField, hasPrevSnippetField, type Completion } from '@codemirror/autocomplete'
import {
  Annotation,
  EditorState,
  MapMode,
  StateEffect,
  StateField,
  type ChangeDesc,
  type EditorSelection,
  type Extension,
  type Transaction,
  type TransactionSpec,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { javaTypeModel } from '../editor/type-model'
import { insertJavaTemplate, type TemplateRange } from './template-insertion'
import { loopElement } from './template-variables'

/** Snippet fields of a loop template; the body is the final position. */
export const LOOP_FIELD = { body: 0, target: 1, type: 2, variable: 3 } as const

/** A loop whose element type and name follow the target until they are edited themselves. */
interface JavaLoopSession {
  target: TemplateRange
  type: TemplateRange
  variable: TemplateRange
  loop: TemplateRange
  body: TemplateRange
  /** The variable that the loop counts with, unless it is an enhanced `for`. */
  index?: string
  lastAutomaticType: string
  automaticType: boolean
  lastAutomaticVariable: string
  automaticVariable: boolean
}

const automaticLoopType = Annotation.define<boolean>()
const automaticLoopVariable = Annotation.define<boolean>()
const setJavaLoopSession = StateEffect.define<JavaLoopSession | null>()

/** The range after a change, or null when it was deleted as a whole. */
export function mapTemplateRange({ from, to }: TemplateRange, changes: ChangeDesc): TemplateRange | null {
  const mappedFrom = changes.mapPos(from, -1, MapMode.TrackDel)
  const mappedTo = changes.mapPos(to, 1, MapMode.TrackDel)
  return mappedFrom === null || mappedTo === null ? null : { from: mappedFrom, to: mappedTo }
}

function mapSession(session: JavaLoopSession, changes: ChangeDesc): JavaLoopSession | null {
  const target = mapTemplateRange(session.target, changes)
  const type = mapTemplateRange(session.type, changes)
  const variable = mapTemplateRange(session.variable, changes)
  const loop = mapTemplateRange(session.loop, changes)
  const body = mapTemplateRange(session.body, changes)
  return target && type && variable && loop && body
    ? { ...session, target, type, variable, loop, body }
    : null
}

function selectionInside(selection: EditorSelection, { from, to }: TemplateRange): boolean {
  return selection.ranges.every((range) => range.from >= from && range.to <= to)
}

/**
 * What the loop should declare for the target after a change, or null while
 * there is no target. The code before the loop is the same as before the
 * change, so the types are read from there.
 */
function targetElement(tr: Transaction, before: JavaLoopSession, after: JavaLoopSession) {
  const target = tr.newDoc.sliceString(after.target.from, after.target.to)
  return target.trim() ? loopElement(javaTypeModel(tr.startState), target, before.loop.from, before.index) : null
}

/** Whether the active loop template is editing its loop variable name. */
export function isJavaIterVariableNameField(
  state: EditorState,
  position = state.selection.main.head,
): boolean {
  const variable = activeLoopSession(state)?.variable
  return !!variable
    && state.selection.ranges.length === 1
    && selectionInside(state.selection, variable)
    && position >= variable.from
    && position <= variable.to
}

function followLoopTarget(tr: Transaction): TransactionSpec | readonly TransactionSpec[] {
  const session = tr.startState.field(javaLoopSession, false)
  if (!session || !tr.docChanged || !tr.changes.touchesRange(session.target.from, session.target.to)) return tr
  const mapped = mapSession(session, tr.changes)
  const element = mapped && targetElement(tr, session, mapped)
  if (!element) return tr

  // Type and name choices are independent: changing either field manually
  // must leave the other field linked to the target.
  const changes: Array<TemplateRange & { insert: string }> = []
  const annotations = []
  const { type, variable } = mapped
  const currentType = tr.newDoc.sliceString(type.from, type.to)
  if (session.automaticType && !tr.changes.touchesRange(session.type.from, session.type.to)
    && currentType === session.lastAutomaticType && currentType !== element.type) {
    changes.push({ ...type, insert: element.type })
    annotations.push(automaticLoopType.of(true))
  }
  const currentVariable = tr.newDoc.sliceString(variable.from, variable.to)
  if (session.automaticVariable && !tr.changes.touchesRange(session.variable.from, session.variable.to)
    && currentVariable === session.lastAutomaticVariable && currentVariable !== element.variable) {
    changes.push({ ...variable, insert: element.variable })
    annotations.push(automaticLoopVariable.of(true))
  }
  return changes.length ? [tr, { changes, sequential: true, annotations }] : tr
}

const javaLoopSession = StateField.define<JavaLoopSession | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setJavaLoopSession)) return effect.value
    }
    if (!value) return null
    const mapped = tr.docChanged ? mapSession(value, tr.changes) : value
    if (!mapped || (tr.selection && (!selectionInside(tr.newSelection, mapped.loop)
      || selectionInside(tr.newSelection, mapped.body)))) return null

    if (tr.isUserEvent('undo') || tr.isUserEvent('redo')) {
      const element = targetElement(tr, value, mapped)
      const currentType = tr.newDoc.sliceString(mapped.type.from, mapped.type.to)
      const currentVariable = tr.newDoc.sliceString(mapped.variable.from, mapped.variable.to)
      return {
        ...mapped,
        automaticType: !element || element.type === currentType,
        lastAutomaticType: currentType,
        automaticVariable: !element || element.variable === currentVariable,
        lastAutomaticVariable: currentVariable,
      }
    }

    if (tr.docChanged && tr.changes.touchesRange(value.type.from, value.type.to)) {
      if (tr.annotation(automaticLoopType)) {
        mapped.lastAutomaticType = tr.newDoc.sliceString(mapped.type.from, mapped.type.to)
      } else mapped.automaticType = false
    }
    if (tr.docChanged && tr.changes.touchesRange(value.variable.from, value.variable.to)) {
      if (tr.annotation(automaticLoopVariable)) {
        mapped.lastAutomaticVariable = tr.newDoc.sliceString(mapped.variable.from, mapped.variable.to)
      } else mapped.automaticVariable = false
    }
    return mapped
  },
})

/** State needed to keep an expanded loop target, type, and name linked. */
export const javaIterTemplateExtension: Extension = [
  javaLoopSession,
  EditorState.transactionFilter.of(followLoopTarget),
]

/**
 * The loop being filled in. Escape clears the snippet but not this module's
 * state, so a session without snippet fields has been cancelled.
 */
function activeLoopSession(state: EditorState): JavaLoopSession | null {
  const session = state.field(javaLoopSession, false)
  return session && selectionInside(state.selection, session.loop)
    && (hasNextSnippetField(state) || hasPrevSnippetField(state)) ? session : null
}

/** Leave the active loop template at its body. */
export function finishJavaLoop(view: EditorView): boolean {
  const session = activeLoopSession(view.state)
  if (!session) return false
  // clearSnippet removes snippet field ranges; the custom state effect below
  // clears the reactive linkage in the same user-visible action.
  clearSnippet(view)
  view.dispatch({
    selection: { anchor: session.body.from },
    effects: setJavaLoopSession.of(null),
    scrollIntoView: true,
  })
  return true
}

/** Insert a loop template and keep its element type and name in step with its target. */
export function insertJavaLoop(
  view: EditorView,
  completion: Completion | null,
  template: string,
  from: number,
  to: number,
  index?: string,
): void {
  const inserted = insertJavaTemplate(view, completion, template, from, to)
  if (!inserted) return
  const { state } = view
  const [target, type, variable, body] = [LOOP_FIELD.target, LOOP_FIELD.type, LOOP_FIELD.variable, LOOP_FIELD.body]
    .map((field) => inserted.fields.get(field)!)
  const effects: StateEffect<unknown>[] = [setJavaLoopSession.of({
    target,
    type,
    variable,
    loop: { from: inserted.from, to: inserted.to },
    body,
    index,
    lastAutomaticType: state.sliceDoc(type.from, type.to),
    automaticType: true,
    lastAutomaticVariable: state.sliceDoc(variable.from, variable.to),
    automaticVariable: true,
  })]
  if (state.field(javaLoopSession, false) === undefined) {
    effects.unshift(StateEffect.appendConfig.of(javaIterTemplateExtension))
  }
  view.dispatch({ effects })
}
