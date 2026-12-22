import { syntaxTree } from '@codemirror/language'
import {
  EditorState,
  RangeSet,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
} from '@codemirror/view'
import {
  findJavaTestMethodMarkers,
  type JavaTestMethodMarker,
} from './test-markers'

/** A source position that should be surfaced in the editor gutter. */
export interface EditorIssue {
  file: string
  line: number
  column?: number | null
  message?: string | null
  sourceLine?: string | null
  caret?: string | null
}

class FailureMarker extends GutterMarker {
  constructor(private readonly message: string) {
    super()
  }

  eq(other: GutterMarker): boolean {
    return other instanceof FailureMarker && other.message === this.message
  }

  toDOM(): Node {
    const marker = document.createElement('button')
    marker.type = 'button'
    marker.className = 'cm-failure-marker'
    marker.textContent = '●'
    marker.setAttribute('aria-label', `Show diagnostics: ${this.message}`)
    return marker
  }
}

class TestRunMarker extends GutterMarker {
  constructor(
    private readonly methodName: string,
    private readonly shortcutLabel: string,
  ) {
    super()
  }

  eq(other: GutterMarker): boolean {
    return other instanceof TestRunMarker
      && other.methodName === this.methodName
      && other.shortcutLabel === this.shortcutLabel
  }

  toDOM(): Node {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-test-run-button'
    button.textContent = '▶'
    button.dataset.testMethod = this.methodName
    const label = `Run ${this.methodName} (${this.shortcutLabel})`
    button.setAttribute('aria-label', label)
    button.title = label
    return button
  }
}

/** Build gutter markers from the syntax-tree extraction result. */
export function buildTestRunMarkers(
  markers: readonly JavaTestMethodMarker[],
  shortcutLabel: string,
): RangeSet<GutterMarker> {
  const builder = new RangeSetBuilder<GutterMarker>()
  const orderedMarkers = [...markers].sort((left, right) => left.from - right.from)
  for (const marker of orderedMarkers) {
    builder.add(marker.from, marker.from, new TestRunMarker(marker.methodName, shortcutLabel))
  }
  return builder.finish()
}

export const testMethodMarkers = StateField.define<readonly JavaTestMethodMarker[]>({
  create: (state) => findJavaTestMethodMarkers(state),
  update(value, transaction) {
    // A long file is parsed in steps, so its last tests turn up after it was opened.
    return transaction.docChanged || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
      ? findJavaTestMethodMarkers(transaction.state) : value
  },
})

function safeLine(state: EditorState, line: number) {
  const target = Math.trunc(line)
  if (!Number.isFinite(target) || target < 1 || target > state.doc.lines) {
    return null
  }
  return state.doc.line(target)
}

export function buildFailureMarkers(state: EditorState, issues: readonly EditorIssue[]): RangeSet<GutterMarker> {
  const byLine = new Map<number, {
    messages: string[]
    line: NonNullable<ReturnType<typeof safeLine>>
  }>()
  for (const issue of issues) {
    const line = safeLine(state, issue.line)
    if (line) {
      const entry = byLine.get(line.number) ?? { messages: [], line }
      const message = issue.message?.trim() || 'Test failure'
      if (!entry.messages.includes(message)) {
        entry.messages.push(message)
      }
      byLine.set(line.number, entry)
    }
  }
  const entries = [...byLine.values()]
    .sort((left, right) => left.line.from - right.line.from)
  const builder = new RangeSetBuilder<GutterMarker>()
  for (const { messages, line } of entries) {
    builder.add(line.from, line.from, new FailureMarker(messages.join('\n')))
  }
  return builder.finish()
}

function buildFailureDecorations(state: EditorState, issues: readonly EditorIssue[]) {
  const byLine = new Map<number, { messages: string[]; line: NonNullable<ReturnType<typeof safeLine>> }>()
  for (const issue of issues) {
    const line = safeLine(state, issue.line)
    if (line) {
      const entry = byLine.get(line.number) ?? { messages: [], line }
      const message = issue.message?.trim() || 'Test failure'
      if (!entry.messages.includes(message)) {
        entry.messages.push(message)
      }
      byLine.set(line.number, entry)
    }
  }
  const entries = [...byLine.entries()]
    .map(([, entry]) => entry)
    .sort((left, right) => left.line.from - right.line.from)
  const builder = new RangeSetBuilder<Decoration>()
  for (const { line } of entries) {
    builder.add(
      line.from,
      line.from,
      Decoration.line({
        attributes: {
          class: 'cm-failure-line',
        },
      }),
    )
  }
  return builder.finish()
}

export const setEditorIssues = StateEffect.define<readonly EditorIssue[]>()

/**
 * The line that an issue has after an edit, or null when the edit settles it: a compiler issue goes with
 * the line it is on, and a test failure, which quotes no source, with any change of the code.
 */
export function issueLineAfter(transaction: Transaction, issue: EditorIssue, position: number): number | null {
  if (issue.sourceLine == null && issue.caret == null) return null
  const line = transaction.startState.doc.lineAt(position)
  const moved = transaction.state.doc.lineAt(transaction.changes.mapPos(line.from, 1))
  return moved.text === line.text && transaction.changes.mapPos(line.to, -1) === moved.to ? moved.number : null
}

const editorIssues = StateField.define<readonly EditorIssue[]>({
  create: () => [],
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setEditorIssues)) return effect.value.filter((issue) => safeLine(transaction.state, issue.line))
    }
    if (!transaction.docChanged || value.length === 0) return value
    return value.flatMap((issue) => {
      const line = issueLineAfter(transaction, issue, safeLine(transaction.startState, issue.line)!.from)
      return line === null ? [] : [{ ...issue, line }]
    })
  },
})

export const failureMarkers = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, transaction) {
    const issues = transaction.state.field(editorIssues)
    return issues === transaction.startState.field(editorIssues) ? value : buildFailureMarkers(transaction.state, issues)
  },
  provide: () => editorIssues,
})

export const failureDecorations = StateField.define<ReturnType<typeof RangeSet.of<Decoration>>>({
  create: () => Decoration.none,
  update(value, transaction) {
    const issues = transaction.state.field(editorIssues)
    return issues === transaction.startState.field(editorIssues) ? value : buildFailureDecorations(transaction.state, issues)
  },
  provide: (field) => [editorIssues, EditorView.decorations.from(field)],
})
