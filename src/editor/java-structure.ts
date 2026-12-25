/** A comment or literal, with offsets into the source it was read from. */
export interface JavaToken {
  from: number
  to: number
  kind: 'lineComment' | 'blockComment' | 'textBlock' | 'string' | 'character'
  /** False when the closing delimiter is missing. Always true for a line comment. */
  closed: boolean
}

export interface JavaScan {
  /**
   * The source with comments blanked and literals replaced by one name of the
   * same length, so that brackets and `;` in it are always code.
   */
  code: string
  tokens: JavaToken[]
}

// Unlike a parser, this reads an unclosed string or character only to its line end.
const COMMENT_OR_LITERAL = /\/\/[^\r\n]*|\/\*[^]*?(\*\/|$)|"""(?:\\[^]|[^\\])*?("""|$)|"(?:\\.|[^"\\\r\n])*("?)|'(?:\\.|[^'\\\r\n])*('?)/g

export function scanJava(source: string): JavaScan {
  const tokens: JavaToken[] = []
  const code = source.replace(COMMENT_OR_LITERAL, (
    text: string, comment?: string, block?: string, string?: string, character?: string, from?: number,
  ) => {
    const kind = text.startsWith('//') ? 'lineComment'
      : text.startsWith('/*') ? 'blockComment'
        : block !== undefined ? 'textBlock'
          : string !== undefined ? 'string' : 'character'
    tokens.push({
      from: from!,
      to: from! + text.length,
      kind,
      closed: kind === 'lineComment' || Boolean(comment ?? block ?? string ?? character),
    })
    return kind === 'lineComment' || kind === 'blockComment'
      ? text.replace(/[^\r\n]/g, ' ')
      : '$'.repeat(text.length)
  })
  return { code, tokens }
}

/** Return the comment or literal around a position; the end of an unclosed one is inside it. */
export function javaTokenAround(scan: JavaScan, position: number): JavaToken | null {
  return scan.tokens.find((token) => token.from < position && (position < token.to
    || (position === token.to && (token.kind === 'lineComment' || !token.closed)))) ?? null
}

/** How many `{` lack a `}` in the whole source; negative when `}` are left over. */
export function unclosedJavaBraces(code: string): number {
  let depth = 0
  for (const character of code) {
    if (character === '{') depth += 1
    else if (character === '}') depth -= 1
  }
  return depth
}

export interface JavaBrace {
  holds: 'statements' | 'members' | 'cases' | 'values'
  /** The braces belong to an expression, which goes on after the `}`. */
  expression: boolean
}

const CLOSING: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

function openingParenthesis(code: string, close: number): number {
  let depth = 0
  for (let index = close; index >= 0; index -= 1) {
    if (code[index] === ')') depth += 1
    else if (code[index] === '(' && (depth -= 1) === 0) return index
  }
  return -1
}

/** Tell what the `{` at an offset of masked code opens, judging by the code before it. */
export function javaBraceAt(code: string, open: number): JavaBrace {
  const before = code.slice(0, open).trimEnd()
  const last = before.at(-1) ?? ''
  if (before.endsWith('->')) {
    const segment = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}')) + 1)
    return { holds: 'statements', expression: !/^\s*(?:case|default)\b/.test(segment) }
  }
  if (last !== '' && '=],(['.includes(last)) return { holds: 'values', expression: true }
  if (last === '{') {
    return javaBraceAt(code, before.length - 1).holds === 'values'
      ? { holds: 'values', expression: true }
      : { holds: 'statements', expression: false }
  }
  if (last === ')') {
    const header = code.slice(0, Math.max(0, openingParenthesis(code, before.length - 1))).trimEnd()
    if (/\bswitch$/.test(header)) {
      return { holds: 'cases', expression: /(?:[=(,?:]|->|\breturn|\byield)$/.test(header.slice(0, -6).trimEnd()) }
    }
    if (/\bnew\s+[\w$.\s]+(?:<[^;{}()]*>\s*)?$/.test(header)) return { holds: 'members', expression: true }
  }
  const segment = before.slice(Math.max(before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('}')) + 1)
  return { holds: /\b(?:class|interface|enum|record)\s+[\w$]/.test(segment) ? 'members' : 'statements', expression: false }
}

/** Return the `{` whose braces surround a position, or -1 at the top level. */
export function enclosingJavaBrace(code: string, position: number): number {
  let depth = 0
  for (let index = position - 1; index >= 0; index -= 1) {
    if (code[index] === '}') depth += 1
    else if (code[index] === '{' && (depth -= 1) < 0) return index
  }
  return -1
}

/** Return the `}` for a `{`, or -1 when it is missing. */
export function closingJavaBrace(code: string, open: number): number {
  let depth = 0
  for (let index = open; index < code.length; index += 1) {
    if (code[index] === '{') depth += 1
    else if (code[index] === '}' && (depth -= 1) === 0) return index
  }
  return -1
}

/** The `(` of a `for` or `try` header that a `;` separates the parts of. */
function headerOfSemicolon(code: string, semicolon: number): number {
  let depth = 0
  let semicolons = 1
  for (let index = semicolon - 1; index >= 0; index -= 1) {
    const character = code[index]
    if (character === ')' || character === ']') depth += 1
    else if (character === '(' || character === '[') {
      if (depth === 0) return character === '(' && isStatementListHeader(code, index) ? index : -1
      depth -= 1
    } else if (character === '{' || character === '}') return -1
    else if (character === ';' && depth === 0 && (semicolons += 1) > 2) return -1
  }
  return -1
}

/** Whether a `(` opens the header of a `for` or `try`, the only parentheses that hold a `;`. */
export function isStatementListHeader(code: string, parenthesis: number): boolean {
  return /\b(?:for|try)\s*$/.test(code.slice(Math.max(0, parenthesis - 12), parenthesis))
}

/** Whether the code after a closed block still belongs to the statement of that block. */
export function continuesJavaBlock(code: string, open: number, after: string): boolean {
  return /^\s*(?:else|catch|finally)\b/.test(after)
    || (/^\s*while\b/.test(after) && /\bdo\s*$/.test(code.slice(Math.max(0, open - 12), open)))
}

export interface JavaStatementStart {
  from: number
  /** Offsets of the brackets still open at the position, outermost first. */
  open: number[]
}

/** Find where the statement or member around a position starts, not looking before `limit`. */
export function javaStatementStart(code: string, position: number, limit = 0): JavaStatementStart {
  const closers: number[] = []
  const open: number[] = []
  let index = position
  while (index > limit) {
    index -= 1
    const character = code[index]
    if (character === ')' || character === ']' || character === '}') {
      closers.push(index)
    } else if (character === '(' || character === '[' || character === '{') {
      const closer = closers.pop()
      if (closer === undefined) {
        if (character === '{' && javaBraceAt(code, index).holds !== 'values') return { from: index + 1, open }
        open.unshift(index)
      } else if (code[closer] !== CLOSING[character]) {
        return { from: closer + 1, open }
      } else if (character === '{' && closers.length === 0 && !javaBraceAt(code, index).expression) {
        const after = code.slice(closer + 1, position)
        if (after.trim() !== '' && !continuesJavaBlock(code, index, after)) return { from: closer + 1, open }
      }
    } else if (character === ';' && closers.length === 0) {
      const header = headerOfSemicolon(code, index)
      if (header < limit) return { from: index + 1, open }
      open.unshift(header)
      index = header
    }
  }
  return { from: limit, open }
}

export interface JavaStatementEnd {
  /** End of the statement's code, before a `;`, a body, and trailing spaces. */
  to: number
  stop: 'semicolon' | 'body' | 'none'
  /** Offset of the `;` or of the body's `{`. */
  at: number
  /** Offsets of the brackets still open there, outermost first. */
  open: number[]
}

const CONTINUATION_START = /^(?:[.?,)=*/%&|^<>{]|::?|->|!=|\+(?!\+)|-(?!-)|(?:instanceof|throws|extends|implements)\b)/
const UNFINISHED_END = /(?:[=*/%&|^<?,.([]|(?:^|[^+])\+|(?:^|[^-])-|->|\?[^:]*:|\b(?:new|throw|instanceof|extends|implements|throws))$/

/**
 * Find where the statement or member around a position ends. A missing `;` or
 * bracket ends it at a line end, unless the next line goes on with it.
 */
export function javaStatementEnd(
  code: string, position: number, openBefore: number[], from: number, singleLine = false,
): JavaStatementEnd {
  const open = [...openBefore]
  let to = position
  for (let index = position; index < code.length; index += 1) {
    const character = code[index]
    if (character === '\n' || character === '\r') {
      if (singleLine || !goesOnAfterLineEnd(code, index, from, to, open)) break
      continue
    }
    if (character === ' ' || character === '\t') continue
    if (character === ';') {
      if (open.length === 0 || !isStatementListHeader(code, open[open.length - 1])) {
        return { to, stop: 'semicolon', at: index, open }
      }
    } else if (character === '{') {
      const brace = javaBraceAt(code, index)
      if (!brace.expression) return { to, stop: 'body', at: index, open }
      const close = closingJavaBrace(code, index)
      if (brace.holds !== 'values' && close >= 0) index = close
      else open.push(index)
    } else if (character === '(' || character === '[') {
      open.push(index)
    } else if (character === ')' || character === ']' || character === '}') {
      if (open.length === 0 || CLOSING[code[open[open.length - 1]]] !== character) break
      open.pop()
    }
    to = index + 1
  }
  return { to, stop: 'none', at: -1, open }
}

function goesOnAfterLineEnd(code: string, lineEnd: number, from: number, to: number, open: number[]): boolean {
  const next = lineEnd + code.slice(lineEnd).search(/\S/)
  // The `*` that ends an import is no operator.
  if (next < lineEnd || /^\s*(?:import|package)\b/.test(code.slice(from, to))) return false
  if (open.length === 0) {
    return CONTINUATION_START.test(code.slice(next, next + 12)) || UNFINISHED_END.test(code.slice(from, to))
  }
  // Brackets that never close belong to a line that is still being written.
  const pending = [...open]
  for (let index = next; index < code.length; index += 1) {
    const character = code[index]
    if (character === '(' || character === '[') pending.push(index)
    else if (character === '{') {
      const brace = javaBraceAt(code, index)
      if (!brace.expression) return false
      const close = closingJavaBrace(code, index)
      if (close < 0) return false
      index = close
    } else if (character === ')' || character === ']' || character === '}') {
      // The `}` below an initializer without its own closes the block around it.
      if (CLOSING[code[pending.pop()!]] !== character
        || (character === '}' && unclosedJavaBraces(code) > 0)) return false
      if (pending.length === 0) return true
    } else if (character === ';' && !isStatementListHeader(code, pending[pending.length - 1])) return false
  }
  return false
}

export function closersFor(code: string, open: number[]): string {
  return open.map((at) => CLOSING[code[at]]).reverse().join('')
}

/** Return an offset on the line whose indentation the `}` for a `{` takes. */
export function javaBlockOwner(code: string, open: number): number {
  const before = code.slice(0, open).trimEnd()
  // No header stands above such a `{`, so that it has a place of its own.
  if (/(?:^|[{};,=([\]:])$/.test(before.slice(-1)) && code.slice(before.length, open).includes('\n')) return open
  if (before.endsWith(')')) return Math.max(0, openingParenthesis(code, before.length - 1))
  if (/\b(?:throws|extends|implements)\b[\w$\s,.<>?&]*$/.test(before)) {
    const { from } = javaStatementStart(code, before.length)
    return from + code.slice(from).search(/\S/)
  }
  return Math.max(0, before.length - 1)
}
