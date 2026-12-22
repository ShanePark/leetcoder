import { JAVA_KEYWORDS } from './model'
import { maskJavaCommentsAndLiterals } from './source'

/**
 * What Java allows for the word that ends at a position:
 * - `name`: a new variable, method, or type is being named; `type` is the declared type when there is one
 * - `type`: only a type name, as after `throws` or between type arguments
 * - `member`: a declaration in a type body or at the top level of the file
 * - `statement`: the first word of a statement
 * - `expression`: a value
 * - `dot`: a member of the receiver in front
 * - `reference`: the method name after `::`
 * - `constructor`: the type after `new`
 * - `words`: nothing but the listed keywords, as after a complete operand
 */
export type JavaPlace =
  | { kind: 'import', from: number, path: string, static: boolean }
  | { kind: 'annotation' | 'constructor' | 'dot', from: number }
  | {
    kind: 'name'
    from: number
    type: string | null
    /** Set directly in a type body, where a field or a method is being named. */
    inType?: boolean
  }
  | {
    kind: 'type' | 'member' | 'statement' | 'expression' | 'reference' | 'words'
    from: number
    keywords: ReadonlySet<string>
    /** Set at the top level of the file, where only type declarations fit. */
    topLevel?: boolean
    /** What the type becomes: an exception, or a supertype of the class or type parameter being declared. */
    role?: 'thrown' | 'caught' | 'superclass' | 'interface'
    /** Set in a body that no value can be returned from. */
    returnsNothing?: boolean
  }

interface Token {
  text: string
  from: number
  to: number
}

interface Frame {
  open: '' | '{' | '(' | '['
  kind: 'file' | 'type' | 'enum' | 'block' | 'switch' | 'array'
    | 'for' | 'control' | 'catch' | 'resources' | 'parameters' | 'group' | 'call' | 'index'
  /** Index of the first token of the statement, member, or list item being written directly in here. */
  start: number
  /** Whether the text after the closing brace still belongs to the statement around it. */
  continues: boolean
  /** Whether `break` and `continue` cannot leave through this frame. */
  boundary: boolean
  /** A body that no value can be returned from; what a lambda returns is not known. */
  returnsNothing: boolean
  loop: boolean
  /** Control keywords that lead the current statement, and those of the statement before it. */
  controls: string[]
  previousControls: string[]
  /** Semicolons and the colon passed in a `for` header; list items passed elsewhere. */
  part: number
  /** The current `for` header or switch rule is past its `:` or `->`. */
  past: '' | ':' | '->'
}

const PRIMITIVES = ['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short']
const PRIMITIVE_SET = new Set(PRIMITIVES)
const RESERVED = new Set(JAVA_KEYWORDS.filter((word) => word !== 'record' && word !== 'var'))
const MODIFIERS = new Set([
  'public', 'private', 'protected', 'static', 'final', 'abstract', 'default', 'synchronized', 'native', 'strictfp',
  'transient', 'volatile', 'sealed',
])
const CONTROLS = new Set(['if', 'for', 'while', 'do', 'else', 'try', 'catch', 'finally', 'switch', 'synchronized'])
const LOOPS = new Set(['for', 'while', 'do'])
const TYPE_KEYWORDS = new Set(['class', 'interface', 'enum', 'record'])
/** Words that end an operand although they are reserved. */
const VALUE_WORDS = new Set(['this', 'super', 'null', 'true', 'false', 'class'])

