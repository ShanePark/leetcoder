import type { JavaRefactorChange, JavaSyntaxNode } from './types'
import { children, descendants, leadingIndent, lineBreakOf, lineStart, trailingComment } from './syntax'
import { JAVA_PRECEDENCE, javaOperandRun, requiredJavaPrecedence } from './operators'

type Node = JavaSyntaxNode

const PRIMITIVE = /^(?:byte|short|char|int|long|float|double|boolean)$/

export interface InlinedValue {
  text: string
  precedence: number
  /** The conversion the declaration made, when this use would not repeat it. */
  cast: string | null
}

/** Shifts and bitwise operators rank where few readers expect them, so `mask & (1 << i)` stays grouped. */
function mixesBitwiseOperators(source: string, access: Node, precedence: number): boolean {
  if (precedence > JAVA_PRECEDENCE.multiplicative) return false
  const run = javaOperandRun(source, access)
  const index = run ? run.operands.findIndex((operand) => operand.from === access.from && operand.to === access.to) : -1
  if (!run || index < 0) return false
  const bitwise = (level: number): boolean => level === JAVA_PRECEDENCE.shift
    || (JAVA_PRECEDENCE.bitOr <= level && level <= JAVA_PRECEDENCE.bitAnd)
  return [run.operators[index - 1], run.operators[index]].some((operator) => operator
    && operator.precedence !== precedence && (bitwise(operator.precedence) || bitwise(precedence)))
}

/** The value as it must be written in the place of `access`. */
export function inlinedText(source: string, access: Node, value: InlinedValue): string {
  let { text, precedence } = value
  if (value.cast) {
    // `(Integer) -x` subtracts, `(int) -x` negates.
    const operand = PRIMITIVE.test(value.cast) ? JAVA_PRECEDENCE.unary : JAVA_PRECEDENCE.postfix
    text = `(${value.cast}) ${precedence < operand ? `(${text})` : text}`
    precedence = JAVA_PRECEDENCE.unary
  }
  // `a-value` must not become `a--1`.
  const signed = /^[+-]/.test(text) && /[+-]$/.test(source.slice(0, access.from).trimEnd().slice(-1))
  return signed || precedence < requiredJavaPrecedence(source, access) || mixesBitwiseOperators(source, access, precedence)
    ? `(${text})` : text
}

function lineEnd(source: string, position: number): number {
  const length = source.slice(position).search(/[\r\n]/)
  return length < 0 ? source.length : position + length
}

/**
 * Removes a declarator together with the comma, line, or blank line that only
 * separated it. Comments inside the initializer travel with the value, so only
 * the ones around it stay behind.
 */
export function declaratorRemoval(source: string, declaration: Node, variable: Node, initializer: Node): JavaRefactorChange {
  const newline = lineBreakOf(source)
  const indent = leadingIndent(source, declaration.from)
  const keptComments = (from: number, to: number, followed: boolean): string => {
    const comments = descendants(declaration).filter((node) => ['LineComment', 'BlockComment'].includes(node.name)
      && from <= node.from && node.to <= to && !(initializer.from <= node.from && node.to <= initializer.to))
    return comments.map((node, index) => source.slice(node.from, node.to)
      + (index === comments.length - 1 && !followed ? '' : node.name === 'LineComment' ? newline + indent : ' ')).join('')
  }
  const remainder = source.slice(declaration.to, lineEnd(source, declaration.to))
  const followed = remainder.trim() !== ''
  const gap = followed ? remainder.length - remainder.trimStart().length : 0

  const declarators = children(declaration).filter((node) => node.name === 'VariableDeclarator')
  if (declarators.length === 1 && declaration.parent?.name === 'ForSpec') return { from: declaration.from, to: declaration.to, insert: ';' }
  const index = declarators.findIndex((node) => node.from === variable.from)
  if (index < declarators.length - 1) {
    const next = declarators[index + 1]
    return { from: variable.from, to: next.from, insert: keptComments(variable.from, next.from, true) }
  }
  if (index > 0) {
    const previous = declarators[index - 1]
    const end = children(declaration).find((node) => node.name === ';' && node.from >= variable.to)
    const comments = keptComments(previous.to, declaration.to, followed)
    // A kept line comment must not swallow the semicolon.
    if (comments) return { from: previous.to, to: declaration.to + gap, insert: `; ${comments}` }
    return { from: previous.to, to: end?.from ?? variable.to, insert: '' }
  }

  const comments = keptComments(declaration.from, declaration.to, followed)
  if (comments || followed) return { from: declaration.from, to: declaration.to + gap, insert: comments }
  const start = lineStart(source, declaration.from)
  const leading = source.slice(start, declaration.from)
  const end = declaration.to + remainder.length
  if (leading.trim()) return { from: start + leading.trimEnd().length, to: end, insert: '' }
  return { from: start, to: endOfRemovedLines(source, start, end), insert: '' }
}

/** Removes a member of a class together with the comments attached to it. */
export function memberRemoval(source: string, member: Node): JavaRefactorChange {
  let { from } = member
  for (let above = member.prevSibling; above && /Comment$/.test(above.name); above = above.prevSibling) {
    // A comment after other code on its line belongs to that code.
    if ((source.slice(above.to, from).match(/\n/g)?.length ?? 0) > 1 || source.slice(lineStart(source, above.from), above.from).trim()) break
    from = above.from
  }
  return linesRemoval(source, { from, to: member.to + trailingComment(source, member.to).length })
}

/** Removes a member or statement, with the lines and blank lines that only it needed. */
export function linesRemoval(source: string, { from, to }: { from: number; to: number }): JavaRefactorChange {
  const start = lineStart(source, from)
  const end = lineEnd(source, to)
  if (source.slice(start, from).trim() || source.slice(to, end).trim()) {
    return { from, to: to + /^[ \t]*/.exec(source.slice(to))![0].length, insert: '' }
  }
  // Blank lines only separate, so none stay at either end of a block.
  if (/^\s*\}/.test(source.slice(end))) return { from: start - /\s*$/.exec(source.slice(0, start))![0].length, to: end, insert: '' }
  const isFirst = /\{\s*$/.test(source.slice(0, start))
  return { from: start, to: isFirst ? lineStart(source, end + /^\s*/.exec(source.slice(end))![0].length) : endOfRemovedLines(source, start, end), insert: '' }
}

/** Blank lines on both sides of the removed lines merge into the larger group. */
function endOfRemovedLines(source: string, start: number, end: number): number {
  const above = source.slice(0, start).split(/\r\n|\r|\n/).slice(0, -1)
  let blankAbove = 0
  while (blankAbove < above.length && !above[above.length - 1 - blankAbove].trim()) blankAbove += 1
  // Alternates line text and line break, starting with the break that ends the removed lines.
  const below = source.slice(end).split(/(\r\n|\r|\n)/).slice(1)
  let position = end + (below[0]?.length ?? 0)
  for (let line = 1; line + 1 < below.length && blankAbove > 0 && !below[line].trim(); line += 2) {
    position += below[line].length + below[line + 1].length
    blankAbove -= 1
  }
  return position
}
