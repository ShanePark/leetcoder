import { isolateHistory, moveLineDown, moveLineUp } from '@codemirror/commands'
import { ensureSyntaxTree } from '@codemirror/language'
import { ChangeSet, EditorSelection, type ChangeSpec, type EditorState, type Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { readJavaSyntax, type JavaSyntax } from '../../java-recovery'
import { indentationColumn, properColumn, shiftJavaLines } from './indentation'

/** Line numbers, both included. */
interface Lines {
  first: number
  last: number
}

interface MovableLines extends Lines {
  nodes: SyntaxNode[]
}

const PARSE_BUDGET_MS = 200
const STATEMENT_BODIES = new Set(['Block', 'ConstructorBody', 'SwitchBlock'])
const MEMBER_BODIES = new Set(['Program', 'ClassBody', 'InterfaceBody', 'EnumBodyDeclarations'])
/** Statements whose blocks a moved statement may enter and leave. */
const BLOCK_OWNERS = new Set([
  'IfStatement', 'ForStatement', 'EnhancedForStatement', 'WhileStatement', 'DoStatement', 'LabeledStatement',
  'TryStatement', 'TryWithResourcesStatement', 'CatchClause', 'FinallyClause', 'SynchronizedStatement',
])

const BLOCK_LINE = /^\s*(?:if|for|while|do|try|synchronized)\b.*\{\s*$/

function childNodes(node: SyntaxNode): SyntaxNode[] {
  const children: SyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child)
  return children
}

const isComment = (node: SyntaxNode): boolean => node.name === 'LineComment' || node.name === 'BlockComment'

/** Without its end a statement reaches up to the next one. */
function linesOf(doc: Text, { from, to }: SyntaxNode): Lines {
  return { first: doc.lineAt(from).number, last: doc.lineAt(from + doc.sliceString(from, to).trimEnd().length).number }
}

const declaresType = ({ nodes }: MovableLines): boolean => nodes.some((node) => (
  /^(?:Class|Interface|Enum|AnnotationType|Record)Declaration$/.test(node.name)
))

/**
 * The lines of each statement or member of a body; what shares a line moves
 * together. `byCase` also joins each case label with its statements.
 */
function movableLines(doc: Text, body: SyntaxNode, byCase: boolean): MovableLines[] {
  const groups: MovableLines[] = []
  const members = MEMBER_BODIES.has(body.name)
  for (const node of childNodes(body)) {
    if ('{};'.includes(node.name) || node.to === node.from) continue
    const { first, last } = linesOf(doc, node)
    const previous = groups.at(-1)
    // A comment right above a member belongs to it.
    if (previous && (first <= previous.last || (byCase && node.name !== 'SwitchLabel')
      || (members && isComment(previous.nodes.at(-1)!) && first === previous.last + 1))) {
      previous.last = Math.max(previous.last, last)
      previous.nodes.push(node)
    } else {
      groups.push({ first, last, nodes: [node] })
    }
  }
  return groups
}

/** The blocks a statement can be moved through, in order: `else if` and bodies without braces included. */
function statementBlocks(statement: SyntaxNode): SyntaxNode[] {
  if (statement.name === 'Block') return [statement]
  if (!BLOCK_OWNERS.has(statement.name)) return []
  return childNodes(statement).flatMap(statementBlocks)
}

/** Whether statements can stand on lines of their own between the braces of a block. */
function hasInnerLines(doc: Text, block: SyntaxNode): boolean {
  const open = doc.lineAt(block.from)
  const close = doc.lineAt(block.to)
  return block.lastChild?.name === '}' && open.number < close.number
    && /^\{\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/.test(open.text.slice(block.from - open.from))
    && close.text.slice(0, block.to - 1 - close.from).trim() === ''
}

/** Whether lines hold nothing but whole statements and members, or comments, so that no construct loses a part when they move alone. */
function holdWholeCode(doc: Text, syntax: JavaSyntax, { first, last }: Lines): boolean {
  if (first < 1 || last > doc.lines) return true
  const from = doc.line(first).from
  const lines = doc.sliceString(from, doc.line(last).to)
  const code = lines.replace(/\/\/[^\n]*$/, '').trimEnd()
  const start = code.length - code.trimStart().length
  return code === '' || /^\/?\*/.test(code.trimStart()) || syntax.isWhole({ from: from + start, to: from + code.length })
}

interface Move {
  moved: Lines
  /** The lines that change places with the moved ones, or null where the moved ones have to stay. */
  passed: Lines | null
}

/** Lines without the blank ones at their ends, or null when there are no others. */
function withoutBlankEnds(doc: Text, { first, last }: Lines): Lines | null {
  while (first <= last && !doc.line(first).text.trim()) first += 1
  while (first < last && !doc.line(last).text.trim()) last -= 1
  return first <= last ? { first, last } : null
}

/** Plan a move, or return null where only the plain line move makes sense. */
function planMove(state: EditorState, lines: Lines, down: boolean): Move | null {
  const { doc } = state
  const selected = withoutBlankEnds(doc, lines)
  if (!selected) return null
  const start = doc.line(selected.first)
  const from = start.from + start.text.length - start.text.trimStart().length
  const tree = ensureSyntaxTree(state, doc.length, PARSE_BUDGET_MS)
  if (!tree) return null

  const syntax = readJavaSyntax(doc.toString(), tree)
  /** Where the structure is not known, whole statements may still pass one on the next line, or a line that opens a block. */
  const lineMove = (): Move | null => {
    if (syntax.errors.length === 0) return null
    const adjacent = down ? selected.last + 1 : selected.first - 1
    const passes = (adjacent >= 1 && adjacent <= doc.lines && BLOCK_LINE.test(doc.line(adjacent).text))
      || holdWholeCode(doc, syntax, { first: adjacent, last: adjacent })
    return passes && holdWholeCode(doc, syntax, selected) ? null : { moved: selected, passed: null }
  }
  for (let body: SyntaxNode | null = syntax.tree.resolveInner(from, 1); body; body = body.parent) {
    if (body.name === 'EnumBody') return null
    const holdsMembers = MEMBER_BODIES.has(body.name)
    if (!holdsMembers && !STATEMENT_BODIES.has(body.name)) continue
    // What stands on the line of one of the braces moves with the whole construct.
    const inner = body.firstChild?.name === '{'
      ? { first: doc.lineAt(body.from).number + 1, last: doc.lineAt(body.to).number - 1 }
      : { first: 1, last: doc.lines }
    const byCase = body.name === 'SwitchBlock' && childNodes(body)
      .some((node) => node.name === 'SwitchLabel' && doc.lineAt(node.from).number === selected.first)
    const all = movableLines(doc, body, byCase)
    const covered = all.filter((lines) => lines.first <= selected.last && lines.last >= selected.first)
    if (covered.length === 0) continue
    const isFile = body.name === 'Program'
    if (isFile && !covered.every(declaresType)) return lineMove()
    const moved = {
      first: Math.min(selected.first, covered[0].first),
      last: Math.max(selected.last, covered.at(-1)!.last),
    }
    if (moved.first < inner.first || moved.last > inner.last) continue

    const next = down
      ? all.find((lines) => lines.first > moved.last)
      : all.filter((lines) => lines.last < moved.first).at(-1)
    const passed = next && (next.first < inner.first || next.last > inner.last || (isFile && !declaresType(next))) ? null
      : holdsMembers || byCase ? next ?? null
        : passedByStatement(doc, body, moved, next, down)
    const area = [moved, passed ?? moved]
    const areaFrom = doc.line(Math.min(...area.map((lines) => lines.first))).from
    const areaTo = doc.line(Math.max(...area.map((lines) => lines.last))).to
    const isCertain = syntax.errors.every((position) => position < areaFrom || areaTo < position)
      && [...covered, ...(passed && next ? [next] : [])].every(({ nodes }) => nodes.every((node) => syntax.isCertain(node)))
    return isCertain ? { moved, passed } : lineMove()
  }
  return lineMove()
}

function passedByStatement(
  doc: Text, body: SyntaxNode, moved: Lines, next: Lines | undefined, down: boolean,
): Lines | null {
  const adjacent = down ? moved.last + 1 : moved.first - 1
  if (doc.line(adjacent).text.trim() === '') return { first: adjacent, last: adjacent }
  // Above the first case label is no place for a statement.
  const beforeLabel = !down && body.name === 'SwitchBlock' && next?.first === doc.lineAt(body.from).number + 1
  // Nor is there one for a label outside its switch, or in a block there.
  const holdsLabel = body.name === 'SwitchBlock' && childNodes(body).some((node) => node.name === 'SwitchLabel'
    && doc.lineAt(node.from).number >= moved.first && doc.lineAt(node.to).number <= moved.last)
  if (holdsLabel) return beforeLabel ? null : next ?? null
  if (!next || beforeLabel) return linesOutOf(doc, body, adjacent, down)

  const blocks = childNodes(body)
    .filter((node) => doc.lineAt(node.from).number >= next.first && doc.lineAt(node.to).number <= next.last)
    .flatMap(statementBlocks)
  const block = down ? blocks[0] : blocks.at(-1)
  if (!block || !hasInnerLines(doc, block)) return next
  return down
    ? { first: next.first, last: doc.lineAt(block.from).number }
    : { first: doc.lineAt(block.to).number, last: next.last }
}

/** The lines between the end of a block and the place after it: the next block of the same statement, or outside. */
function linesOutOf(doc: Text, body: SyntaxNode, adjacent: number, down: boolean): Lines | null {
  let statement = body.name === 'SwitchBlock' ? body.parent! : body
  while (statement.parent && BLOCK_OWNERS.has(statement.parent.name)) statement = statement.parent
  if (!statement.parent || !STATEMENT_BODIES.has(statement.parent.name)) return null
  const blocks = statementBlocks(statement)
  const index = blocks.findIndex((block) => block.from === body.from)
  const sibling = index < 0 ? undefined : blocks[down ? index + 1 : index - 1]
  if (sibling && !hasInnerLines(doc, sibling)) return null
  const outer = linesOf(doc, statement)
  if (down) return { first: adjacent, last: sibling ? doc.lineAt(sibling.from).number : outer.last }
  return { first: sibling ? doc.lineAt(sibling.to).number : outer.first, last: adjacent }
}

/** The selected lines. Selections on the same or adjacent lines move as one block. */
function selectedBlocks({ doc, selection }: EditorState): Lines[] {
  const blocks: Lines[] = []
  for (const range of selection.ranges) {
    const first = doc.lineAt(range.from).number
    const end = doc.lineAt(range.to)
    const last = !range.empty && end.from === range.to ? end.number - 1 : end.number
    const previous = blocks.at(-1)
    if (previous && first <= previous.last + 1) previous.last = Math.max(previous.last, last)
    else blocks.push({ first, last })
  }
  return blocks
}

interface MovedLines {
  /** The lines that change, both what moves and what is passed. */
  area: Lines
  changes: ChangeSet
  /** Where a position in the moved lines goes, without the changes of other moves. */
  place: (position: number) => number
}

function moveLines(state: EditorState, { moved, passed }: Move, down: boolean): MovedLines {
  const { doc } = state
  if (!passed) return { area: moved, changes: ChangeSet.empty(doc.length), place: (position) => position }
  const from = doc.line(moved.first).from
  const to = doc.line(moved.last).to
  const passedFrom = doc.line(passed.first).from
  const passedTo = doc.line(passed.last).to
  const passedText = doc.sliceString(passedFrom, passedTo)
  // Blank lines between two members stay between them.
  const swap = state.changes(down
    ? [{ from, insert: `${passedText}\n${doc.sliceString(to + 1, passedFrom)}` }, { from: to, to: passedTo }]
    : [{ from: passedFrom, to: from }, { from: to, insert: `\n${doc.sliceString(passedTo + 1, from)}${passedText}` }])
  const swapped = state.update({ changes: swap, filter: false }).state
  const landing = down ? from + passedTo - to : passedFrom
  const text = doc.sliceString(from, to)
  const levels = passedText.trim() ? indentationColumn(state, passedText) - indentationColumn(state, text) : 0
  // Deeper lines below an unfinished `if (a > )` would count as its body.
  const level = levels === 0 ? swapped
    : swapped.update({ changes: indentationChanges(swapped, landing, text, levels), filter: false }).state
  const before = properColumn(state, from)
  const after = properColumn(level, landing)
  // Below a block whose `}` is missing, lines can stand where they belong after leaving it.
  const isPlaced = before === after || indentationColumn(state, doc.lineAt(from).text) === after
  const reindent = swapped.changes(before === null || after === null || isPlaced
    ? [] : indentationChanges(swapped, landing, text, after - before))
  return {
    area: { first: Math.min(moved.first, passed.first), last: Math.max(moved.last, passed.last) },
    changes: swap.compose(reindent),
    // A selection of whole lines ends on the line below them, which is not the line it was before. Blank lines at its
    // ends stay behind.
    place: (position) => (
      reindent.mapPos(Math.min(landing + Math.min(Math.max(position, from), to + 1) - from, swapped.doc.length), 1)
    ),
  }
}

function moveJavaStatement(view: EditorView, down: boolean): boolean {
  const { state } = view
  if (state.readOnly) return false
  const { doc, selection } = state
  const blocks = selectedBlocks(state)
  const moves = blocks.map((block) => planMove(state, block, down))
  if (moves.every((move) => move === null)) return down ? moveLineDown(view) : moveLineUp(view)
  const moved = moves.flatMap((move) => (move ? [moveLines(state, move, down)] : []))
  // Moves that depend on each other have no result that is right for all of them.
  if (moved.length < moves.length || moved.some(({ area }, index) => index > 0 && area.first <= moved[index - 1].area.last)) {
    return true
  }
  const changes = moved.reduce((all, move) => all.compose(move.changes.map(all)), ChangeSet.empty(doc.length))
  if (changes.empty) return true

  const shifts = moved.map((_move, index) => moved.slice(0, index)
    .reduce((shift, { changes: above }) => shift + above.newLength - above.length, 0))
  view.dispatch({
    changes,
    selection: EditorSelection.create(selection.ranges.map((range) => {
      const line = doc.lineAt(range.from).number
      const index = blocks.findIndex(({ last }) => line <= last)
      const place = (position: number): number => moved[index].place(position) + shifts[index]
      return EditorSelection.range(place(range.anchor), place(range.head))
    }), selection.mainIndex),
    scrollIntoView: true,
    userEvent: 'move.line',
    annotations: isolateHistory.of('full'),
  })
  return true
}

function indentationChanges(state: EditorState, from: number, text: string, columns: number): ChangeSpec[] {
  const shifted = shiftJavaLines(state, text, columns)
  let position = from
  return text.split('\n').map((line, index) => {
    const lineFrom = position
    position += line.length + 1
    const code = line.trimStart().length
    return { from: lineFrom, to: lineFrom + line.length - code, insert: shifted[index].slice(0, shifted[index].length - code) }
  })
}

/** Move the statements or members on the selected lines up, through the blocks around them. */
export function moveJavaStatementUp(view: EditorView): boolean {
  return moveJavaStatement(view, false)
}

/** Move the statements or members on the selected lines down, through the blocks around them. */
export function moveJavaStatementDown(view: EditorView): boolean {
  return moveJavaStatement(view, true)
}