const NO_KEYWORDS: ReadonlySet<string> = new Set()
const TYPE_ARGUMENT_KEYWORDS = new Set(PRIMITIVES)
const DECLARED_TYPE_KEYWORDS = new Set([...PRIMITIVES, 'final', 'var'])
const PARAMETER_KEYWORDS = new Set([...PRIMITIVES, 'final'])
const EXPRESSION_KEYWORDS = new Set(['new', 'null', 'this', 'super', 'true', 'false', 'switch'])
const CAST_KEYWORDS = new Set([...EXPRESSION_KEYWORDS, ...PRIMITIVES])
const FILE_KEYWORDS = new Set([
  'package', 'import', 'public', 'abstract', 'final', 'class', 'interface', 'enum', 'record',
])
const MEMBER_KEYWORDS = new Set([
  ...PRIMITIVES, 'void', 'public', 'private', 'protected', 'static', 'final', 'abstract', 'default', 'synchronized',
  'transient', 'volatile', 'class', 'interface', 'enum', 'record',
])
const STATEMENT_KEYWORDS = [
  ...PRIMITIVES, 'var', 'final', 'if', 'for', 'while', 'do', 'switch', 'try', 'return', 'throw', 'new', 'this', 'super',
  'assert', 'synchronized', 'class', 'interface', 'enum', 'record', 'abstract',
]

const TOKEN = /[A-Za-z_$][\w$]*|\d[\w.]*|->|::|\.\.\.|\u0001|[^\s\w]/g

function tokenize(code: string): Token[] {
  return [...code.matchAll(TOKEN)].map((match) => ({
    text: match[0], from: match.index, to: match.index + match[0].length,
  }))
}

function isName(token: Token | undefined): boolean {
  return token !== undefined && /^[A-Za-z_$]/.test(token.text) && !RESERVED.has(token.text)
}

/** Types are capitalized by convention, constants such as `MAX` are not types. */
function looksLikeType(text: string): boolean {
  return /^[A-Z]/.test(text) && (text.length === 1 || /[a-z]/.test(text))
}

function isTypeToken(token: Token): boolean {
  return isName(token) || PRIMITIVE_SET.has(token.text) || /^(?:[.,?&<>[\]]|extends|super)$/.test(token.text)
}

/** Index of the `<` whose type arguments contain the place before the token at `end`, or -1. */
function openTypeArguments(tokens: Token[], end: number, floor: number): number {
  let depth = 0
  for (let index = end - 1; index > floor; index -= 1) {
    const { text } = tokens[index]
    if (text === '>') depth += 1
    else if (text === '<') {
      if (depth > 0) {
        depth -= 1
        continue
      }
      const owner = tokens[index - 1]
      return (owner.text.length > 1 && isName(owner) && looksLikeType(owner.text))
        || owner.text === '.' || MODIFIERS.has(owner.text) ? index : -1
    } else if (!isTypeToken(tokens[index])) return -1
  }
  return -1
}

/** Index of the first token of the type that ends just before `end`, or -1. */
function typeStart(tokens: Token[], end: number, floor: number): number {
  let index = end - 1
  if (index >= floor && tokens[index].text === '...') index -= 1
  while (index - 1 >= floor && tokens[index].text === ']' && tokens[index - 1].text === '[') index -= 2
  if (index >= floor && tokens[index].text === '>') {
    let depth = 0
    for (; index >= floor; index -= 1) {
      const { text } = tokens[index]
      if (text === '>') depth += 1
      else if (text === '<') depth -= 1
      else if (!isTypeToken(tokens[index])) return -1
      if (depth === 0) break
    }
    index -= 1
    if (index < floor || !looksLikeType(tokens[index].text)) return -1
  }
  if (index < floor) return -1
  if (PRIMITIVE_SET.has(tokens[index].text)) return index
  if (!isName(tokens[index])) return -1
  while (index - 2 >= floor && tokens[index - 1].text === '.' && isName(tokens[index - 2])) index -= 2
  return index
}

/** Index after the type that begins at `start`, or -1. */
function typeEnd(tokens: Token[], start: number): number {
  let index = start
  if (tokens[index] === undefined) return -1
  if (!PRIMITIVE_SET.has(tokens[index].text)) {
    if (!isName(tokens[index])) return -1
    while (tokens[index + 1]?.text === '.' && isName(tokens[index + 2])) index += 2
    if (tokens[index + 1]?.text === '<') {
      let depth = 0
      for (index += 1; index < tokens.length; index += 1) {
        if (tokens[index].text === '<') depth += 1
        else if (tokens[index].text === '>') depth -= 1
        else if (!isTypeToken(tokens[index])) return -1
        if (depth === 0) break
      }
    }
  }
  index += 1
  while (tokens[index]?.text === '[' && tokens[index + 1]?.text === ']') index += 2
  return index
}

