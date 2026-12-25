import { isolateHistory } from '@codemirror/commands'
import { EditorSelection, type SelectionRange, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import {
  isStatementListHeader,
  javaStatementEnd,
  javaStatementStart,
  javaTokenAround,
  scanJava,
  unclosedJavaBraces,
  type JavaScan,
} from './java-structure'

/** What typing one character does when closing brackets does not know better. */
type CloserInput = 'step over' | 'insert alone' | 'insert pair' | 'open text block' | 'close text block' | 'end statement'

const TYPE_ARGUMENT_TEXT = /[\w$\s,.?&<>[\]]/

/** Whether every bracket open at a position, the innermost of the given kind, is closed later. */
function closesLater(code: string, position: number, opener: string): boolean {
  const { from, open } = javaStatementStart(code, position)
  return code[open[open.length - 1]] === opener
    && javaStatementEnd(code, position, open, from).open.length === 0
}

/** Whether a position is inside `<…>` after a type name, with a `>` for every `<` that is open there. */
function insideTypeArguments(code: string, position: number): boolean {
  const isText = (index: number): boolean => index >= 0 && index < code.length
    && TYPE_ARGUMENT_TEXT.test(code[index]) && code[index] !== '\n'
  let open = 0
  let closed = 0
  for (let index = position - 1; isText(index); index -= 1) {
    if (code[index] === '>') {
      // The arrow of a lambda, as in `key -> new ArrayList<>()`.
      if (code[index - 1] === '-') break
      closed += 1
    } else if (code[index] === '<') {
      if (closed > 0) closed -= 1
      else if (/(?:(?<![\w$])[A-Z][\w$]*|\bnew\s+\w+)\s*$/.test(code.slice(Math.max(0, index - 80), index))) open += 1
      else break
    }
  }
  for (let index = position; open > 0 && isText(index); index += 1) {
    if (code[index] === '<') open += 1
    else if (code[index] === '>') {
      open -= 1
      if (open === 0) return true
    }
  }
  return false
}

/**
 * The end of a statement whose `)` are all that follows a position on its line, behind the `;` when it has one. Null
 * where a `;` can belong inside, and when a `)` is not the closer of a `(` of this statement.
 */
function statementEndBehindParentheses(code: string, position: number): { to: number, semicolon: boolean } | null {
  const [closers, parentheses, semicolon] = /^((?:[ \t]*\))+)([ \t]*;)?(?=[ \t]*(?:\n|$))/.exec(code.slice(position)) ?? []
  if (!closers) return null
  const { open } = javaStatementStart(code, position)
  const count = parentheses.split(')').length - 1
  if (open.length < count || open.slice(-count).some((at) => code[at] !== '(')
    || open.some((at) => isStatementListHeader(code, at))) return null
  return { to: position + closers.length, semicolon: semicolon !== undefined }
}

function closerInputAt(source: string, scan: JavaScan, position: number, typed: string): CloserInput | null {
  const { code } = scan
  const next = source[position]
  const token = javaTokenAround(scan, position)
  if (token) {
    // Only the third quote in a row can be meant as the end; `"a"` in front of the closers is text.
    if (token.kind === 'textBlock' && typed === '"' && source.startsWith('"""', position)
      && /(?:^|[^\\])(?:\\\\)*""$/.test(source.slice(token.from + 3, position))) return 'close text block'
    const quote = token.kind === 'string' ? '"' : token.kind === 'character' ? "'" : null
    if (typed !== quote) return '([{"\''.includes(typed) ? 'insert alone' : null
    if (/(?:^|[^\\])(?:\\\\)*\\$/.test(source.slice(token.from, position))) return 'insert alone'
    return token.closed && position === token.to - 1 ? 'step over' : null
  }
  if (typed === '{') return unclosedJavaBraces(code) < 0 ? 'insert alone' : null
  if (typed === '<') {
    const name = /(?<![\w$])[A-Z][\w$]*$/.exec(code.slice(Math.max(0, position - 80), position))?.[0]
    // A name in capitals is a constant or a type parameter, and neither takes type arguments.
    return name && !/^[A-Z][A-Z\d_]*$/.test(name) && (next === undefined || /[\s(),;>]/.test(next))
      ? 'insert pair' : null
  }
  if (typed === '"' && scan.tokens.some((literal) => literal.kind === 'string'
    && literal.closed && literal.to === position && literal.from === position - 2)) return 'open text block'
  if (typed === ';' && next !== ';') return statementEndBehindParentheses(code, position) ? 'end statement' : null
  if (next !== typed) return null
  if (typed === ';') return 'step over'
  if (typed === ')') return closesLater(code, position, '(') ? 'step over' : null
  if (typed === ']') return closesLater(code, position, '[') ? 'step over' : null
  if (typed === '}') return unclosedJavaBraces(code) <= 0 ? 'step over' : null
  if (typed === '>') return insideTypeArguments(code, position) ? 'step over' : null
  return null
}

