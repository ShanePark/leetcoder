import type { EditorState } from '@codemirror/state'

import { maskJavaCommentsAndLiterals } from './source'

/**
 * What can be written at a position:
 * - `statement`: a new statement, including the single one after `if (…)`, `else`, or `case 1 ->`
 * - `member`: a declaration, in a type body or at the top level of the file, also after modifiers
 * - `expression`: anywhere else in code
 * - `none`: nothing a template or keyword fits, as in comments and literals, after `.`, `::`, or `@`,
 *   in an import, and among the constants of an enum
 */
export type JavaTemplateContext = 'statement' | 'member' | 'expression' | 'none'

interface Frame {
  open: '' | '(' | '[' | '{'
  from: number
  kind: 'file' | 'type' | 'enum' | 'block' | 'switch' | 'array' | 'group'
  /** Start of the statement, member, or switch rule being written directly inside this frame. */
  segment: number
  /** The last parenthesis closed directly inside this frame. */
  group: { from: number, to: number } | null
  /** Whether the closing brace also ends the statement around it, unlike that of a lambda or an array. */
  endsStatement: boolean
  /** A `for` or `try` header, where a semicolon does not mean that the closing parenthesis is missing. */
  header: boolean
  /** A switch whose rules yield a value. */
  value: boolean
  /** Whether the segment follows the arrow of a switch rule. */
  rule: boolean
}

const TYPE_HEADER = /(?<![\w$.])(class|interface|enum|record)\s+[A-Za-z_$]/
const MODIFIERS = /^(?:(?:@[\w$.]+(?:\s*\([^()]*\))?|public|private|protected|static|final|abstract|default|synchronized|native|strictfp|transient|volatile|sealed|non-sealed)(?:\s+|$))*$/
const SWITCH_LABEL = /^\s*(?:case\b|default\s*$)/
const STATEMENT_LABEL = /^\s*[A-Za-z_$][\w$]*\s*$/
// \u0001 stands for a masked literal.
const OPERAND_END = /(?:[\w$)\]}\u0001]|\+\+|--)$/
const OPERATOR_WORD_END = /(?<![\w$])(?:return|throw|new|case|yield|assert|instanceof|extends|implements|throws)$/

function frame(open: Frame['open'], from: number, kind: Frame['kind'], details: Partial<Frame> = {}): Frame {
  return {
    open,
    from,
    kind,
    segment: from + open.length,
    group: null,
    endsStatement: false,
    header: false,
    value: false,
    rule: false,
    ...details,
  }
}

/** Code before the parenthesis that ends at `end`, as `if` for `if (…)`. */
function groupOwner(code: string, parent: Frame, end: number): string | null {
  return parent.group?.to === end ? code.slice(parent.segment, parent.group.from).trimEnd() : null
}

function braceFrame(code: string, from: number, parent: Frame): Frame {
  const header = code.slice(parent.segment, from).trimEnd()
  if (parent.kind === 'array' || /[=\],(]$/.test(header) || (header.trim() === '' && parent.kind === 'group')) {
    return frame('{', from, 'array')
  }
  const owner = groupOwner(code, parent, parent.segment + header.length)
  if (owner !== null) {
    if (/(?<![\w$.])switch$/.test(owner)) {
      const before = owner.slice(0, -'switch'.length).trim()
      const value = before === ''
        ? parent.kind === 'group' || (parent.rule && parent.value)
        : !/(?:\)|(?<![\w$])(?:else|do))$/.test(before)
      return frame('{', from, 'switch', { value, endsStatement: !value })
    }
    if (/(?<![\w$.])new\s+[\w$.]+\s*(?:<[^;(){}=]*>)?$/.test(owner)) return frame('{', from, 'type')
    if (parent.kind === 'enum') return frame('{', from, 'type')
  } else if (parent.kind === 'enum') {
    return frame('{', from, 'type')
  }
  const type = TYPE_HEADER.exec(header)
  if (type) return frame('{', from, type[1] === 'enum' ? 'enum' : 'type', { endsStatement: true })
  return frame('{', from, 'block', { endsStatement: !header.endsWith('->') })
}

function closeFrame(frames: Frame[], open: Frame['open']): Frame | null {
  // A missing `)` must not swallow the brace after it, and a stray `)` closes no brace.
  let index = frames.length - 1
  while (index > 0 && frames[index].open !== open && (open === '{' || frames[index].open !== '{')) index -= 1
  if (index <= 0 || frames[index].open !== open) return null
  const closed = frames[index]
  frames.length = index
  return closed
}