class PlaceScanner {
  readonly frames: Frame[] = [PlaceScanner.frame('', 'file', 0)]
  /** The token that opens the bracket closed by a token, and the reverse. */
  private readonly partner = new Map<number, number>()
  /** Frame kind of each closed parenthesis, keyed by its closing token. */
  readonly closedKind = new Map<number, Frame['kind']>()
  private readonly openAt: number[] = [-1]

  constructor(readonly tokens: Token[]) {
    for (let index = 0; index < tokens.length; index += 1) this.read(index)
  }

  static frame(open: Frame['open'], kind: Frame['kind'], start: number, details: Partial<Frame> = {}): Frame {
    return {
      open, kind, start, continues: true, boundary: false, returnsNothing: false, loop: false, controls: [], previousControls: [], part: 0,
      past: '', ...details,
    }
  }

  get current(): Frame {
    return this.frames[this.frames.length - 1]
  }

  text(index: number): string {
    return this.tokens[index]?.text ?? ''
  }

  opening(closing: number): number {
    return this.partner.get(closing) ?? -1
  }

  /** Index of the first token that is not a modifier, an annotation, or a method's type parameter list. */
  declarationStart(start: number): number {
    let index = start
    for (;;) {
      if (MODIFIERS.has(this.text(index))) index += 1
      else if (this.text(index) === '@' && isName(this.tokens[index + 1])) {
        index += 2
        while (this.text(index) === '.' && isName(this.tokens[index + 1])) index += 2
        if (this.text(index) === '(') {
          const close = this.partner.get(index)
          if (close === undefined) return index
          index = close + 1
        }
      } else if (this.text(index) === '<' && index > start) {
        let depth = 0
        for (; index < this.tokens.length; index += 1) {
          if (this.text(index) === '<') depth += 1
          else if (this.text(index) === '>' && (depth -= 1) === 0) break
        }
        index += 1
      } else return index
    }
  }

  /** Index of the `class`, `interface`, `enum`, or `record` that heads the current declaration, or -1. */
  typeHeader(start: number): number {
    const index = this.declarationStart(start)
    if (!TYPE_KEYWORDS.has(this.text(index))) return -1
    return this.text(index) !== 'record' || isName(this.tokens[index + 1]) ? index : -1
  }

  private read(index: number): void {
    const { text } = this.tokens[index]
    const frame = this.current
    if (text === '{') this.push(index, this.braceFrame(index, frame))
    else if (text === '(') this.push(index, this.parenthesisFrame(index, frame))
    else if (text === '[') this.push(index, PlaceScanner.frame('[', 'index', index + 1))
    else if (text === '}' || text === ')' || text === ']') this.close(index, text)
    else if (text === ';') this.semicolon(index)
    else if (text === ',') this.comma(index, frame)
    else if (text === ':') this.colon(index, frame)
    else if (text === '->') {
      if (frame.kind === 'switch' && /^(?:case|default)$/.test(this.text(frame.start))) {
        frame.start = index + 1
        frame.past = '->'
      }
    } else if (index === frame.start && CONTROLS.has(text) && (frame.kind === 'block' || frame.kind === 'switch')) {
      if (text === 'else' || text === 'catch' || text === 'finally') frame.controls = [...frame.previousControls, text]
      else frame.controls.push(text)
      if (text === 'else' || text === 'do') frame.start = index + 1
    }
  }

  private push(index: number, frame: Frame): void {
    this.frames.push(frame)
    this.openAt.push(index)
  }