/**
 * Handle a typed bracket, quote, or `;` where the text around it says more than
 * closing brackets remembers: step over a closer that is already there, and add
 * no second one where the code or string does not need it.
 */
export function handleJavaCloserInput(view: EditorView, from: number, to: number, text: string): boolean {
  const { state } = view
  const { main, ranges } = state.selection
  if (text.length !== 1 || !'()[]{}"\'<>;'.includes(text) || state.readOnly || view.compositionStarted
    || main.from !== from || main.to !== to || ranges.some((range) => !range.empty)) return false
  const source = state.doc.toString()
  const scan = scanJava(source)
  const inputs = new Set(ranges.map((range) => closerInputAt(source, scan, range.head, text)))
  const [input] = inputs
  if (inputs.size !== 1 || !input) return false
  const edit = (range: SelectionRange): { changes?: TransactionSpec['changes'], range: SelectionRange } => {
    if (input === 'end statement') {
      const { to, semicolon } = statementEndBehindParentheses(scan.code, range.head)!
      return semicolon ? { range: EditorSelection.cursor(to) } : { changes: { from: to, insert: text }, range: EditorSelection.cursor(to + 1) }
    }
    const insert = input === 'insert pair' ? '<>' : input === 'open text block' ? '"'.repeat(4) : text
    const changes = input === 'close text block' ? { from: range.head, to: range.head + 2 } : { from: range.head, insert }
    return {
      ...(input === 'step over' ? {} : { changes }),
      range: EditorSelection.cursor(range.head + 1),
    }
  }
  view.dispatch({
    ...state.changeByRange(edit),
    scrollIntoView: true,
    userEvent: 'input.type',
    // Undo first puts the cursor back between the parentheses.
    ...(input === 'end statement' ? { annotations: isolateHistory.of('before') } : {}),
  })
  return true
}

/** Backspace in an empty pair: delete both, but keep a closer that an earlier bracket needs. */
export function deleteJavaBracketPair(view: EditorView): boolean {
  const { state } = view
  if (state.readOnly || state.selection.ranges.some((range) => !range.empty)) return false
  const source = state.doc.toString()
  const scan = scanJava(source)
  const deletions = state.selection.ranges.map(({ head }) => {
    const pair = source.slice(head - 1, head + 1)
    if (javaTokenAround(scan, head)) return /\(\)|\[]|{}/.test(pair) ? 1 : null
    if (pair === '<>') return insideTypeArguments(scan.code, head) ? 2 : null
    if (pair === '()' || pair === '[]') return closesLater(scan.code, head, pair[0]) ? 2 : 1
    if (pair === '{}') return unclosedJavaBraces(scan.code) <= 0 ? 2 : 1
    return null
  })
  if (deletions.includes(null)) return false
  let index = 0
  view.dispatch({
    ...state.changeByRange((range) => ({
      changes: { from: range.head - 1, to: range.head - 1 + deletions[index++]! },
      range: EditorSelection.cursor(range.head - 1),
    })),
    scrollIntoView: true,
    userEvent: 'delete.backward',
  })
  return true
}