/** The innermost bracket that is still open at the end of masked code. */
function enclosingFrame(code: string): Frame {
  const frames = [frame('', 0, 'file')]
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index]
    const current = frames[frames.length - 1]
    if (char === '(' || char === '[') {
      const header = char === '(' && /(?<![\w$.])(?:for|try)$/.test(code.slice(current.segment, index).trimEnd())
      frames.push(frame(char, index, 'group', { header }))
    } else if (char === '{') {
      frames.push(braceFrame(code, index, current))
    } else if (char === ')' || char === ']' || char === '}') {
      const closed = closeFrame(frames, char === ')' ? '(' : char === ']' ? '[' : '{')
      const parent = frames[frames.length - 1]
      if (closed?.open === '(') parent.group = { from: closed.from, to: index + 1 }
      if (closed?.endsStatement) {
        parent.segment = index + 1
        parent.rule = false
      }
    } else if (char === ';') {
      while (frames[frames.length - 1].kind === 'group' && !frames[frames.length - 1].header) frames.pop()
      const ended = frames[frames.length - 1]
      ended.segment = index + 1
      ended.rule = false
      if (ended.kind === 'enum') ended.kind = 'type'
    } else if (char === '>' && code[index - 1] === '-') {
      if (current.kind === 'switch' && SWITCH_LABEL.test(code.slice(current.segment, index - 1))) {
        current.segment = index + 1
        current.rule = true
      }
    } else if (char === ':' && code[index - 1] !== ':' && code[index + 1] !== ':') {
      const label = code.slice(current.segment, index)
      if ((current.kind === 'switch' && SWITCH_LABEL.test(label))
        || ((current.kind === 'switch' || current.kind === 'block') && STATEMENT_LABEL.test(label))) {
        current.segment = index + 1
      }
    }
  }
  return frames[frames.length - 1]
}

/** The context of a position, with what a template needs to know beyond it. */
export interface JavaTemplatePlace {
  context: JavaTemplateContext
  /** Nothing of the statement, member, or expression has been written before the position. */
  fresh: boolean
  /** Inside a type body rather than at the top level of the file. */
  inType: boolean
  /** The body of a lambda without braces, where a statement is written without its semicolon. */
  lambdaBody: boolean
}

/**
 * What a template or keyword typed at a position would be. The word that ends
 * there is ignored, so the answer is the same while its abbreviation is typed.
 * Reads the text instead of the syntax tree, which is unreliable around the
 * unfinished word and may not have been parsed this far yet.
 */
export function javaTemplatePlace(source: string, position: number): JavaTemplatePlace {
  const place = (context: JavaTemplateContext, details: Partial<JavaTemplatePlace> = {}): JavaTemplatePlace => (
    { context, fresh: false, inType: false, lambdaBody: false, ...details }
  )
  // The added letter is masked exactly when the position is inside a comment or literal.
  const masked = maskJavaCommentsAndLiterals(`${source.slice(0, position)}x`)
  if (!masked.endsWith('x')) return place('none')
  const word = /[\w$]*$/.exec(masked.slice(0, position))![0]
  const code = masked.slice(0, position - word.length)
  const before = code.trimEnd()
  if (/^\d/.test(word) || /(?:\.|::|@)$/.test(before)) return place('none')

  const current = enclosingFrame(code)
  if (current.kind === 'enum') return place('none')

  const lead = code.slice(current.segment).trim()
  const afterOperand = OPERAND_END.test(lead) && !OPERATOR_WORD_END.test(lead)
  const expression = place('expression', { fresh: !afterOperand, lambdaBody: lead.endsWith('->') })
  if (current.kind === 'group' || current.kind === 'array') return expression

  // Two operands in a row on different lines: the semicolon between them is still missing.
  const followsUnfinishedLine = afterOperand && code.slice(before.length).includes('\n')
  if (current.kind === 'file' || current.kind === 'type') {
    if (current.kind === 'file' && /^(?:import|package)\b/.test(lead)) return place('none')
    if (!MODIFIERS.test(lead) && !followsUnfinishedLine) return expression
    return place('member', { fresh: lead === '' || !MODIFIERS.test(lead), inType: current.kind === 'type' })
  }
  const statement = place('statement', { fresh: true })
  if (lead === '') return current.rule && current.value ? { ...expression, fresh: true } : statement
  if (/(?<![\w$.])(?:else|do)$/.test(lead)) return statement
  const owner = groupOwner(code, current, before.length)
  if (owner !== null && /(?<![\w$.])(?:if|for|while)$/.test(owner)) return statement
  return followsUnfinishedLine ? statement : expression
}

/** Which kind of template or keyword fits at a position. */
export function javaTemplateContext(state: EditorState, position: number): JavaTemplateContext {
  return javaTemplatePlace(state.doc.toString(), position).context
}