  private endStatement(frame: Frame, index: number): void {
    frame.start = index + 1
    frame.previousControls = frame.controls
    frame.controls = []
    if (frame.kind === 'switch' && frame.past === '->') frame.past = ''
  }

  private close(index: number, text: string): void {
    const open = text === '}' ? '{' : text === ')' ? '(' : '['
    let level = this.frames.length - 1
    // A missing `)` must not swallow the brace after it, and a stray `)` closes no brace.
    while (level > 0 && this.frames[level].open !== open && (open === '{' || this.frames[level].open !== '{')) level -= 1
    if (level <= 0 || this.frames[level].open !== open) return
    const closed = this.frames[level]
    this.partner.set(index, this.openAt[level])
    this.partner.set(this.openAt[level], index)
    this.closedKind.set(index, closed.kind)
    this.frames.length = level
    this.openAt.length = level
    const parent = this.current
    if (open === '{') {
      if (!closed.continues) this.endStatement(parent, index)
    } else if (open === '(' && (closed.kind === 'for' || closed.kind === 'control')
      && /^(?:if|for|while)$/.test(this.text(parent.start))) {
      parent.start = index + 1
    }
  }

  private semicolon(index: number): void {
    let level = this.frames.length - 1
    while (level > 0 && this.frames[level].open !== '{' && !/^(?:for|resources)$/.test(this.frames[level].kind)) level -= 1
    // A header whose `)` is missing ends with the statement; `for` has two semicolons of its own.
    if (this.frames[level].kind === 'for' && this.frames[level].part >= 2) level -= 1
    this.frames.length = level + 1
    this.openAt.length = level + 1
    const frame = this.current
    if (frame.open === '(') {
      frame.start = index + 1
      frame.part += 1
      return
    }
    if (frame.kind === 'enum') frame.kind = 'type'
    this.endStatement(frame, index)
  }

  private comma(index: number, frame: Frame): void {
    if (frame.kind === 'enum' || (frame.open !== '{' && frame.open !== '' && frame.kind !== 'for') || frame.kind === 'array') {
      if (openTypeArguments(this.tokens, index, frame.start) >= 0) return
      frame.start = index + 1
      frame.part += 1
    }
  }

  private colon(index: number, frame: Frame): void {
    if (frame.kind === 'for') {
      frame.start = index + 1
      frame.past = ':'
    } else if (frame.kind === 'switch' && /^(?:case|default)$/.test(this.text(frame.start))) {
      this.endStatement(frame, index)
      frame.past = ':'
    } else if ((frame.kind === 'switch' || frame.kind === 'block') && index === frame.start + 1
      && isName(this.tokens[frame.start])) {
      frame.start = index + 1
    }
  }

