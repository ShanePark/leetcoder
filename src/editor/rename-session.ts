import { isolateHistory, undo, undoDepth } from '@codemirror/commands'
import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type ChangeSpec,
  Transaction,
} from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { documentLoad } from './document-load'
import { JAVA_KEYWORDS } from '../java-refactor/names'
import type { JavaNameRange } from './java-symbols'
import { checkJavaRename } from './rename-conflicts'

/**
 * A name being typed in place. The cursor stays in one occurrence and every
 * other one follows it. What is typed is recorded in the undo history only
 * until the session ends: ending it undoes those steps and, when the name is
 * accepted, records their combined change as one step.
 */
interface JavaRenameSession {
  ranges: readonly JavaNameRange[]
  /** Index of the occurrence that holds the cursor. */
  main: number
  /** The state and the undo depth when the name was selected, and the name. */
  before: EditorState
  depth: number
  name: string
  /** What has changed in the document since then. */
  changes: ChangeSet
  /** Where Escape puts the cursor. */
  start: EditorSelection
  /** Where the cursor goes when the name is accepted, or null to leave it in the name. */
  end: number | null
  /** The edit recorded just before belongs to the same undo step. */
  joinsEdit: boolean
  onError?: (message: string) => void
  /** The user was told what is wrong with this name; asking for it again accepts it. */
  warned: string | null
  /** The cursor left the name, or `edit` is waiting for the session to end. */
  ended: boolean
  edit: Transaction | null
}

const setSession = StateEffect.define<JavaRenameSession | null>()
const editAfterSession = StateEffect.define<Transaction>()

const NAME_START = '\\p{L}\\p{Nl}\\p{Sc}\\p{Pc}'
const NAME_PART = `${NAME_START}\\p{Nd}\\p{Mn}\\p{Mc}`
const JAVA_NAME = new RegExp(`^[${NAME_START}][${NAME_PART}]*$`, 'u')
const JAVA_NAME_TEXT = new RegExp(`^[${NAME_PART}]+$`, 'u')
/** Words the grammar gives a meaning in some places but still allows as names. */
const CONTEXTUAL_WORDS = new Set(['record', 'var', 'yield'])

/** Why `name` cannot name anything in Java, or null when it can. */
function nameProblem(name: string): string | null {
  if (!name) return 'Enter a name.'
  if (name === '_' || name === 'goto' || (JAVA_KEYWORDS.has(name) && !CONTEXTUAL_WORDS.has(name))) {
    return `'${name}' is a Java keyword.`
  }
  return JAVA_NAME.test(name) ? null : `'${name}' is not a valid Java name.`
}

const renameSession = StateField.define<JavaRenameSession | null>({
  create: () => null,
  update(session, tr) {
    let edit = session?.edit ?? null
    for (const effect of tr.effects) {
      if (effect.is(setSession)) return effect.value
      if (effect.is(editAfterSession)) edit = effect.value
    }
    if (!session || tr.annotation(documentLoad)) return null
    // Nothing is typed yet, so this restores an edit made before the session.
    if ((tr.isUserEvent('undo') || tr.isUserEvent('redo'))
      && undoDepth(tr.startState) <= session.depth && tr.startState.doc.eq(session.before.doc)) return null
    const ranges = tr.docChanged
      ? session.ranges.map(({ from, to }) => ({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(to, 1) }))
      : session.ranges
    const name = ranges[session.main]
    const { main: cursor, ranges: cursors } = tr.newSelection
    const inside = cursors.length === 1 && name.from <= cursor.from && cursor.to <= name.to
    const changes = tr.docChanged ? session.changes.compose(tr.changes) : session.changes
    const end = session.end === null ? null : tr.changes.mapPos(session.end, 1)
    return { ...session, ranges, end, changes, edit, ended: session.ended || edit !== null || !inside }
  },
})

function activeSession(state: EditorState): JavaRenameSession | null {
  const session = state.field(renameSession, false)
  return session && !session.ended ? session : null
}

/** Whether a name is being typed in place. */
export function isJavaRenameActive(state: EditorState): boolean {
  return activeSession(state) !== null
}

/** Every occurrence of the name being typed in place, or null without a session. */
export function javaRenameRanges(state: EditorState): readonly JavaNameRange[] | null {
  return activeSession(state)?.ranges ?? null
}

