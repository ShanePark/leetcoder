import {
  EditorState,
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Transaction,
  type Extension,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  hoverTooltip,
  showTooltip,
  type Tooltip,
} from '@codemirror/view'
import { ensureSyntaxTree } from '@codemirror/language'
import { setEditorIssues, type EditorIssue } from './gutters'

interface PositionedIssue {
  id: number
  issue: EditorIssue
  from: number
  to: number
}

interface DiagnosticViewState {
  issues: readonly PositionedIssue[]
  activeIds: readonly number[] | null
}

const setActiveDiagnostic = StateEffect.define<readonly number[]>()
const dismissActiveDiagnostic = StateEffect.define<null>()

function validColumn(value: number | null | undefined, lineLength: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || Math.trunc(value) < 1) {
    return null
  }
  return Math.max(1, Math.min(Math.trunc(value), lineLength + 1))
}

function caretRangeLength(caret: string | null | undefined): number {
  if (!caret) {
    return 1
  }
  const start = caret.indexOf('^')
  if (start < 0) {
    return 1
  }
  let end = start + 1
  while (caret[end] === '^' || caret[end] === '~') {
    end += 1
  }
  return end - start
}

const WORD_CHARACTER = /[\p{L}\p{N}_$]/u
const LITERAL_NODES = new Set([
  'CharacterLiteral', 'FloatingPointLiteral', 'IntegerLiteral', 'StringLiteral', 'TextBlock',
])
/** Tokens javac points at to mean the expression they belong to. */
const EXPRESSION_TOKENS = new Set([
  '(', '[', 'ArithOp', 'AssignOp', 'BitOp', 'CompareOp', 'LogicOp', 'UpdateOp', 'instanceof', 'new',
])

/**
 * The code a single compiler caret stands for. javac marks one character: the
 * start of a name, the dot in front of a member, or the operator or bracket of
 * an expression.
 */
function markedRange(state: EditorState, position: number, message: string): { from: number; to: number } {
  const line = state.doc.lineAt(position)
  const single = { from: position, to: Math.min(line.to, position + 1) }
  // These point behind the last good token, not at the code they are about.
  if (/\bexpected\b|^illegal start of|^reached end of file/.test(message)) return single
  const text = state.sliceDoc(position, line.to)
  const member = /^\.\s*(?=[\p{L}_$])/u.exec(text)?.[0].length ?? 0
  const name = /^@?[\p{L}_$][\p{L}\p{N}_$]*/u.exec(text.slice(member))?.[0]
  if (name && name !== 'new' && name !== 'instanceof') {
    const startsName = position === line.from || !WORD_CHARACTER.test(state.sliceDoc(position - 1, position))
    return member > 0 || startsName
      ? { from: position + member, to: position + member + name.length }
      : single
  }
  const token = ensureSyntaxTree(state, line.to, 50)?.resolveInner(position, 1)
  if (!token) return single
  const operator = token.from === position && EXPRESSION_TOKENS.has(token.name) ? token.parent : null
  const node = token.from === position && LITERAL_NODES.has(token.name) ? token
    : operator?.name === 'ArgumentList' || operator?.name === 'Dimension' ? operator.parent
      // The grammar keeps no node for these two operators.
      : operator ?? (/^(?:->|::)/.test(text) ? token : null)
  if (!node || node.type.isError) return single
  const indentation = /^\s*/.exec(line.text)![0].length
  return { from: Math.max(node.from, line.from + indentation), to: Math.min(node.to, line.to) }
}

function columnFromCaret(caret: string | null | undefined): number | null {
  if (!caret) {
    return null
  }
  const index = caret.indexOf('^')
  return index < 0 ? null : index + 1
}

function resolveIssue(state: EditorState, issue: EditorIssue, id: number): PositionedIssue | null {
  const lineNumber = Math.trunc(issue.line)
  if (!Number.isFinite(lineNumber) || lineNumber < 1 || lineNumber > state.doc.lines) {
    return null
  }
  const line = state.doc.line(lineNumber)
  const rawColumn = issue.column ?? columnFromCaret(issue.caret)
  const column = validColumn(rawColumn, line.length)
  let from = column === null ? line.from : line.from + column - 1
  const length = caretRangeLength(issue.caret)
  let to = column === null ? line.to : Math.min(line.to, from + length)
  if (column !== null && length === 1 && from < line.to) {
    ({ from, to } = markedRange(state, from, issue.message?.trim() ?? ''))
  }
  if (from === to && line.length > 0) {
    from -= 1
    to = line.to
  }
  return { id, issue, from, to }
}

