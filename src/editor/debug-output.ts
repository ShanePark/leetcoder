import { isolateHistory } from '@codemirror/commands'
import { javaLanguage } from '../java-language'
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Range, Transaction } from '@codemirror/state'
import { Decoration, type DecorationSet, type EditorView, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'
import { iconFor } from '../icons'
import { isJavaTestMethod } from './test-markers'

type JavaSyntaxNode = ReturnType<typeof syntaxTree>['topNode']

/** A statement that only prints: a `System.out` or `System.err` call, or a stack trace. */
export interface JavaDebugOutput {
  from: number
  to: number
}

const DEBUG_RECEIVER = /^(?:java\.lang\.)?System\.(?:out|err)(?:\.|::)$/

function isPrintCall(state: EditorState, call: JavaSyntaxNode): boolean {
  const method = call.name === 'MethodInvocation' ? call.getChild('MethodName') : call.lastChild
  if (!method) return false
  if (DEBUG_RECEIVER.test(state.sliceDoc(call.from, method.from).replace(/\s+/g, ''))) return true
  return call.name === 'MethodInvocation' && call.from < method.from
    && state.sliceDoc(method.from, method.to) === 'printStackTrace'
}

/** Whether a call is a `forEach` that prints every element and does nothing else. */
function isPrintingForEach(state: EditorState, call: JavaSyntaxNode): boolean {
  const method = call.getChild('MethodName')
  if (!method || !/^forEach(?:Ordered)?$/.test(state.sliceDoc(method.from, method.to))) return false
  const action = call.getChild('ArgumentList')?.firstChild?.nextSibling
  if (action?.name === 'MethodReference') return isPrintCall(state, action)
  const body = action?.name === 'LambdaExpression' ? action.lastChild : null
  if (body?.name === 'MethodInvocation') return isPrintCall(state, body)
  const statements = body?.name === 'Block' ? body.getChildren('ExpressionStatement') : []
  return statements.length > 0
    && statements.length + 2 === childCount(body!)
    && statements.every((statement) => isDebugStatement(state, statement))
}

function childCount(node: JavaSyntaxNode): number {
  let count = 0
  for (let child = node.firstChild; child; child = child.nextSibling) count += 1
  return count
}

function isDebugStatement(state: EditorState, statement: JavaSyntaxNode): boolean {
  const call = statement.firstChild
  if (call?.name !== 'MethodInvocation' || call.to !== statement.lastChild?.from) return false
  return isPrintCall(state, call) || isPrintingForEach(state, call)
}

// Tests and `main` print on purpose and are not part of a submitted solution.
function inLocalHarness(source: string, node: JavaSyntaxNode): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current.name !== 'MethodDeclaration') continue
    const name = current.getChild('Definition')
    if (name && source.slice(name.from, name.to) === 'main') return true
    if (isJavaTestMethod(source, current)) return true
  }
  return false
}

function debugStatements(state: EditorState, tree = syntaxTree(state)): JavaSyntaxNode[] {
  const source = state.doc.toString()
  const statements: JavaSyntaxNode[] = []
  tree.iterate({
    enter: (node) => {
      if (node.name !== 'ExpressionStatement') return
      const statement = node.node
      if (!isDebugStatement(state, statement) || inLocalHarness(source, statement)) return
      statements.push(statement)
      return false
    },
  })
  return statements
}

/** Debug output statements outside tests and `main`, in document order. */
export function findJavaDebugOutput(state: EditorState): JavaDebugOutput[] {
  return debugStatements(state).map(({ from, to }) => ({ from, to }))
}

function inStatementList(statement: JavaSyntaxNode): boolean {
  return statement.parent?.name === 'Block' || statement.parent?.name === 'SwitchBlock'
}

interface TextRange {
  from: number
  to: number
}

function removeStatementRange(state: EditorState, from: number, to: number): TextRange {
  const first = state.doc.lineAt(from)
  const last = state.doc.lineAt(to)
  const prefix = state.sliceDoc(first.from, from)
  const before = prefix.trimEnd()
  const after = state.sliceDoc(to, last.to).trimStart()
  if (!before && !after) return { from: first.from, to: Math.min(last.to + 1, state.doc.length) }
  if (!after) return { from: first.from + before.length, to: last.to }
  return { from, to: !before || before.length < prefix.length ? last.to - after.length : to }
}

