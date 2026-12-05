import { syntaxTree } from '@codemirror/language'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, type DecorationSet, ViewPlugin, type ViewUpdate, WidgetType } from '@codemirror/view'
import { isJavaTestMethod } from './test-markers'

type JavaSyntaxNode = ReturnType<typeof syntaxTree>['topNode']

/** A `System.out` or `System.err` call statement. */
export interface JavaDebugOutput {
  from: number
  to: number
}

const DEBUG_RECEIVER = /^(?:java\.lang\.)?System\.(?:out|err)$/

function isDebugCall(state: EditorState, statement: JavaSyntaxNode): boolean {
  const call = statement.firstChild
  const method = call?.name === 'MethodInvocation' ? call.getChild('MethodName') : null
  if (!call || !method || call.to !== statement.lastChild?.from) return false
  return DEBUG_RECEIVER.test(state.sliceDoc(call.from, method.from).replace(/\s+/g, '').replace(/\.$/, ''))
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

/** Debug output statements outside tests and `main`, in document order. */
export function findJavaDebugOutput(state: EditorState): JavaDebugOutput[] {
  const source = state.doc.toString()
  const outputs: JavaDebugOutput[] = []
  syntaxTree(state).iterate({
    enter: (node) => {
      if (node.name !== 'ExpressionStatement') return
      const statement = node.node
      if (isDebugCall(state, statement) && !inLocalHarness(source, statement)) {
        outputs.push({ from: statement.from, to: statement.to })
      }
      return false
    },
  })
  return outputs
}

class DebugOutputLabel extends WidgetType {
  eq(): boolean {
    return true
  }

  toDOM(): HTMLElement {
    const label = document.createElement('span')
    label.className = 'cm-debug-output-label'
    label.textContent = 'debug'
    label.title = 'Debug output: remove it before you submit'
    return label
  }
}

const debugLine = Decoration.line({ class: 'cm-debug-output-line' })
const debugLabel = Decoration.widget({ widget: new DebugOutputLabel(), side: 1 })

function buildDebugOutputDecorations(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = []
  const tinted = new Set<number>()
  const labelled = new Set<number>()
  for (const output of findJavaDebugOutput(state)) {
    const last = state.doc.lineAt(output.to)
    for (let line = state.doc.lineAt(output.from).number; line <= last.number; line += 1) {
      if (tinted.has(line)) continue
      tinted.add(line)
      decorations.push(debugLine.range(state.doc.line(line).from))
    }
    if (!labelled.has(last.number)) {
      labelled.add(last.number)
      decorations.push(debugLabel.range(last.to))
    }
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
