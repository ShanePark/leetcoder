import { isolateHistory } from '@codemirror/commands'
import { ChangeSet, EditorSelection, type ChangeSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { javaLanguage } from '../../java-language'
import {
  findJavaExpressionOccurrences,
  findJavaExpressionsAt,
  findJavaExtractionsAt,
  planJavaFieldInlining,
  planJavaMethodExtraction,
  planJavaMethodInlining,
  planJavaVariableIntroduction,
  type JavaRange,
} from '../../java-refactor'
import { showEditorChoices } from '../intentions/choices'
import { startLinkedName } from '../rename'
import { javaTypeModel } from '../type-model'

/** The closest statement of a kind around the code that starts at a position. */
function statementAt(source: string, position: number, kind: 'ExpressionStatement' | 'LocalVariableDeclaration'): JavaRange | null {
  let node: SyntaxNode | null = javaLanguage.parser.parse(source).resolveInner(position, 1)
  while (node && node.name !== kind) node = node.parent
  return node
}

/** Whether an expression is all there is to a statement, which a declaration then replaces. */
function isWholeStatement(source: string, { from, to }: JavaRange): boolean {
  const statement = statementAt(source, from, 'ExpressionStatement')
  return statement?.from === from && /^\s*;?$/.test(source.slice(to, statement.to))
}

/**
 * Apply a planned edit as one undo step, and let the user type the name it
 * introduces. The cursor stays in the name, or goes behind its declaration
 * with `leaves`.
 */
function dispatchNamedEdit(
  view: EditorView,
  { changes, nameRanges }: { changes: ChangeSpec; nameRanges: JavaRange[] },
  userEvent: string,
  onError?: (message: string) => void,
  leaves = false,
): void {
  const [primary] = nameRanges
  view.dispatch({
    changes,
    selection: { anchor: primary.from, head: primary.to },
    annotations: isolateHistory.of('full'),
    userEvent,
  })
  // An import added along with the edit moves everything below it.
  const shift = view.state.selection.main.from - primary.from
  startLinkedName(
    view,
    nameRanges.map(({ from, to }) => ({ from: from + shift, to: to + shift })),
    0,
    onError,
    leaves ? statementAt(view.state.doc.toString(), primary.from + shift, 'LocalVariableDeclaration')?.to : null,
  )
}

/**
 * Introduce a variable for one expression, after asking which of its
 * occurrences to replace. The text from its end to `keyTo` is removed along
 * with it. Returns false when the expression is refused.
 */
function introduceVariableFor(
  view: EditorView,
  expression: JavaRange,
  keyTo: number,
  onError?: (message: string) => void,
): boolean {
  const { state } = view
  const removal = state.changes({ from: expression.to, to: keyTo })
  const types = removal.empty ? javaTypeModel(state) : javaTypeModel(state).withSource(removal.apply(state.doc).toString())
  const introduce = (target: EditorView, occurrences: readonly JavaRange[]): boolean => {
    const plan = planJavaVariableIntroduction(types, expression.from, expression.to, occurrences)
    if ('reason' in plan) {
      onError?.(plan.reason)
      return false
    }
    dispatchNamedEdit(target, {
      changes: removal.compose(ChangeSet.of(plan.changes, removal.newLength)),
      nameRanges: plan.nameRanges,
    }, 'input.introduceVariable', onError, isWholeStatement(types.source, expression))
    return true
  }
  const occurrences = findJavaExpressionOccurrences(types, expression.from, expression.to)
  if (occurrences.length < 2) return introduce(view, [])
  const restored = removal.invertedDesc
  return showEditorChoices(view, {
    title: 'Multiple occurrences found',
    showTitle: true,
    anchor: state.selection.main.head,
    choices: [
      { label: 'Replace this occurrence only', highlights: [expression], run: (target) => { introduce(target, []) } },
      {
        label: `Replace all ${occurrences.length} occurrences`,
        highlights: occurrences.map(({ from, to }) => ({ from: restored.mapPos(from, 1), to: restored.mapPos(to, -1) })),
        run: (target) => { introduce(target, occurrences) },
      },
    ],
  })
}

/**
 * Introduce a variable for an expression that a template key follows, as in
 * `s.length().var`, and remove the key. Returns false when nothing was done.
 */
export function introduceJavaVariableForTemplate(
  view: EditorView,
  expression: JavaRange,
  keyTo: number,
  onError?: (message: string) => void,
): boolean {
  return !view.state.readOnly && introduceVariableFor(view, expression, keyTo, onError)
}

/** Run a command for one of the expressions around the cursor, and ask which one when there are several. */
function chooseExpression(
  view: EditorView,
  expressions: readonly JavaRange[],
  run: (view: EditorView, expression: JavaRange) => void,
): void {
  if (expressions.length === 1) {
    run(view, expressions[0])
    return
  }
  const { state } = view
  showEditorChoices(view, {
    title: 'Expressions',
    showTitle: true,
    anchor: state.selection.main.head,
    choices: expressions.map((expression) => ({
      label: state.sliceDoc(expression.from, expression.to).replace(/\s+/g, ' '),
      highlights: [expression],
      run: (target) => run(target, expression),
    })),
  })
}

/** Introduce a local variable for the selected expression, or for one around the cursor. */
export function introduceJavaVariable(view: EditorView, onError?: (message: string) => void): boolean {
  const { state } = view
  if (state.readOnly) return true
  if (state.selection.ranges.length !== 1) {
    onError?.('Select one expression to introduce a variable.')
    return true
  }
  const selection = state.selection.main
  if (!selection.empty) {
    introduceVariableFor(view, selection, selection.to, onError)
    return true
  }
  const expressions = findJavaExpressionsAt(javaTypeModel(state), selection.head)
  if ('reason' in expressions) onError?.(expressions.reason)
  else chooseExpression(view, expressions, (target, range) => { introduceVariableFor(target, range, range.to, onError) })
  return true
}

function extractMethodFrom(view: EditorView, { from, to }: JavaRange, onError?: (message: string) => void): void {
  const plan = planJavaMethodExtraction(javaTypeModel(view.state), from, to)
  if ('reason' in plan) onError?.(plan.reason)
  else dispatchNamedEdit(view, plan, 'input.extractMethod', onError)
}

/** Extract a method from the selected expression or statements, or from the code at the cursor. */
export function extractJavaMethod(view: EditorView, onError?: (message: string) => void): boolean {
  const { state } = view
  if (state.readOnly) return true
  if (state.selection.ranges.length !== 1) {
    onError?.('Select an expression or complete statements to extract a method.')
    return true
  }
  const selection = state.selection.main
  if (!selection.empty) {
    extractMethodFrom(view, selection, onError)
    return true
  }
  const candidates = findJavaExtractionsAt(javaTypeModel(state), selection.head)
  if ('reason' in candidates) onError?.(candidates.reason)
  else chooseExpression(view, candidates, (target, range) => extractMethodFrom(target, range, onError))
  return true
}

/** Inline every use of a field, local variable, or method, and remove its declaration. */
export function inlineJavaField(view: EditorView, onError?: (message: string) => void): boolean {
  const { state } = view
  if (state.readOnly) return true
  if (state.selection.ranges.length !== 1) {
    onError?.('Select one variable or method to inline.')
    return true
  }
  const selection = state.selection.main
  const types = javaTypeModel(state)
  const method = planJavaMethodInlining(types, selection.from, selection.to)
  const plan = method ?? planJavaFieldInlining(state.doc.toString(), selection.from, selection.to, types)
  if ('reason' in plan) {
    onError?.(plan.reason)
    return true
  }
  const changes = state.changes(plan.changes)
  const uses = plan.changes.filter(({ insert }) => insert !== '')
  const use = uses.find(({ from, to }) => from <= selection.head && selection.head <= to) ?? uses[0]
  const position = use ? changes.mapPos(use.from) : changes.mapPos(selection.head, 1)
  view.dispatch({
    changes,
    selection: EditorSelection.cursor(method && 'position' in method ? method.position : position),
    scrollIntoView: true,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.inlineField',
  })
  return true
}