  private braceFrame(index: number, parent: Frame): Frame {
    const previous = this.text(index - 1)
    const loop = parent.controls.some((control) => LOOPS.has(control))
    const block = (details: Partial<Frame> = {}): Frame =>
      PlaceScanner.frame('{', 'block', index + 1, { continues: false, loop, ...details })
    const typeBody = (kind: 'type' | 'enum', continues: boolean): Frame =>
      PlaceScanner.frame('{', kind, index + 1, { continues, boundary: true })

    if (previous === '->') {
      return parent.kind === 'switch' ? block() : block({ continues: true, boundary: true, loop: false })
    }
    if (previous === ']' || previous === '=' || parent.kind === 'array'
      || (parent.open === '(' && index === parent.start)) {
      return PlaceScanner.frame('{', 'array', index + 1)
    }
    if (previous === ')') {
      const open = this.opening(index - 1)
      const head = this.text(open - 1)
      if (head === 'switch') {
        return PlaceScanner.frame('{', 'switch', index + 1, { continues: open - 1 !== parent.start, loop })
      }
      const created = typeStart(this.tokens, open, 0)
      if (created > 0 && this.text(created - 1) === 'new') return typeBody('type', true)
    }
    if (parent.kind === 'enum') return typeBody('type', true)
    const header = this.typeHeader(parent.start)
    if (header >= 0) return typeBody(this.text(header) === 'enum' ? 'enum' : 'type', false)
    // A method body, a constructor body, or an initializer.
    if (parent.kind === 'type' || parent.kind === 'file') {
      const declared = this.declarationStart(parent.start)
      const returnsNothing = declared === index || this.text(declared) === 'void' || /^[({]$/.test(this.text(declared + 1))
      return block({ boundary: true, loop: false, returnsNothing })
    }
    return block()
  }

  private parenthesisFrame(index: number, parent: Frame): Frame {
    const make = (kind: Frame['kind']): Frame => PlaceScanner.frame('(', kind, index + 1)
    const previous = this.text(index - 1)
    if (previous === 'for') return make('for')
    if (previous === 'catch') return make('catch')
    if (previous === 'try') return make('resources')
    if (previous === 'if' || previous === 'while' || previous === 'switch' || previous === 'synchronized') return make('control')
    if (index > parent.start && isName(this.tokens[index - 1])) {
      if ((parent.kind === 'type' || parent.kind === 'file') && !this.assigned(parent.start, index)
        && this.text(this.declarationStart(parent.start)) !== '@' && !this.annotationName(index - 1)) return make('parameters')
      if (this.typeHeader(parent.start) >= 0) return make('parameters')
    }
    if (isName(this.tokens[index - 1]) || previous === '>' || previous === 'this' || previous === 'super') return make('call')
    return make('group')
  }

  /** Whether the name that ends at `index` belongs to an annotation. */
  private annotationName(index: number): boolean {
    let start = index
    while (this.text(start - 1) === '.' && isName(this.tokens[start - 2])) start -= 2
    return this.text(start - 1) === '@'
  }

  private assigned(start: number, end: number): boolean {
    return this.tokens.slice(start, end).some((token) => token.text === '=')
  }

  get returnsNothing(): boolean {
    return this.frames.filter((frame) => frame.boundary).at(-1)?.returnsNothing ?? false
  }

  /** Whether `break` (`continue` with `loopOnly`) has something to leave. */
  leaves(loopOnly: boolean): boolean {
    for (let level = this.frames.length - 1; level >= 0; level -= 1) {
      const frame = this.frames[level]
      if (frame.loop || frame.controls.some((control) => LOOPS.has(control))) return true
      if (!loopOnly && frame.kind === 'switch') return true
      if (frame.boundary) return false
    }
    return false
  }
}

/** Whether the word at the cursor is a parameter of a lambda that is already written behind it. */
function beforeLambdaArrow(after: string, inGroup: boolean): boolean {
  return inGroup
    ? /^[\w$]*\s*(?:,\s*[A-Za-z_$][\w$]*\s*)*\)\s*->/.test(after)
    : /^[\w$]*\s*->/.test(after)
}

function statementKeywords(scanner: PlaceScanner, frame: Frame): Set<string> {
  const keywords = new Set(STATEMENT_KEYWORDS)
  if (scanner.leaves(false)) keywords.add('break')
  if (scanner.leaves(true)) keywords.add('continue')
  if (frame.previousControls.includes('if')) keywords.add('else')
  if (/^(?:try|catch)$/.test(frame.previousControls.at(-1) ?? '')) {
    keywords.add('catch')
    keywords.add('finally')
  }
  return keywords
}

/** Classify the word that ends at `position`, or return null where nothing should be suggested. */
export function javaPlaceAt(source: string, position: number): JavaPlace | null {
  // The added letter is masked exactly when the position is inside a comment or a literal.
  const masked = maskJavaCommentsAndLiterals(`${source.slice(0, position)}x`)
  if (!masked.endsWith('x')) return null
  const before = masked.slice(0, position)
  const word = /[\w$]*$/.exec(before)![0]
  if (/^\d/.test(word)) return null
  const from = position - word.length
  const code = before.slice(0, from)

  const line = before.slice(before.lastIndexOf('\n') + 1)
  const importLine = /^\s*import\s+(static\s+)?([\w$.]*)$/.exec(line)
  if (importLine) return { kind: 'import', from, path: importLine[2], static: importLine[1] !== undefined }
  if (/^\s*(?:import|package)\s/.test(line)) return null
  if (code.endsWith('@')) return { kind: 'annotation', from }

  const tokens = tokenize(code)
  const scanner = new PlaceScanner(tokens)
  const frame = scanner.current
  const end = tokens.length
  const last = tokens[end - 1]
  const previous = last?.text ?? ''
  const empty = frame.start >= end
  // An unfinished line above must not turn the first word of this one into a name.
  const sameLine = last !== undefined && !/[\r\n]/.test(code.slice(last.to))
  const place = (
    kind: 'type' | 'member' | 'statement' | 'expression' | 'words', keywords: ReadonlySet<string>,
  ): JavaPlace => ({ kind, from, keywords, ...(kind === 'statement' && scanner.returnsNothing ? { returnsNothing: true } : {}) })
  const words = (...keywords: string[]): JavaPlace => place('words', new Set(keywords))
  const inType = frame.kind === 'type' ? { inType: true } : {}
  const name = (start: number, stop: number): JavaPlace => {
    const type = start >= 0 && stop > start ? source.slice(tokens[start].from, tokens[stop - 1].to) : null
    return { kind: 'name', from, type, ...inType }
  }
  const unnamed: JavaPlace = { kind: 'name', from, type: null, ...(previous === 'void' ? inType : {}) }

  // `1.` is an unfinished number, not a receiver.
  if (/^\d/.test(previous) && last.to === from) return null
  if (previous === '.') return { kind: 'dot', from }
  if (previous === '::') {
    const receiver = tokens[end - 2]
    const constructible = receiver !== undefined && (looksLikeType(receiver.text) || /^[>\]]$/.test(receiver.text))
    return { kind: 'reference', from, keywords: constructible ? new Set(['new']) : NO_KEYWORDS }
  }
  // `new` behind `::` is the end of a constructor reference.
  if (previous === 'new') return tokens[end - 2]?.text === '::' ? null : { kind: 'constructor', from }
  if (previous === 'class' || previous === 'interface' || previous === 'enum' || previous === 'void') return unnamed

