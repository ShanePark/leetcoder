import {
  TOKEN_CHAR, TOKEN_KEYWORD, TOKEN_NAME, TOKEN_NUMBER, TOKEN_OPERATOR, TOKEN_STRING, tokenizeJava, type JavaTokens,
} from '../java-types/tokens'

/** Code of a statement or member that lacks something. */
export interface UnfinishedCode {
  from: number
  /** Up to the code behind it that is a statement or body of its own. */
  to: number
  /** The text from `from` to `to`, at the same length, with what is missing written over blanks. */
  completed: string
  /** The parser reads the code well without its semicolon. */
  isOnlySemicolon: boolean
}

export interface JavaStatementScan {
  unfinished: readonly UnfinishedCode[]
  /** Where statements and members start. */
  starts: ReadonlySet<number>
  ends: ReadonlySet<number>
  /** The closing brace of every body, by its opening one, as far as the pairs are sure. The end of the file stands for one that is still to come. */
  braces: ReadonlyMap<number, number>
  /** Where the code of each `case … ->` starts, and whether its `switch` has a value. */
  cases: ReadonlyMap<number, boolean>
  /** A brace that has no partner, by the indentation of the lines, or -1. */
  oddBrace: number
}

/** Brackets that are open, or the file as a whole. */
interface Group {
  kind: 'body' | 'values' | '(' | '['
  /** Index of the opening token. */
  open: number
  /** Conditions of `?:` that still lack their `:`. */
  conditions: number
  /** How many `;` divide a `for` header. */
  dividers: number
  isEnhanced: boolean
}

/** A block, a class body, or the file as a whole. */
interface Body extends Group {
  kind: 'body'
  /** The first token of the current statement, or -1 between two statements. */
  start: number
  /** The first token of a header such as `if (a)` whose statement has not started, or -1. */
  header: number
  /** The token from which an edit counts: the start of the statement, or the last body inside it. */
  part: number
  /** Where the edits of the statement end, or -1 without any. */
  editedTo: number
  /** Whether something is missing in the header. */
  isHeaderEdited: boolean
  /** The constants of an enum. */
  isConstants: boolean
  /** The code of a lambda, an anonymous class, or a switch expression. */
  isExpression: boolean
  /** The first token of the statement that the body belongs to. */
  owner: number
}

/** What code lacks before the next token. */
interface Missing {
  /** The last token that stays. */
  last: number
  text: string
  /** Tokens that are left out. */
  dropped: number[]
}

