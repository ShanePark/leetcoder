import { children, directChild, leadingIndent, lineBreakFor, lineStart, PUNCTUATION_NODES, statementEnd } from './analysis'
import type { JavaIntentionChange, JavaSyntaxNode } from './types'

/** The text of a type, and whether it stands for one that is not known. */
export interface JavaGeneratedType {
  type: string
  isGuess: boolean
}

export interface JavaGeneratedParameter extends JavaGeneratedType {
  name: string
}

/** The value a new variable or `return` starts with; null for `void`. */
export function defaultValueOf(type: string): string | null {
  if (type === 'void') return null
  if (type === 'boolean') return 'false'
  if (type === 'char') return "'\\0'"
  if (type === 'byte' || type === 'short' || type === 'int') return '0'
  if (type === 'long') return '0L'
  if (type === 'float') return '0.0f'
  if (type === 'double') return '0.0'
  return 'null'
}

export function indentationUnit(source: string, classBody: JavaSyntaxNode, fallback = '    '): string {
  const classIndent = leadingIndent(source, classBody.to - 1)
  const members = children(classBody).filter((child) => !PUNCTUATION_NODES.has(child.name))
  for (const member of members) {
    const indent = leadingIndent(source, member.from)
    if (indent.length > classIndent.length) return indent.slice(classIndent.length) || fallback
  }
  return fallback
}

export interface JavaGeneratedMember {
  text: string
  /** What the cursor selects in the end, relative to the text. */
  selection: { from: number; to: number }
  /** Generated names, and types that were not known, relative to the text. */
  fields: readonly { from: number; to: number }[]
}

/** The text of a method or constructor. */
export function memberText(
  source: string,
  member: {
    /** Modifiers and type parameters with a trailing space, such as `private static `. */
    modifiers: string
    /** Null for a constructor. */
    returnType: JavaGeneratedType | null
    name: string
    parameters: readonly JavaGeneratedParameter[]
    /** Null for a method without a body. */
    statements: readonly string[] | null
  },
  memberIndent: string,
  unit: string,
): JavaGeneratedMember {
  const lineBreak = lineBreakFor(source)
  const bodyIndent = memberIndent + unit
  const fields: { from: number; to: number }[] = []
  let text = memberIndent + member.modifiers
  const add = (part: string, isField: boolean): void => {
    if (isField) fields.push({ from: text.length, to: text.length + part.length })
    text += part
  }
  if (member.returnType) {
    add(member.returnType.type, member.returnType.isGuess)
    text += ' '
  }
  text += `${member.name}(`
  for (const [index, { type, isGuess, name }] of member.parameters.entries()) {
    if (index > 0) text += ', '
    add(type, isGuess)
    text += ' '
    add(name, true)
  }
  text += ')'
  if (!member.statements) {
    text += ';'
    return { text, selection: { from: text.length, to: text.length }, fields }
  }
  text += ` {${lineBreak}`
  const value = member.returnType && defaultValueOf(member.returnType.type)
  const statements = value ? [`return ${value};`] : member.statements
  // Without a statement, an indented blank line in the body is left for the cursor.
  text += bodyIndent + statements.join(lineBreak + bodyIndent)
  const to = text.length - (value ? 1 : 0)
  text += `${lineBreak}${memberIndent}}`
  return { text, selection: { from: to - (value?.length ?? 0), to }, fields }
}

/** Put a member below another one, with a blank line on both sides. */
export function insertionAfterMember(source: string, member: JavaSyntaxNode, generated: string): JavaIntentionChange {
  const lineBreak = lineBreakFor(source)
  const from = statementEnd(source, member)
  const existingLineBreak = /^[ \t]*(?:\r\n|\r|\n)/.exec(source.slice(from))?.[0] ?? ''
  const to = from + existingLineBreak.length
  const gap = existingLineBreak && /^[ \t]*[^\s}]/.test(source.slice(to, to + 200)) ? lineBreak : ''
  return { from, to, insert: `${lineBreak}${lineBreak}${generated}${lineBreak}${gap}` }
}

/** Put a member at the end of a class, below a blank line unless it is the first member. */
export function insertionBeforeClassClose(
  source: string,
  classBody: JavaSyntaxNode,
  generated: string,
): JavaIntentionChange {
  const lineBreak = lineBreakFor(source)
  const close = classBody.to - 1
  const closeLineStart = lineStart(source, close)
  const closePrefix = source.slice(closeLineStart, close)
  const classIndent = /^[ \t]*/.exec(closePrefix)?.[0] ?? ''
  const last = children(classBody).at(-2)
  const end = last ? statementEnd(source, last) : close
  const gap = last && last.name !== '{' ? source.slice(end, close).split(lineBreak).length - 1 : null
  // The first member of an enum ends the list of its constants.
  const isFirstOfEnum = classBody.name === 'EnumBody' && !directChild(classBody, 'EnumBodyDeclarations')
  const opening = !isFirstOfEnum ? '' : last?.name === 'LineComment' ? `${lineBreak}${leadingIndent(source, last.from)};` : ';'
  if (closePrefix.trim().length === 0 && !opening) {
    return {
      from: closeLineStart,
      to: close,
      insert: `${gap === 1 ? lineBreak : ''}${generated}${lineBreak}${classIndent}`,
    }
  }
  return {
    from: end,
    to: close,
    insert: `${opening}${lineBreak}${gap === null ? '' : lineBreak}${generated}${lineBreak}${classIndent}`,
  }
}