function currentLocation(state: EditorState, entry: PositionedIssue): { line: number; column: number } {
  const line = state.doc.lineAt(Math.max(0, Math.min(entry.from, state.doc.length)))
  return { line: line.number, column: entry.from - line.from + 1 }
}

function diagnosticMessage(issue: EditorIssue): string {
  return issue.message?.trim() || 'Test failure'
}

function tooltipFor(entries: readonly PositionedIssue[]): Tooltip | null {
  if (entries.length === 0) {
    return null
  }
  const from = Math.min(...entries.map((entry) => entry.from))
  const to = Math.max(...entries.map((entry) => entry.to))
  return {
    pos: from,
    end: to,
    above: true,
    arrow: true,
    create() {
      const dom = document.createElement('div')
      dom.className = 'cm-diagnostic-tooltip'
      dom.setAttribute('role', 'group')
      dom.setAttribute('aria-label', 'Compiler diagnostics')

      for (const entry of entries) {
        const message = document.createElement('div')
        message.className = 'cm-diagnostic-tooltip-message'
        message.textContent = diagnosticMessage(entry.issue)
        dom.append(message)
      }
      return { dom }
    },
  }
}

function resolveIssues(state: EditorState, issues: readonly EditorIssue[]): readonly PositionedIssue[] {
  const resolved: PositionedIssue[] = []
  for (let index = 0; index < issues.length; index += 1) {
    const entry = resolveIssue(state, issues[index], index)
    if (entry) {
      resolved.push(entry)
    }
  }
  return resolved.sort((left, right) => left.from - right.from || left.to - right.to || left.id - right.id)
}

/** Whether an edit removed the line an issue is on together with its line break. */
function lostItsLine(transaction: Transaction, entry: PositionedIssue): boolean {
  const line = transaction.startState.doc.lineAt(entry.from)
  let lost = false
  transaction.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    if (from <= line.from && line.to <= to && to - from > line.length && inserted.length === 0) lost = true
  })
  return lost
}

function mapIssue(transaction: Transaction, entry: PositionedIssue): PositionedIssue {
  let from = transaction.changes.mapPos(entry.from, 1)
  let to = transaction.changes.mapPos(entry.to, -1)
  if (to > from) {
    return { ...entry, from, to }
  }

  const line = transaction.state.doc.lineAt(from)
  if (line.length === 0) {
    return { ...entry, from: line.from, to: line.from }
  }
  from = Math.max(line.from, Math.min(from, line.to))
  if (from === line.to) {
    from -= 1
    to = line.to
  } else {
    to = from + 1
  }
  return { ...entry, from, to }
}

export const diagnosticViewState = StateField.define<DiagnosticViewState>({
  create: () => ({ issues: [], activeIds: null }),
  update(value, transaction) {
    const replacement = transaction.effects.find((effect) => effect.is(setEditorIssues))
    if (replacement?.is(setEditorIssues)) {
      return { issues: resolveIssues(transaction.state, replacement.value), activeIds: null }
    }

    if (transaction.docChanged) {
      return {
        issues: value.issues
          .filter((entry) => !lostItsLine(transaction, entry))
          .map((entry) => mapIssue(transaction, entry)),
        activeIds: null,
      }
    }

    for (const effect of transaction.effects) {
      if (effect.is(setActiveDiagnostic)) {
        const activeIds = effect.value.filter((id) => value.issues.some((entry) => entry.id === id))
        return { ...value, activeIds: activeIds.length > 0 ? activeIds : null }
      }
      if (effect.is(dismissActiveDiagnostic)) {
        return { ...value, activeIds: null }
      }
    }
    // Moving the cursor away leaves the diagnostic it was brought to.
    if (transaction.selection && value.activeIds) return { ...value, activeIds: null }
    return value
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => buildDiagnosticRangeDecorations(value.issues)),
    showTooltip.from(field, (value) => value.activeIds
      ? tooltipFor(value.issues.filter((entry) => value.activeIds?.includes(entry.id)))
      : null),
  ],
})

