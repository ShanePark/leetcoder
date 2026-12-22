import { isolateHistory } from '@codemirror/commands'
import type { EditorState, Extension } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { diagnosticViewState } from '../diagnostics'
import { startLinkedName } from '../rename'
import { javaTypeModel } from '../type-model'
import { editorChoicesExtension, showEditorChoices } from './choices'
import { javaIntentionsAt } from './planner'
import { javaTemplateExtension, setJavaTemplate } from './template'
import type { JavaIntention, JavaIntentionPlan, JavaProblem } from './types'

/** Apply a planned edit as one undo step if its source snapshot is still current. */
function applyJavaIntention(view: EditorView, plan: JavaIntentionPlan, onError?: (message: string) => void): void {
  if (view.state.doc.toString() !== plan.source || view.state.readOnly) return
  const first = plan.fields?.[0]
  view.dispatch({
    changes: plan.changes,
    selection: first
      ? { anchor: first.from, head: first.to }
      : { anchor: plan.selection.from, head: plan.selection.to },
    effects: first
      ? setJavaTemplate.of({ fields: plan.fields!, final: plan.selection, active: 0 })
      : [],
    annotations: isolateHistory.of('full'),
    scrollIntoView: true,
    userEvent: 'input.intention',
  })
  if (plan.linkedName) startLinkedName(view, plan.linkedName.ranges, plan.linkedName.primary, onError)
}

function reportedProblems(state: EditorState): JavaProblem[] {
  return (state.field(diagnosticViewState, false)?.issues ?? [])
    .map(({ from, to, issue }) => ({ from, to, message: issue.message ?? '' }))
}

function intentionsAtCursor(state: EditorState): JavaIntention[] {
  if (state.selection.ranges.length !== 1) return []
  return javaIntentionsAt(state.doc.toString(), state.selection.main.head, {
    problems: reportedProblems(state),
    model: javaTypeModel(state),
  })
}

/** Whether `showJavaIntentions` has an action to offer at the current cursor. */
export function hasJavaIntentions(state: EditorState): boolean {
  return intentionsAtCursor(state).length > 0
}

/** Open the intentions menu at the current cursor, or say that there is nothing to offer. */
export function showJavaIntentions(view: EditorView, onError?: (message: string) => void): boolean {
  const intentions = intentionsAtCursor(view.state)
  if (intentions.length === 0) {
    onError?.('No code actions are available here.')
    return true
  }
  return showEditorChoices(view, {
    title: 'Code actions',
    anchor: intentions[0]!.anchor,
    choices: intentions.map(({ label, detail, plan }) => ({
      label,
      detail,
      run: (target) => applyJavaIntention(target, plan, onError),
    })),
  })
}

/** CodeMirror wiring for the menu and the template a created method starts. */
export const javaIntentionsExtension: Extension = [editorChoicesExtension, javaTemplateExtension]