const MODIFIERS = new Set([
  'abstract', 'final', 'native', 'private', 'protected', 'public', 'static', 'strictfp', 'synchronized', 'transient', 'volatile',
])
const PRIMITIVES = new Set(['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'void'])
/** Words that no modifier or annotation can stand before. */
const CODE_WORDS = new Set([
  'assert', 'break', 'case', 'catch', 'continue', 'default', 'do', 'else', 'finally', 'for', 'if', 'import', 'package', 'return',
  'throw', 'try', 'while',
])
/** Words that never stand inside an expression, so a line that starts with one starts a statement or member. */
const STATEMENT_WORDS = new Set([
  ...CODE_WORDS, 'abstract', 'class', 'enum', 'interface', 'native', 'private', 'protected', 'public', 'static', 'transient', 'volatile',
])
const HEADERS = new Set(['if', 'for', 'while'])
/** Words whose parentheses stand before a body. */
const BODY_HEADERS = new Set([...HEADERS, 'switch', 'synchronized', 'catch', 'try'])
/** What can stand at the end only while something is missing, and says nothing without it. */
const DROPPED_ENDS = new Set([',', '.', '::', '...', '@', 'extends', 'implements', 'instanceof', 'new', 'throws'])
const OPENING: Record<string, string> = { ')': '(', ']': '[', '}': 'values' }

/** Find the statements of a file by its tokens, brackets, and lines, which half a statement cannot confuse as it does the parser. */
export function scanJavaStatements(source: string): JavaStatementScan {
  return new StatementScanner(source).scan()
}

class StatementScanner {
  private readonly tokens: JavaTokens
  /** The source as it is completed. */
  private readonly characters: string[]
  private readonly unfinished: UnfinishedCode[] = []
  private readonly starts = new Set<number>()
  private readonly ends = new Set<number>()
  private readonly cases = new Map<number, boolean>()
  private readonly pairs: { open: number; close: number; isAligned: boolean }[] = []
  private readonly groups: Group[] = []
  /** The opening bracket of every closed one. */
  private readonly openings = new Map<number, number>()
  private readonly dropped = new Set<number>()
  /** Where a bracket or semicolon ends that had to make place for what is missing before it. */
  private readonly moved = new Map<number, number>()
  private surplus = -1

  constructor(private readonly source: string) {
    this.tokens = tokenizeJava(source)
    this.characters = source.split('')
    this.pushBody(-1, false, false)
  }

  scan(): JavaStatementScan {
    const { count, from, lineStart } = this.tokens
    for (let index = 0; index < count; index += 1) {
      if (lineStart[index] && this.beginsStatement(index)) this.finish(index)
      this.read(index)
    }
    if (this.body.start >= 0) this.finish(count)

    const unclosed = this.body.open
    const isBalanced = unclosed < 0 && this.surplus < 0
    const isSure = ({ isAligned }: { isAligned: boolean }): boolean => isBalanced || isAligned
    const odd = this.pairs.filter((pair) => !isSure(pair)).sort((left, right) => right.open - left.open)[0]
    const braces = new Map(this.pairs.filter(isSure).map(({ open, close }) => [from[open], from[close]]))
    if (!odd && this.surplus < 0) for (const { open, kind } of this.groups) if (kind === 'body' && open >= 0) braces.set(from[open], this.source.length)
    return {
      unfinished: this.unfinished,
      starts: this.starts,
      ends: this.ends,
      cases: this.cases,
      braces,
      oddBrace: isBalanced ? -1 : from[odd ? (unclosed < 0 ? odd.close : odd.open) : Math.max(unclosed, this.surplus)],
    }
  }

  // --- brackets and statements ---------------------------------------------------

  private get top(): Group {
    return this.groups.at(-1)!
  }

  private get body(): Body {
    return this.groups[this.innermost('body')] as Body
  }

  /** The index of the innermost group of some kinds. The file as a whole is a body. */
  private innermost(...kinds: string[]): number {
    let index = this.groups.length - 1
    while (!kinds.includes(this.groups[index].kind)) index -= 1
    return index
  }

  private text(index: number): string {
    return index < 0 ? '' : this.tokens.text[index]
  }

  private push(kind: Group['kind'], open: number): void {
    this.groups.push({ kind, open, conditions: 0, dividers: 0, isEnhanced: false })
  }

  private pushBody(open: number, isExpression: boolean, isConstants: boolean): void {
    const owner = open < 0 ? -1 : isExpression ? open : this.firstOf(this.body)
    const body: Body = {
      kind: 'body', open, conditions: 0, dividers: 0, isEnhanced: false,
      start: -1, header: -1, part: -1, editedTo: -1, isHeaderEdited: false, isConstants, isExpression, owner,
    }
    this.groups.push(body)
  }

  private firstOf(body: Body): number {
    return body.header >= 0 ? body.header : body.start
  }

  private endStatement(body: Body, end: number, isOnlySemicolon = false): void {
    this.keepEdits(body, end, isOnlySemicolon)
    this.ends.add(end)
    body.start = -1
    body.header = -1
    body.part = -1
    body.conditions = 0
  }

  private read(index: number): void {
    const text = this.text(index)
    if (text === '}') return this.closeBrace(index)
    const { body, top } = this
    if (top === body && body.start < 0 && text !== ';') {
      if (body.part < 0) body.part = index
      if (text === 'else' || text === 'do') {
        if (text === 'do') this.starts.add(this.tokens.from[index])
        body.header = index
        body.isHeaderEdited = false
        return
      }
      body.start = index
      this.starts.add(this.tokens.from[index])
    }
    switch (text) {
      case '{': return this.openBrace(index)
      case '(':
      case '[': return this.push(text, index)
      case ')':
      case ']': return this.closeBracket(index)
      case ';': return this.readSemicolon(index)
      case ',':
        if (top.kind !== 'body' || !body.isConstants) this.complete(index, top)
        return
      case '?':
        if (!this.isWildcard(index)) top.conditions += 1
        return
      case ':': return this.readColon(index)
      case '->':
        if (top === body && this.isCase(body.start)) this.readCase(index)
    }
  }

  /** End the label of `case 1 -> …`, which the parser does not know. It takes `default -> {` for a declaration, together with the brace. */
  private readCase(arrow: number): void {
    const { body, characters, tokens } = this
    this.cases.set(tokens.from[arrow + 1], body.isExpression)
    if (this.text(body.start) === 'default') {
      characters[tokens.from[arrow]] = ':'
      characters[tokens.from[arrow] + 1] = ' '
      body.editedTo = tokens.to[arrow]
    }
    this.endStatement(body, tokens.to[arrow])
  }

  /** Whether a `?` stands for a type, as in `List<?>`. */
  private isWildcard(index: number): boolean {
    return /^[<,]$/.test(this.text(index - 1))
  }

  private isCase(index: number): boolean {
    return this.text(index) === 'case' || this.text(index) === 'default'
  }

  private isForHeader(group: Group): boolean {
    return group.kind === '(' && this.text(group.open - 1) === 'for'
  }

  private readColon(index: number): void {
    const { body, top } = this
    if (top.conditions > 0) {
      this.complete(index, top)
      top.conditions -= 1
    } else if (top === body && (this.isCase(body.start) || index === body.start + 1)) this.endStatement(body, this.tokens.to[index])
    else if (this.isForHeader(top)) top.isEnhanced = true
  }

  private readSemicolon(index: number): void {
    const { body, top } = this
    if (top === body) {
      if (body.start >= 0 && !body.isConstants) this.complete(index, body)
      this.endStatement(body, this.tokens.to[index])
      body.isConstants = false
    } else if ((this.isForHeader(top) && top.dividers < 2) || (top.kind === '(' && this.text(top.open - 1) === 'try')) {
      if (!/^[(;]$/.test(this.text(index - 1))) this.complete(index, top)
      top.dividers += 1
    } else {
      this.finish(index)
    }
  }

  private openBrace(index: number): void {
    const { body } = this
    let { top } = this
    const before = this.text(index - 1)
    if (/^[=,([\]]$/.test(before) || (before === '{' && top.kind === 'values')) return this.push('values', index)
    const owner = before === ')' ? this.openings.get(index - 1)! - 1 : index - 1
    const isSwitch = this.text(owner) === 'switch'
    const isCreation = before === ')' && this.isCreation(owner)
    if (top.kind === '(' && this.isOperandEnd(index - 1) && !isCreation && !isSwitch) {
      const outer = this.groups[this.groups.indexOf(body) + 1]
      if (BODY_HEADERS.has(this.text(outer.open - 1))) {
        this.complete(index, body)
        this.groups.length = this.groups.indexOf(body) + 1
        top = body
      }
    }
    const isExpression = top !== body || (before === '->' && body.start < index) || (isSwitch && owner !== body.start) || isCreation
    // Without knowing its value, the parser reads the braces of `x = switch (y) { … }` as a statement of their own.
    if (isSwitch && isExpression) this.starts.add(this.tokens.from[index])
    this.keepEdits(body, this.tokens.from[index])
    this.pushBody(index, isExpression, !isExpression && this.tokens.text.slice(body.start, index).includes('enum'))
  }

  /** Whether the name that ends at a token follows `new`. */
  private isCreation(end: number): boolean {
    return this.text(this.beforeType(end)) === 'new'
  }

  /** The token before the class name that ends at a token. */
  private beforeType(end: number): number {
    let index = end
    while (this.isTypePart(index)) index -= 1
    return index
  }

  private closeBracket(index: number): void {
    const opening = OPENING[this.text(index)]
    const match = this.innermost(opening, 'body')
    const group = this.groups[match]
    if (group.kind === 'body') return this.drop(index)
    if (opening === '[' && group.open === index - 1 && this.isEmptyIndex(group.open)) {
      this.drop(group.open)
      this.drop(index)
    } else if (!(opening === 'values' && this.text(index - 1) === ',')) {
      this.complete(index, group)
    }
    this.groups.length = match
    this.openings.set(index, group.open)
    const { body, top } = this
    if (top === body && opening === '(' && group.open - 1 === body.start && HEADERS.has(this.text(body.start))) {
      const header = body.start
      body.isHeaderEdited = body.editedTo >= 0
      this.endStatement(body, this.tokens.to[index])
      body.header = header
    }
  }

  /** Whether `[]` stands behind a value and not in the type of a declaration, as in `a[] = 3`. */
  private isEmptyIndex(open: number): boolean {
    let index = open - 1
    while (this.text(index) === ']') index = this.openings.get(index)! - 1
    if (this.tokens.kind[index] !== TOKEN_NAME || /^\p{Lu}/u.test(this.text(index))) return false
    const before = index - 1
    return !/^(?:[>\]]|new)$/.test(this.text(before)) && this.tokens.kind[before] !== TOKEN_NAME && !PRIMITIVES.has(this.text(before))
      && !(this.text(before) === ',' && this.top.open < 0)
  }

  private closeBrace(index: number): void {
    let match = this.innermost('values', 'body')
    if (this.groups[match].kind === 'values') {
      if (!this.tokens.lineStart[index] || this.closesValues(index)) return this.closeBracket(index)
      match = this.innermost('body')
    }
    const body = this.groups[match] as Body
    if (body.open < 0) {
      this.surplus = index
      return
    }
    if (match < this.groups.length - 1 || (!body.isConstants && this.firstOf(body) >= 0)) this.finish(index)
    this.groups.length = match
    this.openings.set(index, body.open)
    const indentation = this.indentation(index)
    const isAligned = !this.tokens.lineStart[index] || indentation === this.indentation(body.open)
      || (body.owner >= 0 && indentation === this.indentation(body.owner))
    this.pairs.push({ open: body.open, close: index, isAligned })
    const parent = this.body
    this.ends.add(this.tokens.to[index])
    if (body.isExpression) parent.part = index
    else this.endStatement(parent, this.tokens.to[index])
  }

  /** Whether a `}` at the start of a line ends an array and not the code around it. */
  private closesValues(index: number): boolean {
    let next = index + 1
    while (this.text(next) === '}') next += 1
    return /^[;,.)\]]$/.test(this.text(next))
  }

  // --- where the next statement starts -----------------------------------------------

  /** Whether the first token of a line starts a statement although the one before has not ended. */
  private beginsStatement(index: number): boolean {
    const { body, top } = this
    const text = this.text(index)
    if (text === '}' || text === '{') return false
    if (body.start < 0) return body.header >= 0 && body.isHeaderEdited && this.indentation(index) <= this.indentation(body.header)
    if (this.isPrefix(body.start, index)) return CODE_WORDS.has(text)
    if (STATEMENT_WORDS.has(text)) return true
    const canStart = this.tokens.kind[index] === TOKEN_NAME || PRIMITIVES.has(text)
      || /^(?:final|synchronized|switch|this|super|new|\(|\+\+|--|@)$/.test(text)
    if (!canStart || body.isConstants || !this.isWhole(index)) return false
    if (index > top.open + 1 && this.isDeclaration(index)) return true
    if (top !== body && !(this.isForHeader(top) && top.dividers < 2)) return true
    if (top === body && this.isOperandEnd(index - 1) && text !== '(') return true
    return this.indentation(index) <= this.indentation(body.start)
  }

  /** Whether a type and a name stand at a token, which no expression goes on with. */
  private isDeclaration(index: number): boolean {
    let next = index + 1
    if (this.text(next) === '<') {
      let depth = 0
      do {
        if (this.text(next) === '<') depth += 1
        else if (this.text(next) === '>') depth -= 1
        next += 1
      } while (depth > 0 && this.isTypePart(next))
    }
    while (this.text(next) === '[' && this.text(next + 1) === ']') next += 2
    return (this.tokens.kind[index] === TOKEN_NAME || PRIMITIVES.has(this.text(index)))
      && this.tokens.kind[next] === TOKEN_NAME && /^[=;(]$/.test(this.text(next + 1))
  }

  /** Whether tokens are only modifiers and annotations. */
  private isPrefix(from: number, to: number): boolean {
    let index = from
    while (index < to) {
      if (MODIFIERS.has(this.text(index))) index += 1
      else if (this.text(index) === '@') {
        index += 2
        while (this.text(index) === '.') index += 2
        if (this.text(index) === '(') {
          for (let depth = 0; index < to; index += 1) {
            if (this.text(index) === '(') depth += 1
            else if (this.text(index) === ')' && (depth -= 1) === 0) break
          }
          index += 1
        }
      } else return false
    }
    return index === to
  }

  /** Whether a line reads as the start of a statement of its own, and not as the rest of one with a `)` for an earlier `(`. */
  private isWhole(index: number): boolean {
    const open: number[] = []
    let closed = -1
    for (let next = index; next < this.tokens.count; next += 1) {
      const text = this.text(next)
      if (text === '{' && open.length === 0 && this.text(next - 1) === ')' && !this.isCreation(closed - 1)) return true
      if (text === '(' || text === '[' || text === '{') open.push(next)
      else if (text === '}' && open.length === 0) return this.top.kind !== 'values' || !this.closesValues(next)
      else if (text === ')' || text === ']' || text === '}') {
        if (open.length === 0) return false
        closed = open.pop()!
      } else if (open.length === 0) {
        if (text === ';') return true
      } else if (this.text(open.at(-1)!) !== '{' && this.tokens.lineStart[next] && STATEMENT_WORDS.has(text)) return true
    }
    return true
  }

  private isOperandEnd(index: number): boolean {
    const text = this.text(index)
    const kind = this.tokens.kind[index]
    return kind === TOKEN_NAME || kind === TOKEN_NUMBER || kind === TOKEN_STRING || kind === TOKEN_CHAR
      || /^(?:[)\]}]|\+\+|--|this|super|null|true|false|class)$/.test(text) || (text === 'new' && this.text(index - 1) === '::')
  }

  private indentation(index: number): number {
    const from = this.tokens.from[index]
    const line = this.source.lastIndexOf('\n', from - 1) + 1
    return /^[ \t]*/.exec(this.source.slice(line, from))![0].replaceAll('\t', '    ').length
  }

  // --- what is missing ----------------------------------------------------------------

  /** End the statement before a token, together with the brackets that it leaves open. */
  private finish(next: number): void {
    const { body } = this
    const isEnded = this.text(next) === ';'
    const missing = this.missingBefore(next, body)
    this.ends.add(this.tokens.to[missing.last])
    const isWhole = missing.text === '' && missing.dropped.length === 0 && body.start >= 0 && body.editedTo < 0
    const ending = this.ending(body, missing)
    missing.text += ending
    this.write(missing, next, isEnded)
    this.groups.length = this.groups.indexOf(body) + 1
    this.endStatement(body, isEnded ? this.tokens.to[next] : this.tokens.from[next], isWhole && missing.text === ';')
  }

  /** Complete the code of a group before the bracket, comma, or semicolon that follows it. */
  private complete(next: number, group: Group): void {
    const text = this.text(next)
    const missing = this.missingBefore(next, group)
    if (text === ')') this.fillParentheses(group, missing)
    else if (text === ',' && missing.last === group.open) missing.dropped.push(next)
    else if (text === ';' && group.kind === 'body') {
      const ending = this.ending(group as Body, missing)
      missing.text += ending.replace(/;$/, '')
    }
    this.write(missing, next, true)
    if (text !== ':') group.conditions = 0
  }

  private missingBefore(next: number, outer: Group): Missing {
    const missing: Missing = { last: this.lastBefore(next), text: '', dropped: [] }
    this.completeOperand(missing, next)
    for (let index = this.groups.length - 1; this.groups[index] !== outer; index -= 1) {
      const group = this.groups[index]
      const isEmpty = missing.last === group.open && missing.text === ''
      this.addConditions(group, missing)
      if (group.kind === 'values') missing.text += '}'
      else if (group.kind === '[') missing.text += isEmpty && !this.isArrayType(group.open) ? '0]' : ']'
      else if (isEmpty && this.text(group.open - 1) === 'try') {
        missing.dropped.push(group.open)
        missing.last = this.lastBefore(group.open)
      } else {
        this.fillParentheses(group, missing)
        missing.text += ')'
        if (missing.last === group.open + 1 && this.isPrimitiveCast(group.open)) missing.text += '0'
      }
    }
    if (this.text(next) !== ':') this.addConditions(outer, missing)
    return missing
  }

  /** The token before another one, without those that are left out. */
  private lastBefore(next: number): number {
    let index = next - 1
    while (this.dropped.has(index)) index -= 1
    return index
  }

  /** Complete the last operand, or leave out the comma or dot that asks for another one. */
  private completeOperand(missing: Missing, next: number): void {
    const { body, top } = this
    const { kind } = this.tokens
    const start = top === body ? this.firstOf(body) : top.open + 1
    if (missing.last < start) return
    const literal = this.text(missing.last)
    if ((kind[missing.last] === TOKEN_STRING || kind[missing.last] === TOKEN_CHAR) && !/^(?:"(?:\\.|[^\\])*"|'(?:\\.|[^\\])*')$/s.test(literal)) {
      missing.text = literal === "'" ? "0'" : literal[0]
      return
    }
    while (missing.last >= start && this.isLeftOut(missing.last, next)) {
      if (this.text(missing.last) === '?') top.conditions -= 1
      missing.dropped.push(missing.last)
      missing.last = this.lastBefore(missing.last)
    }
    const { last } = missing
    const text = this.text(last)
    if (last < start) return
    if (text === 'throw' || text === 'assert' || text === 'case') missing.text = '(0)'
    else if (text === ')') missing.text = this.isPrimitiveCast(last - 2) ? '0' : ''
    else if (kind[last] === TOKEN_OPERATOR && !this.isOperandEnd(last) && !/^[;{]$/.test(text)
      && !(text === '>' && this.endsType(last)) && !(text === '*' && this.text(last - 1) === '.') && !(text === '?' && this.isWildcard(last))) {
      missing.text = '0'
    } else if (this.text(next) !== ',' && this.text(last - 1) === 'new' && PRIMITIVES.has(text)) missing.text = '[0]'
    else if (this.text(next) !== ',' && (kind[last] === TOKEN_NAME || text === '>')) {
      const before = this.beforeType(last)
      // The size in `new int[n` is no class name, and its `new` stands outside the brackets.
      if (before < start || this.text(before) !== 'new') return
      const type = this.tokens.text.slice(before, last + 1)
      const depth = type.filter((word) => word === '<').length - type.filter((word) => word === '>').length
      missing.text = `${'>'.repeat(Math.max(0, depth))}()`
    }
  }

  /** Whether a token at the end of the code says nothing without what is missing behind it. */
  private isLeftOut(index: number, next: number): boolean {
    const text = this.text(index)
    if (text === "''") return true
    if (text === '?') return this.text(next) !== ':' && !this.isWildcard(index)
    if (text === '<') return /^\p{Lu}/u.test(this.text(index - 1))
    // `var x =` says nothing about the type of `x` yet.
    if (text === '=') return this.text(index - 2) === 'var'
    return DROPPED_ENDS.has(text) && !this.isOperandEnd(index)
  }

  /** Whether a `>` closes type arguments. */
  private endsType(index: number): boolean {
    let depth = 0
    for (let position = index; position >= 0; position -= 1) {
      const text = this.text(position)
      if (text === '>') depth += 1
      else if (text === '<' && (depth -= 1) === 0) return true
      else if (!this.isTypePart(position)) return false
    }
    return false
  }

  private isTypePart(index: number): boolean {
    const text = this.text(index)
    return this.tokens.kind[index] === TOKEN_NAME || PRIMITIVES.has(text) || /^(?:[<>,.?&[\]]|extends|super)$/.test(text)
  }

  private addConditions(group: Group, missing: Missing): void {
    missing.text += ':0'.repeat(Math.max(0, group.conditions))
  }

  /** Add what is missing between parentheses. */
  private fillParentheses(group: Group, missing: Missing): void {
    if (group.kind !== '(') return
    const owner = this.text(group.open - 1)
    if (owner === 'for') {
      if (this.lacksName(group.open + 1, missing)) missing.text += ' $'
      if (group.isEnhanced) return
      // Without a condition the loop would never end.
      const hasCondition = group.dividers === 2 || (group.dividers === 1 && (this.text(missing.last) !== ';' || missing.text !== ''))
      missing.text += [';0;', hasCondition ? ';' : '0;', ''][group.dividers]
    } else if (this.isCall(group.open)) {
      if (this.lacksName(this.lastParameter(group.open, missing.last), missing)) missing.text += ' $'
    } else if (missing.last === group.open && missing.text === '' && owner !== 'catch' && owner !== 'try' && this.text(this.next(group.open)) !== '->') {
      missing.text = '0'
    }
  }

  /** The token behind parentheses that hold nothing. */
  private next(open: number): number {
    return this.text(open + 1) === ')' ? open + 2 : open + 1
  }

  /** Whether parentheses convert the value behind them to a primitive type. */
  private isPrimitiveCast(open: number): boolean {
    return this.text(open) === '(' && PRIMITIVES.has(this.text(open + 1)) && !this.isCall(open)
  }

  private isCall(open: number): boolean {
    return this.tokens.kind[open - 1] === TOKEN_NAME || /^(?:this|super|>)$/.test(this.text(open - 1))
  }

  /** Whether `[` is a part of a type such as `int[]`, and not of `new int[3]`. */
  private isArrayType(open: number): boolean {
    return PRIMITIVES.has(this.text(open - 1)) && this.text(open - 2) !== 'new'
  }

  private lastParameter(open: number, last: number): number {
    let start = open + 1
    for (let index = open + 1, depth = 0; index <= last; index += 1) {
      const text = this.text(index)
      if (/^[(<[{]$/.test(text)) depth += 1
      else if (/^[)>\]}]$/.test(text)) depth -= 1
      else if (text === ',' && depth === 0) start = index + 1
    }
    return start
  }

  /** Whether a declaration stops after its type. Adds the `>` that its type lacks. */
  private lacksName(from: number, missing: Missing): boolean {
    const { last } = missing
    if (missing.text !== '' && missing.text !== ']') return false
    let index = from
    let isDeclaration = false
    for (; index <= last && (MODIFIERS.has(this.text(index)) || this.text(index) === '@'); index += 1) {
      isDeclaration = true
      if (this.text(index) === '@') index += 1
    }
    if (index > last) return false
    const type = index
    let depth = 0
    for (; index <= last; index += 1) {
      const text = this.text(index)
      const isName = this.tokens.kind[index] === TOKEN_NAME
      if (isName && index > type && !/^(?:[.,<&]|extends|super)$/.test(this.text(index - 1))) return false
      if (text === '<') depth += 1
      else if (text === '>') depth -= 1
      if (text === '<' && !/^\p{Lu}/u.test(this.text(type))) return false
      if (text === '<' || text === ']' || PRIMITIVES.has(text)) isDeclaration = true
      else if (!isName && !/^(?:[.,<>&?[]|extends|super)$/.test(text)) return false
      if (text === ',' && depth === 0) return false
    }
    if (!isDeclaration || (depth > 0 && this.top.kind === '(')) return false
    missing.text += '>'.repeat(depth)
    return true
  }

  /** What ends the statement once its brackets are closed. */
  private ending(body: Body, missing: Missing): string {
    const { last } = missing
    let lead = body.start >= 0 ? body.start : body.header
    while (lead <= last && MODIFIERS.has(this.text(lead)) && this.text(lead + 1) !== '(') lead += 1
    const isBare = lead === last && missing.text === ''
    if (lead > last) {
      for (let index = this.firstOf(body); index <= last; index += 1) missing.dropped.push(index)
      return ''
    }
    switch (this.text(lead)) {
      case 'do':
        missing.dropped.push(lead)
        return ''
      case 'if':
      case 'while': return isBare ? '(0);' : ';'
      case 'for': return isBare ? '(;0;);' : ';'
      case 'switch':
      case 'synchronized': return isBare ? '(0){}' : '{}'
      case 'try':
      case 'catch':
      case 'finally':
      case 'class':
      case 'interface':
      case 'enum': return '{}'
      case 'case':
      case 'default': return ':'
      default: return this.lacksName(lead, missing) || (lead > body.start && isBare) ? ' $;' : ';'
    }
  }

  // --- writing it over blanks ------------------------------------------------------------

  private drop(index: number): void {
    const { body, characters, tokens } = this
    characters.fill(' ', tokens.from[index], tokens.to[index])
    this.dropped.add(index)
    body.editedTo = Math.max(body.editedTo, tokens.to[index])
  }

  /** Write what is missing before the next token. When that ends the code, it can make place for it. */
  private write({ last, text, dropped }: Missing, next: number, canMove: boolean): void {
    for (const index of dropped) this.drop(index)
    if (text === '') return
    const { body, characters, tokens } = this
    const places: number[] = []
    const closing = tokens.from[next]
    const limit = canMove ? tokens.from[next + 1] : closing
    const start = this.moved.get(last) ?? tokens.to[last] ?? 0
    let written = text
    for (let at = start; at < limit && places.length < written.length; at += 1) {
      if (at === closing) written = text + this.text(next)
      if (at === closing || this.isBlank(at)) places.push(at)
    }
    if (places.length < written.length) {
      // Without place for an operand, the operator can be left out, but not one that writes a variable.
      if (text[0] === '0' && this.tokens.kind[last] === TOKEN_OPERATOR && !/^[()[\]]$|[^=!<>]=$|<<=$|>>=$/.test(this.text(last))) {
        this.write({ last: this.lastBefore(last), text: text.slice(1), dropped: [last] }, next, canMove)
      }
      return
    }
    places.forEach((at, index) => { characters[at] = written[index] })
    const end = places.at(-1)! + 1
    if (written !== text) this.moved.set(next, end)
    body.editedTo = Math.max(body.editedTo, end)
  }

  private isBlank(at: number): boolean {
    if (!/\s/.test(this.characters[at])) return false
    return !this.tokens.comments.some(({ from, to }) => from <= at && (at < to || (at === to && this.source.startsWith('//', from))))
  }

  private keepEdits(body: Body, end: number, isOnlySemicolon = false): void {
    if (body.editedTo < 0) return
    const from = this.tokens.from[body.part >= 0 ? body.part : this.firstOf(body)]
    const to = Math.max(end, body.editedTo)
    this.unfinished.push({ from, to, completed: this.characters.slice(from, to).join(''), isOnlySemicolon })
    body.editedTo = -1
  }
}
