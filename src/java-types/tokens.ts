/** A flat token list with every `>` kept separate, so that generics close without splitting shifts. */
export interface JavaTokens {
  readonly count: number
  /** One of the `TOKEN_*` kinds; index `count` is the end-of-input token. */
  readonly kind: readonly number[]
  readonly text: readonly string[]
  readonly from: readonly number[]
  readonly to: readonly number[]
  /** Whether a line break stands between this token and the one before it. */
  readonly lineStart: readonly boolean[]
  readonly comments: readonly { from: number; to: number }[]
}

export const TOKEN_END = 0
export const TOKEN_NAME = 1
export const TOKEN_KEYWORD = 2
export const TOKEN_NUMBER = 3
export const TOKEN_STRING = 4
export const TOKEN_CHAR = 5
export const TOKEN_OPERATOR = 6

const KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const', 'continue', 'default',
  'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally', 'float', 'for', 'goto', 'if', 'implements',
  'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new', 'null', 'package', 'private', 'protected',
  'public', 'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
  'transient', 'true', 'try', 'void', 'volatile', 'while',
])

/** Stands for the name that is about to be typed. */
export const PLACEHOLDER = '$typed$'

/** Whether text can be a name that the user wrote. */
export function isIdentifier(text: string): boolean {
  return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(text) && !KEYWORDS.has(text) && !text.includes(PLACEHOLDER)
}

const THREE = new Set(['...', '<<='])
const TWO = new Set([
  '->', '::', '++', '--', '&&', '||', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '&=', '|=', '^=', '%=', '<<',
])

const NUMBER = /0[xX][\da-fA-F_]*(?:\.[\da-fA-F_]*)?(?:[pP][+-]?\d+)?[lLfFdD]?|0[bB][01_]*[lL]?|(?:\d[\d_]*(?:\.(?!\.)(?:\d[\d_]*)?)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?[lLfFdD]?/y
const NAME = /[A-Za-z_$\u00a1-\uffff][\w$\u00a1-\uffff]*/y

export function tokenizeJava(source: string): JavaTokens {
  const kind: number[] = []
  const text: string[] = []
  const from: number[] = []
  const to: number[] = []
  const lineStart: boolean[] = []
  const comments: { from: number; to: number }[] = []
  let index = 0
  let newLine = true
  const push = (tokenKind: number, end: number): void => {
    kind.push(tokenKind)
    text.push(source.slice(index, end))
    from.push(index)
    to.push(end)
    lineStart.push(newLine)
    newLine = false
    index = end
  }
  while (index < source.length) {
    const code = source.charCodeAt(index)
    if (code === 10 || code === 13) {
      newLine = true
      index += 1
      continue
    }
    if (code <= 32 || code === 0xa0 || code === 0xfeff) {
      index += 1
      continue
    }
    const char = source[index]
    const next = source[index + 1]
    if (char === '/' && next === '/') {
      let end = source.indexOf('\n', index)
      if (end < 0) end = source.length
      comments.push({ from: index, to: end })
      index = end
      continue
    }
    if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2)
      const end = close < 0 ? source.length : close + 2
      comments.push({ from: index, to: end })
      if (source.slice(index, end).includes('\n')) newLine = true
      index = end
      continue
    }
    if (char === '"') {
      push(TOKEN_STRING, source.startsWith('"""', index) ? textBlockEnd(source, index) : quotedEnd(source, index, '"'))
      continue
    }
    if (char === '\'') {
      push(TOKEN_CHAR, quotedEnd(source, index, '\''))
      continue
    }
    if ((code >= 48 && code <= 57) || (char === '.' && next >= '0' && next <= '9')) {
      NUMBER.lastIndex = index
      const match = NUMBER.exec(source)
      push(TOKEN_NUMBER, index + Math.max(1, match?.[0].length ?? 1))
      continue
    }
    NAME.lastIndex = index
    const name = NAME.exec(source)
    if (name) {
      push(KEYWORDS.has(name[0]) ? TOKEN_KEYWORD : TOKEN_NAME, index + name[0].length)
      continue
    }
    const length = THREE.has(source.slice(index, index + 3)) ? 3 : TWO.has(source.slice(index, index + 2)) ? 2 : 1
    push(TOKEN_OPERATOR, index + length)
  }
  const count = kind.length
  kind.push(TOKEN_END)
  text.push('')
  from.push(source.length)
  to.push(source.length)
  lineStart.push(true)
  return { count, kind, text, from, to, lineStart, comments }
}

/** An unterminated literal ends with its line. */
function quotedEnd(source: string, start: number, quote: string): number {
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index]
    if (char === quote) return index + 1
    if (char === '\n' || char === '\r') return index
    if (char === '\\' && source[index + 1] !== '\n' && source[index + 1] !== '\r') index += 1
  }
  return source.length
}

function textBlockEnd(source: string, start: number): number {
  for (let index = start + 3; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1
    else if (source.startsWith('"""', index)) return index + 3
  }
  return source.length
}