/**
 * Keep the occurrences equal while the name is typed. Text that cannot be part
 * of a name is refused, and an edit anywhere else waits until the session has
 * ended, so that both keep their own undo step.
 */
const linkOccurrences = EditorState.transactionFilter.of((tr) => {
  const session = activeSession(tr.startState)
  // Pruning an unused import is housekeeping and must not end the rename.
  if (!session || !tr.docChanged || tr.annotation(documentLoad) || tr.isUserEvent('delete.import')) return tr
  const main = session.ranges[session.main]
  const edits: Array<{ from: number, to: number, insert: string }> = []
  tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
    edits.push({ from, to, insert: inserted.toString() })
  }, true)
  if (edits.every(({ from, to }) => main.from <= from && to <= main.to)) {
    const [{ from, to, insert }] = edits
    const text = insert.trim()
    // Brackets and quotes typed on the selected name arrive as two edits.
    if (edits.length > 1 || (insert && !JAVA_NAME_TEXT.test(text))) return []
    const { doc } = tr.startState
    const name = doc.sliceString(main.from, from) + text + doc.sliceString(to, main.to)
    return [
      {
        changes: { from, to, insert: text },
        selection: text === insert ? tr.selection : { anchor: from + text.length },
        effects: tr.effects,
        scrollIntoView: true,
        // Not `input`, which would import a type the unfinished name matches.
        userEvent: 'rename.type',
      },
      {
        changes: session.ranges
          .filter((range) => range !== main)
          .map((range) => ({ from: range.from, to: range.to, insert: name })),
      },
    ]
  }
  // Backspace before the name, or Delete after it.
  if (tr.isUserEvent('delete.backward') || tr.isUserEvent('delete.forward')) return []
  return { effects: editAfterSession.of(tr) }
})

/** Why the typed name cannot be accepted, or null, and the qualifiers that fields need with it. */
function checkSession(state: EditorState, session: JavaRenameSession): {
  problem: string | null
  canInsist: boolean
  qualifiers: readonly ChangeSpec[]
} {
  const { from, to } = session.ranges[session.main]
  const name = state.sliceDoc(from, to)
  const problem = nameProblem(name)
  if (problem) return { problem, canInsist: false, qualifiers: [] }
  const check = checkJavaRename(session.before, state, session.changes, session.name, name)
  return { ...check, problem: session.warned === name ? null : check.problem, canInsist: true }
}

/**
 * End the session with one cursor, at `selection` or, without one, where the
 * session started. The name is accepted together with `qualifiers`, or the old
 * one restored without them. Returns the change from the current document to
 * the one the session leaves.
 */
function endSession(
  view: EditorView, qualifiers: readonly ChangeSpec[] | null, selection: EditorSelection | null,
): ChangeSet {
  const typed = view.state
  const session = typed.field(renameSession)
  const unchanged = ChangeSet.empty(typed.doc.length)
  if (!session) return unchanged
  const transactions: Transaction[] = []
  let state = typed
  const apply = (tr: Transaction): void => {
    transactions.push(tr)
    state = tr.state
  }
  const undone = (): ChangeSet => transactions.reduce((all, tr) => all.compose(tr.changes), unchanged)

  while ((undoDepth(state) > session.depth || !state.doc.eq(session.before.doc)) && undo({ state, dispatch: apply }));
  const isAccepted = qualifiers !== null && !typed.doc.eq(session.before.doc)
  const left = isAccepted ? typed.changes([...qualifiers]) : undone()
  if (isAccepted) {
    if (session.joinsEdit) undo({ state, dispatch: apply })
    // Undoing the rename returns to the cursor from before it.
    else apply(state.update({ selection: session.start }))
    apply(state.update({
      changes: undone().invert(typed.doc).compose(left),
      annotations: isolateHistory.of('full'),
      userEvent: 'rename',
      filter: false,
    }))
  }
  apply(state.update({
    selection: selection?.map(left, 1) ?? session.start,
    effects: setSession.of(null),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'select',
  }))
  view.dispatch(transactions)
  return left
}