  const angle = openTypeArguments(tokens, end, Math.max(0, frame.start - 1))
  if (angle >= 0) {
    const header = scanner.typeHeader(frame.start)
    // `static <T` and `class Box<T` introduce the names that other places use.
    const declares = MODIFIERS.has(tokens[angle - 1].text) || (header >= 0 && angle === header + 2)
    if (previous === '?') return words('extends', 'super')
    if (previous === '<' || previous === ',') return declares ? unnamed : place('type', TYPE_ARGUMENT_KEYWORDS)
    if (previous === 'extends' || previous === 'super' || previous === '&') {
      return { ...place('type', NO_KEYWORDS), ...(tokens[end - 2].text === '?' ? {} : { role: 'interface' }) } as JavaPlace
    }
    return declares ? words('extends') : words()
  }

  const inBody = frame.kind === 'file' || frame.kind === 'type' || frame.kind === 'block' || frame.kind === 'switch'
  if (inBody && !empty) {
    const header = scanner.typeHeader(frame.start)
    if (header >= 0) return typeHeaderPlace(tokens, header, {
      words, unnamed, type: (role) => ({ ...place('type', NO_KEYWORDS), role }) as JavaPlace,
    })
  }

  const after = source.slice(position, position + 200)
  if (frame.kind === 'enum') return unnamed
  if ((frame.open === '(' || frame.kind === 'block' || frame.kind === 'array' || previous === '=' || previous === '->')
    && beforeLambdaArrow(after, frame.kind === 'group')) {
    if (empty || previous === '=' || previous === '->' || previous === 'return') {
      // `case` labels are followed by an arrow as well.
      return unnamed
    }
  }