/** Take a neighbouring blank line along when removing whole lines would leave two in a row, or one at an end of the block. */
function withBlankLine(state: EditorState, { from, to }: TextRange): TextRange {
  if (state.doc.lineAt(from).from !== from || state.doc.lineAt(to).from !== to || from === 0) return { from, to }
  const above = state.doc.lineAt(from - 1)
  const below = state.doc.lineAt(to)
  const atStart = !above.text.trim() || above.text.trimEnd().endsWith('{')
  if (atStart && !below.text.trim()) return { from, to: Math.min(below.to + 1, state.doc.length) }
  if (!above.text.trim() && below.text.trimStart().startsWith('}')) return { from: above.from, to }
  return { from, to }
}

export function removeJavaDebugOutput(
  view: Pick<EditorView, 'state' | 'dispatch'>,
  target?: JavaDebugOutput,
  anchor = target?.to,
): void {
  const { state } = view
  if (state.readOnly) return
  const tree = syntaxTree(state)
  const completeTree = !target && tree.length < state.doc.length ? javaLanguage.parser.parse(state.doc.toString()) : tree
  const outputs = debugStatements(state, completeTree)
  const selected = target ? outputs.filter(({ from, to }) => from === target.from && to === target.to) : outputs
  const changes: { from: number, to: number, insert?: string }[] = []
  for (let index = 0; index < selected.length; index += 1) {
    const statement = selected[index]
    const { from } = statement
    let { to } = statement
    if (!inStatementList(statement)) {
      // A direct branch, loop, or label still needs a body after the call is removed.
      changes.push({ from, to, insert: '{}' })
      continue
    }
    // Calls on the same line can together occupy the whole line.
    for (; index + 1 < selected.length; index += 1) {
      const next = selected[index + 1]
      if (next.from > state.doc.lineAt(to).to || !inStatementList(next) || state.sliceDoc(to, next.from).trim()) break
      to = next.to
    }
    let removed = removeStatementRange(state, from, to)
    const previous = changes.at(-1)
    if (previous && !previous.insert && previous.to === removed.from) {
      removed = { from: previous.from, to: removed.to }
      changes.pop()
    }
    changes.push(withBlankLine(state, removed))
  }
  if (!changes.length) return
  if (anchor !== undefined) {
    // History restores the pre-edit cursor, so anchor it to the clicked widget.
    view.dispatch({ selection: { anchor }, annotations: Transaction.addToHistory.of(false) })
  }
  view.dispatch({ changes, userEvent: 'delete.debug', annotations: isolateHistory.of('full') })
}

function debugDeleteButton(view: EditorView, output: JavaDebugOutput, all: boolean): HTMLButtonElement {
  const button = view.dom.ownerDocument.createElement('button')
  button.type = 'button'
  button.className = 'cm-debug-output-delete'
  button.append(iconFor(all ? 'debugDeleteAll' : 'debugDelete'))
  button.title = all ? 'Delete all debug statements in this file' : 'Delete this debug statement'
  button.setAttribute('aria-label', button.title)
  button.addEventListener('click', () => {
    removeJavaDebugOutput(view, all ? undefined : output, output.to)
    view.focus()
  })
  return button
}

class DebugOutputControls extends WidgetType {
  constructor(private readonly output: JavaDebugOutput) {
    super()
  }

  eq(other: DebugOutputControls): boolean {
    return this.output.from === other.output.from && this.output.to === other.output.to
  }

  toDOM(view: EditorView): HTMLElement {
    const document = view.dom.ownerDocument
    const actions = document.createElement('span')
    actions.className = 'cm-debug-output-actions'
    const label = document.createElement('span')
    label.className = 'cm-debug-output-label'
    label.textContent = 'debug'
    label.title = 'Debug output: remove it before you submit'
    actions.append(label, debugDeleteButton(view, this.output, false), debugDeleteButton(view, this.output, true))
    return actions
  }
}

const debugLine = Decoration.line({ class: 'cm-debug-output-line' })

function buildDebugOutputDecorations(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = []
  const tinted = new Set<number>()
  for (const output of findJavaDebugOutput(state)) {
    const last = state.doc.lineAt(output.to)
    for (let line = state.doc.lineAt(output.from).number; line <= last.number; line += 1) {
      if (tinted.has(line)) continue
      tinted.add(line)
      decorations.push(debugLine.range(state.doc.line(line).from))
    }
    const controls = Decoration.widget({ widget: new DebugOutputControls(output), side: 1 })
    decorations.push(controls.range(output.to))
  }
  return Decoration.set(decorations, true)
}

/** Tints debug output lines so they stand out before the code is copied for submission. */
export const debugOutputHighlighting = ViewPlugin.fromClass(class {
  decorations: DecorationSet

  constructor(view: { state: EditorState }) {
    this.decorations = buildDebugOutputDecorations(view.state)
  }

  update(update: ViewUpdate): void {
    if (update.docChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = buildDebugOutputDecorations(update.state)
    }
  }
}, { decorations: (plugin) => plugin.decorations })