/** End a session the user moved away from: take the name if it is a good one, or restore the old one. */
function leaveSession(view: EditorView, session: JavaRenameSession): void {
  const { state } = view
  const { problem, qualifiers } = checkSession(state, session)
  const left = endSession(view, problem ? null : qualifiers, state.selection)
  if (problem) session.onError?.(`${problem} The old name was restored.`)
  const { edit } = session
  if (!edit) return
  if (left.empty) {
    view.dispatch(view.state.update(edit))
  } else if (!problem || !session.ranges.some((range) => edit.changes.touchesRange(range.from, range.to))) {
    view.dispatch({
      changes: edit.changes.map(left),
      effects: StateEffect.mapEffects(edit.effects, left),
      userEvent: edit.annotation(Transaction.userEvent),
    })
  }
}

/**
 * Accept the typed name and leave a single cursor in it, or where the session
 * says. A name that Java does not allow keeps the session open, and so does,
 * once, a name that would change the program.
 */
export function finishJavaRename(view: EditorView): boolean {
  const { state } = view
  const session = activeSession(state)
  if (!session) return false
  const { problem, canInsist, qualifiers } = checkSession(state, session)
  if (problem) {
    const { from, to } = session.ranges[session.main]
    if (canInsist) view.dispatch({ effects: setSession.of({ ...session, warned: state.sliceDoc(from, to) }) })
    session.onError?.(canInsist ? `${problem} Press Enter again to rename anyway.` : problem)
  } else {
    endSession(view, qualifiers, EditorSelection.single(session.end ?? state.selection.main.head))
  }
  return true
}

/** Put the name from before the session back. */
export function cancelJavaRename(view: EditorView): boolean {
  if (!activeSession(view.state)) return false
  endSession(view, null, null)
  return true
}

function startSession(
  view: EditorView,
  ranges: readonly JavaNameRange[],
  main: number,
  options: Pick<JavaRenameSession, 'start' | 'end' | 'joinsEdit' | 'onError'>,
): void {
  const { state } = view
  view.dispatch({
    selection: { anchor: ranges[main].from, head: ranges[main].to },
    effects: setSession.of({
      ...options,
      ranges,
      main,
      before: state,
      depth: undoDepth(state),
      name: state.sliceDoc(ranges[main].from, ranges[main].to),
      changes: ChangeSet.empty(state.doc.length),
      warned: null,
      ended: false,
      edit: null,
    }),
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'select.rename',
  })
}

/** Rename in place: `ranges` hold the old name, and Escape returns to the current cursor. */
export function startJavaRename(
  view: EditorView,
  ranges: readonly JavaNameRange[],
  main: number,
  onError?: (message: string) => void,
): void {
  startSession(view, ranges, main, { start: view.state.selection, end: null, joinsEdit: false, onError })
}

/**
 * Let the user name what the previous edit introduced. `ranges` hold the
 * suggested name in ascending order, and the cursor goes to the one at
 * `primaryIndex`. The edit has to be a single, just recorded undo step, which
 * the chosen name joins. Escape keeps the edit with the suggested name.
 * Accepting the name takes the cursor to `end`, if given.
 */
export function startLinkedName(
  view: EditorView,
  ranges: readonly JavaNameRange[],
  primaryIndex: number,
  onError?: (message: string) => void,
  end: number | null = null,
): void {
  startSession(view, ranges, primaryIndex, {
    start: EditorSelection.single(ranges[primaryIndex].to),
    end,
    joinsEdit: true,
    onError,
  })
}

/** Typing a name in place: Enter and Tab accept it, Escape restores the old one. */
export const javaRenameExtension = [
  renameSession,
  linkOccurrences,
  Prec.highest(keymap.of([
    { key: 'Enter', run: finishJavaRename, shift: finishJavaRename },
    { key: 'Tab', run: finishJavaRename, shift: finishJavaRename },
    { key: 'Escape', run: cancelJavaRename },
  ])),
  EditorView.domEventHandlers({
    blur: (_event, view) => {
      const session = activeSession(view.state)
      // The editor stays the active element when only the window loses focus.
      if (session && view.root.activeElement !== view.contentDOM) leaveSession(view, session)
      return false
    },
  }),
  // Last, so that the other listeners do not see this update after the ones
  // that end the session.
  Prec.lowest(EditorView.updateListener.of(({ view }) => {
    const session = view.state.field(renameSession)
    if (session?.ended) leaveSession(view, session)
  })),
]