/** Build inline ranges from compiler columns and javac's caret span. */
export function buildDiagnosticRangeDecorations(issues: readonly PositionedIssue[]) {
  const groups = new Map<string, PositionedIssue[]>()
  const emptyLinePositions = new Set<number>()
  for (const entry of issues) {
    if (entry.to <= entry.from) {
      emptyLinePositions.add(entry.from)
      continue
    }
    const key = `${entry.from}:${entry.to}`
    const group = groups.get(key) ?? []
    group.push(entry)
    groups.set(key, group)
  }
  const ranges = [
    ...[...groups.values()].map((entries) => ({
      from: entries[0].from,
      to: entries[0].to,
      decoration: Decoration.mark({ class: 'cm-diagnostic-range' }),
    })),
    ...[...emptyLinePositions].map((from) => ({
      from,
      to: from,
      decoration: Decoration.line({ attributes: { class: 'cm-diagnostic-empty-line' } }),
    })),
  ].sort((left, right) => left.from - right.from || left.to - right.to)
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to, decoration } of ranges) {
    builder.add(from, to, decoration)
  }
  return builder.finish()
}

/** Open every diagnostic on a source line in a persistent editor tooltip. */
export function showDiagnosticAtLine(view: EditorView, lineNumber: number): boolean {
  const current = view.state.field(diagnosticViewState)
  const matching = current.issues.filter((entry) => currentLocation(view.state, entry).line === lineNumber)
  return openDiagnostics(view, matching)
}

/**
 * Move to the next diagnostic start after the cursor, wrapping to the first,
 * and open every diagnostic that starts there.
 */
export function goToNextDiagnostic(view: EditorView): boolean {
  const { issues } = view.state.field(diagnosticViewState)
  if (issues.length === 0) {
    return false
  }
  const head = view.state.selection.main.head
  const target = (issues.find((entry) => entry.from > head) ?? issues[0]).from
  return openDiagnostics(view, issues.filter((entry) => entry.from === target))
}

/** Select the first entry, show all entries in the persistent tooltip, and focus. */
function openDiagnostics(view: EditorView, entries: readonly PositionedIssue[]): boolean {
  if (entries.length === 0) {
    return false
  }
  const first = entries[0]
  view.dispatch({
    selection: { anchor: first.from },
    effects: [
      setActiveDiagnostic.of(entries.map((entry) => entry.id)),
      EditorView.scrollIntoView(first.from, { y: 'center' }),
    ],
  })
  view.focus()
  return true
}

/** Dismiss the persistent gutter tooltip without changing diagnostic ranges. */
export function dismissDiagnosticTooltip(view: EditorView): void {
  view.dispatch({ effects: dismissActiveDiagnostic.of(null) })
}

const hoverDiagnostics = hoverTooltip((view, position) => {
  const current = view.state.field(diagnosticViewState)
  if (current.activeIds) {
    return null
  }
  const matching = current.issues.filter((entry) => entry.from <= position && position <= entry.to)
  return tooltipFor(matching)
}, { hideOnChange: true })

const dismissOnEscape = EditorView.domEventHandlers({
  keydown(event, view) {
    if (event.key !== 'Escape' || !view.state.field(diagnosticViewState).activeIds) {
      return false
    }
    dismissDiagnosticTooltip(view)
    event.preventDefault()
    event.stopPropagation()
    return true
  },
})

const dismissOnClickAway = ViewPlugin.fromClass(class {
  constructor(private readonly view: EditorView) {
    view.dom.ownerDocument.addEventListener('mousedown', this.onMouseDown, true)
  }

  private onMouseDown = (event: MouseEvent): void => {
    if (!this.view.state.field(diagnosticViewState).activeIds) {
      return
    }
    const target = event.target
    if (!(target instanceof Element)) {
      dismissDiagnosticTooltip(this.view)
      return
    }
    if (target.closest('.cm-failure-marker, .cm-diagnostic-tooltip')) {
      return
    }
    dismissDiagnosticTooltip(this.view)
  }

  destroy(): void {
    this.view.dom.ownerDocument.removeEventListener('mousedown', this.onMouseDown, true)
  }
})

/** Editor extensions for precise compiler ranges, hover help, and click-open diagnostics. */
export const diagnosticHoverTooltips: Extension = [
  diagnosticViewState,
  hoverDiagnostics,
  dismissOnEscape,
  dismissOnClickAway,
]
