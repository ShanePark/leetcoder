import { pickedCompletion, snippet, type Completion } from '@codemirror/autocomplete'
import { isolateHistory } from '@codemirror/commands'
import { getIndentation, indentString, indentUnit } from '@codemirror/language'
import {
  EditorSelection,
  Prec,
  StateEffect,
  type ChangeSpec,
  type EditorState,
  type Transaction,
} from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export type JavaTemplateApply = (view: EditorView, completion: Completion | null, from: number, to: number) => void

export interface TemplateRange { from: number, to: number }

export interface InsertedTemplate extends TemplateRange {
  /** The numbered fields; the first one of linked fields. */
  fields: ReadonlyMap<number, TemplateRange>
}

/** Carries the ranges through the changes that are added to the insertion, such as imports. */
const insertedTemplate = StateEffect.define<InsertedTemplate>({
  map({ fields, ...range }, changes) {
    const map = ({ from, to }: TemplateRange) => ({ from: changes.mapPos(from, 1), to: changes.mapPos(to, -1) })
    return { ...map(range), fields: new Map([...fields].map(([field, position]) => [field, map(position)])) }
  },
})

/** The state with the unit that indents the line at `from`, so that a template does not mix tabs and spaces. */
function withLineIndentation(state: EditorState, from: number): EditorState {
  if (!/^\s*\t(?! )/.test(state.doc.lineAt(from).text)) return state
  return state.update({ effects: StateEffect.appendConfig.of(Prec.highest(indentUnit.of('\t'))) }).state
}

/** The transaction that `snippet` would dispatch, so that it can be combined with other changes. */
function snippetTransaction(state: EditorState, template: string, from: number, to: number): Transaction {
  let transaction: Transaction | null = null
  const target = { state, dispatch: (dispatched: Transaction) => { transaction = dispatched } }
  snippet(template)(target as unknown as EditorView, null, from, to)
  return transaction!
}

/** Where `snippet` puts the numbered fields of a template that is inserted at `from`. */
function fieldRanges(state: EditorState, template: string, from: number): InsertedTemplate['fields'] {
  const indent = /^\s*/.exec(state.doc.lineAt(from).text)![0]
  const laidOut = template.replace(/\n(\t*)/g, (_, tabs: string) => (
    `\n${indent}${state.facet(indentUnit).repeat(tabs.length)}`
  ))
  const ranges = new Map<number, TemplateRange>()
  let markup = 0
  for (const match of laidOut.matchAll(/\$\{(\d+)(?::([^{}]*))?\}|\\(?=[{}])/g)) {
    const start = from + match.index - markup
    const length = match[2]?.length ?? 0
    const field = Number(match[1])
    if (match[1] && !ranges.has(field)) ranges.set(field, { from: start, to: start + length })
    markup += match[0].length - length
  }
  return ranges
}

/**
 * Changes that move an inserted template to the column where the editor would
 * put its first line. Its other lines are indented relative to that one,
 * because the code may not be complete enough to ask for theirs.
 */
function indentationChanges(state: EditorState, from: number, to: number): ChangeSpec[] {
  const first = state.doc.lineAt(from)
  const indent = /^\s*/.exec(first.text)![0]
  const column = from === first.from + indent.length ? getIndentation(state, first.from) : null
  if (column === null) return []
  const wanted = indentString(state, column)
  const changes: ChangeSpec[] = []
  for (let line = first; ; line = state.doc.line(line.number + 1)) {
    // Only the difference is written, so that a field behind the indentation stays where it is.
    if (wanted.startsWith(indent)) changes.push({ from: line.from, insert: wanted.slice(indent.length) })
    else if (indent.startsWith(wanted)) changes.push({ from: line.from, to: line.from + indent.length - wanted.length })
    if (line.to >= to) return changes
  }
}

/**
 * The selection of a linked field with the main cursor in code. `soutv` also writes its value into the printed text,
 * where nothing would be suggested.
 */
function withMainInCode({ ranges, mainIndex }: EditorSelection, text: string, from: number): EditorSelection {
  const inCode = ranges.findIndex((range) => text.slice(0, range.from - from).split('"').length % 2 === 1)
  return EditorSelection.create(ranges, inCode < 0 ? mainIndex : inCode)
}

/**
 * Insert a snippet template as one undo step of its own, together with changes
 * it needs elsewhere, and return where it ended up.
 *
 * When several cursors follow the same typed text, a single-line template goes
 * in at every one of them, with its first field selected in each. A plain
 * snippet only applies at the main cursor, which splits linked fields apart.
 * Nothing is returned then.
 */
export function insertJavaTemplate(
  view: EditorView,
  completion: Completion | null,
  template: string,
  from: number,
  to: number,
  otherChanges: ChangeSpec = [],
): InsertedTemplate | null {
  const { state } = view
  const indented = withLineIndentation(state, from)
  const inserted = snippetTransaction(indented, template, from, to)
  const step = {
    scrollIntoView: true,
    userEvent: 'input.complete',
    annotations: [isolateHistory.of('full'), ...(completion ? [pickedCompletion.of(completion)] : [])],
  }
  const { main, ranges } = state.selection
  const end = inserted.changes.mapPos(to, 1)
  const text = inserted.newDoc.sliceString(from, end)
  if (ranges.length > 1 && !text.includes('\n')) {
    const typed = state.sliceDoc(from, main.from)
    const trailing = to - main.to
    const field = inserted.newSelection.ranges[0]
    view.dispatch(state.update(state.changeByRange((range) => {
      const start = range.from - typed.length
      if (state.sliceDoc(start, range.from) !== typed) return { range }
      return {
        changes: { from: start, to: range.to + trailing, insert: text },
        range: EditorSelection.range(start + field.from - from, start + field.to - from),
      }
    }), step))
    return null
  }

  const { changes } = inserted
  const selection = withMainInCode(inserted.newSelection, text, from)
  const indentation = indentationChanges(indented.update({ changes, filter: false }).state, from, end)
  const transaction = state.update(
    {
      changes,
      selection,
      effects: [
        ...inserted.effects,
        insertedTemplate.of({ from, to: end, fields: fieldRanges(indented, template, from) }),
      ],
      ...step,
    },
    { changes: indentation, sequential: true },
    { changes: otherChanges },
  )
  view.dispatch(transaction)
  return transaction.effects.find((effect) => effect.is(insertedTemplate))!.value as InsertedTemplate
}

/** A completion's `apply` that inserts a template at every cursor. */
export function linkedSnippet(template: string): JavaTemplateApply {
  return (view, completion, from, to) => { insertJavaTemplate(view, completion, template, from, to) }
}