  // The declared type sits directly in front of the word.
  const declaration = scanner.declarationStart(frame.start)
  if (!empty && sameLine) {
    const type = typeStart(tokens, end, frame.start)
    if (type >= 0 && namesVariable(tokens, scanner, frame, type, declaration)) {
      return name(tokens[type].text === 'record' ? -1 : type, end)
    }
  }
  if (previous === ',' && (inBody || frame.kind === 'for')) {
    // `int a = 1, b`: a later declarator has the type of the first one.
    const stop = typeEnd(tokens, declaration)
    if (stop > 0 && isName(tokens[stop]) && /^(?:=|,|\[)$/.test(tokens[stop + 1]?.text ?? '')) return name(declaration, stop)
  }

  if (empty) return emptyPlace(scanner, frame, { from, place, unnamed, tokens })

  switch (previous) {
    case 'throws':
      return { ...place('type', NO_KEYWORDS), role: 'thrown' } as JavaPlace
    case 'extends':
    case 'implements':
      return { ...place('type', NO_KEYWORDS), role: 'interface' } as JavaPlace
    case 'instanceof':
      return place('type', NO_KEYWORDS)
    case 'break':
    case 'continue':
    case 'import':
    case 'package':
    case 'finally':
    case 'try':
      return null
  }

  if (frame.kind === 'type' || frame.kind === 'file') {
    if (declaration >= end) {
      const keywords = frame.kind === 'file' ? FILE_KEYWORDS : MEMBER_KEYWORDS
      const written = new Set(tokens.slice(frame.start).map((token) => token.text))
      return {
        ...place('member', new Set([...keywords].filter((keyword) => !written.has(keyword)))),
        ...(frame.kind === 'file' ? { topLevel: true } : {}),
      } as JavaPlace
    }
    const throwsAt = tokens.findIndex((token, index) => index >= declaration && token.text === 'throws')
    if (throwsAt >= 0) {
      return previous === ',' ? { ...place('type', NO_KEYWORDS), role: 'thrown' } as JavaPlace : words()
    }
    if (previous === ')' && scanner.closedKind.get(end - 1) === 'parameters') return words('throws')
    // Without its semicolon the member above runs into this line.
    if (!sameLine && endsOperand(scanner, end)) return place('member', MEMBER_KEYWORDS)
  }
  if (frame.kind === 'catch') return { ...place('type', PARAMETER_KEYWORDS), role: 'caught' } as JavaPlace
  if (MODIFIERS.has(previous) || (declaration >= end && (frame.open === '(' || inBody))) {
    return place('type', DECLARED_TYPE_KEYWORDS)
  }
  if (endsOperand(scanner, end)) {
    if (!sameLine && (frame.kind === 'block' || frame.kind === 'switch')) {
      return place('statement', statementKeywords(scanner, frame))
    }
    // A bare name at a statement start is the unfinished first half of a declaration.
    return end - frame.start === 1 && inBody && isName(last) ? unnamed : words('instanceof')
  }
  return place('expression', EXPRESSION_KEYWORDS)
}

function typeHeaderPlace(
  tokens: Token[], header: number,
  build: { words: (...keywords: string[]) => JavaPlace, unnamed: JavaPlace, type: (role: 'superclass' | 'interface') => JavaPlace },
): JavaPlace {
  const end = tokens.length
  if (end === header + 1) return build.unnamed
  const declared = tokens.slice(header + 1).map((token) => token.text)
  const previous = declared[declared.length - 1]
  const extended = declared.includes('extends')
  const implemented = declared.includes('implements')
  const kind = tokens[header].text
  if (previous === 'extends' || previous === 'implements' || (previous === ',' && (extended || implemented))) {
    return build.type(implemented || kind === 'interface' ? 'interface' : 'superclass')
  }
  const allowed: string[] = []
  if ((kind === 'class' || kind === 'interface') && !extended && !implemented) allowed.push('extends')
  if (kind !== 'interface' && !implemented) allowed.push('implements')
  return build.words(...allowed)
}

/** Whether a type that starts at `type` and ends at the cursor is followed by the name it declares. */
function namesVariable(tokens: Token[], scanner: PlaceScanner, frame: Frame, type: number, declaration: number): boolean {
  const { text } = tokens[type]
  if (text === 'yield') return false
  if (frame.kind === 'for') return frame.part === 0 && frame.past === '' && type === declaration
  if (frame.kind === 'catch') return true
  if (tokens[type - 1]?.text === 'instanceof') return true
  if (type !== declaration) return false
  if (frame.kind === 'parameters' || frame.kind === 'resources') return true
  if (frame.open === '{' || frame.open === '') return frame.kind !== 'array'
  // `(int a, String b) ->`; a value in parentheses starts in lower case.
  if (frame.kind === 'group' || frame.kind === 'call') {
    return PRIMITIVE_SET.has(text) || text === 'var' || looksLikeType(tokens[tokens.length - 1].text)
      || /^[>\]]$|^\.\.\.$/.test(tokens[tokens.length - 1].text)
  }
  return scanner.current.kind === 'parameters'
}

function emptyPlace(
  scanner: PlaceScanner, frame: Frame,
  build: {
    from: number
    place: (kind: 'type' | 'member' | 'statement' | 'expression' | 'words', keywords: ReadonlySet<string>) => JavaPlace
    unnamed: JavaPlace
    tokens: Token[]
  },
): JavaPlace {
  const { place, tokens } = build
  switch (frame.kind) {
    case 'file':
      return { ...place('member', FILE_KEYWORDS), topLevel: true } as JavaPlace
    case 'type':
      return place('member', MEMBER_KEYWORDS)
    case 'switch': {
      const labels = ['case', 'default']
      if (frame.past === '->') return place('expression', new Set([...EXPRESSION_KEYWORDS, 'throw']))
      if (frame.past !== ':') return place('words', new Set(labels))
      return place('statement', new Set([...statementKeywords(scanner, frame), ...labels]))
    }
    case 'block':
      return place('statement', statementKeywords(scanner, frame))
    case 'for':
      if (frame.past === ':' || frame.part > 0) return place('expression', EXPRESSION_KEYWORDS)
      return place('type', DECLARED_TYPE_KEYWORDS)
    case 'resources':
      return place('type', DECLARED_TYPE_KEYWORDS)
    case 'parameters':
      return place('type', PARAMETER_KEYWORDS)
    case 'catch':
      return { ...place('type', new Set(['final'])), role: 'caught' } as JavaPlace
    case 'group': {
      if (frame.part === 0) return place('expression', CAST_KEYWORDS)
      // Only lambda parameters are separated by commas here. They either all have a type or none does.
      const first = tokens[tokens.length - 2]
      const beforeFirst = tokens[tokens.length - 3]
      return isName(first) && /^[(,]$/.test(beforeFirst?.text ?? '') ? build.unnamed : place('type', PARAMETER_KEYWORDS)
    }
    default:
      return place('expression', EXPRESSION_KEYWORDS)
  }
}

/** Whether the tokens up to `end` finish a value, so that only an operator can follow. */
function endsOperand(scanner: PlaceScanner, end: number): boolean {
  const last = scanner.tokens[end - 1]
  if (last === undefined) return false
  if (last.text === ')') return !isCast(scanner, end - 1)
  return isName(last) || VALUE_WORDS.has(last.text) || /^(?:\d.*|\u0001|\]|\})$/.test(last.text)
}

function isCast(scanner: PlaceScanner, closing: number): boolean {
  const opening = scanner.opening(closing)
  if (opening < 0 || scanner.closedKind.get(closing) !== 'group') return false
  const type = typeEnd(scanner.tokens, opening + 1)
  const { text } = scanner.tokens[opening + 1]
  return type === closing && (PRIMITIVE_SET.has(text) || looksLikeType(text))
}
