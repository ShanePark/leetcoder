import {
  TOKEN_CHAR,
  TOKEN_END,
  TOKEN_KEYWORD,
  TOKEN_NAME,
  TOKEN_NUMBER,
  TOKEN_OPERATOR,
  TOKEN_STRING,
  tokenizeJava,
  type JavaTokens,
} from './tokens'
import {
  setParents,
  type ArrayInitNode,
  type BlockNode,
  type CaseNode,
  type CatchNode,
  type ClassNode,
  type ExpressionNode,
  type ExpressionStatementNode,
  type JavaNode,
  type LiteralNode,
  type LocalNode,
  type MemberNode,
  type MethodNode,
  type MissingNode,
  type PatternNode,
  type StatementNode,
  type TypeNode,
  type TypeParameterNode,
  type TypeSegment,
  type UnitNode,
  type VariableNode,
  type VariableRole,
} from './syntax'

const PRIMITIVES = new Set(['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'void'])
const MODIFIERS = new Set([
  'abstract', 'default', 'final', 'native', 'private', 'protected', 'public', 'static', 'strictfp', 'synchronized',
  'transient', 'volatile',
])
const ASSIGNMENTS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '>>>='])
const PRECEDENCE: Record<string, number> = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, instanceof: 7,
  '<<': 8, '>>': 8, '>>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10,
}
const EXPRESSION_KEYWORDS = new Set(['false', 'new', 'null', 'super', 'switch', 'this', 'true'])

/** Parents are filled in by `setParents` once the tree is complete. */
const NO_PARENT = null as unknown as JavaNode

/**
 * A recursive-descent parser that always returns a tree. Code that is being
 * typed leaves `Missing` expressions where an operand is absent, an unclosed
 * argument list ends where the next statement begins, and a block without its
 * closing brace ends where the next member begins.
 *
 * Every round of a loop consumes a token or ends the loop, whatever the input;
 * `tests/frontend/java-types/parser.test.ts` checks it with random edits.
 */
class Parser {
  private index = 0
  private switchDepth = 0

  constructor(private readonly source: string, readonly tokens: JavaTokens) {}

  // --- tokens ----------------------------------------------------------------

  private is(text: string, at = this.index): boolean {
    const kind = this.tokens.kind[at]
    return this.tokens.text[at] === text && (kind === TOKEN_OPERATOR || kind === TOKEN_KEYWORD)
  }

  private isName(at = this.index): boolean {
    return this.tokens.kind[at] === TOKEN_NAME
  }

  private isWord(text: string, at = this.index): boolean {
    return this.tokens.kind[at] === TOKEN_NAME && this.tokens.text[at] === text
  }

  private get start(): number {
    return this.tokens.from[this.index]
  }

  /** End of the token before the current one. */
  private get end(): number {
    return this.index > 0 ? this.tokens.to[this.index - 1] : 0
  }

  private accept(text: string): boolean {
    if (!this.is(text)) return false
    this.index += 1
    return true
  }

  private atEnd(): boolean {
    return this.tokens.kind[this.index] === TOKEN_END
  }

  /** The operator at `at`, joining adjacent `>` tokens, and the number of tokens it spans. */
  private operatorAt(at = this.index): { text: string; length: number } | null {
    const { kind, text, from, to } = this.tokens
    if (kind[at] === TOKEN_KEYWORD) return text[at] === 'instanceof' ? { text: 'instanceof', length: 1 } : null
    if (kind[at] !== TOKEN_OPERATOR) return null
    let joined = text[at]
    let length = 1
    while (joined.endsWith('>') && joined !== '->' && length < 3 && from[at + length] === to[at + length - 1]
      && (text[at + length] === '>' || text[at + length] === '>=')) {
      joined += text[at + length]
      length += 1
    }
    return { text: joined, length }
  }

  // --- types -----------------------------------------------------------------

  /** Index after the type starting at `at`, or -1. Annotations inside types are accepted. */
  private skipType(at: number, allowArguments = true): number {
    let index = this.skipAnnotations(at)
    const { kind, text } = this.tokens
    if (kind[index] === TOKEN_KEYWORD && PRIMITIVES.has(text[index])) {
      index += 1
    } else {
      for (;;) {
        if (!this.isName(index)) return -1
        index += 1
        if (allowArguments && this.is('<', index)) {
          index = this.skipTypeArguments(index)
          if (index < 0) return -1
        }
        if (!this.is('.', index) || !this.isName(index + 1)) break
        index += 1
      }
    }
    return this.skipDimensions(index)
  }

  private skipDimensions(at: number): number {
    let index = at
    while (this.is('[', index) && this.is(']', index + 1)) index += 2
    return index
  }

  private skipTypeArguments(at: number): number {
    let index = at + 1
    if (this.is('>', index)) return index + 1
    for (;;) {
      index = this.skipAnnotations(index)
      if (this.is('?', index)) {
        index += 1
        if (this.is('extends', index) || this.is('super', index)) {
          index = this.skipType(index + 1)
          if (index < 0) return -1
        }
      } else {
        index = this.skipType(index)
        if (index < 0) return -1
      }
      if (this.is('>', index)) return index + 1
      if (!this.is(',', index)) return -1
      index += 1
    }
  }

  private skipAnnotations(at: number): number {
    let index = at
    while (this.is('@', index) && this.isName(index + 1)) {
      index += 2
      while (this.is('.', index) && this.isName(index + 1)) index += 2
      if (this.is('(', index)) index = this.skipGroup(index)
    }
    return index
  }

  /** Index after the bracket closing the one at `at`, stopping at the end of input. */
  private skipGroup(at: number): number {
    let depth = 0
    for (let index = at; index < this.tokens.count; index += 1) {
      const text = this.tokens.text[index]
      if (this.tokens.kind[index] !== TOKEN_OPERATOR) continue
      if (text === '(' || text === '[' || text === '{') depth += 1
      else if (text === ')' || text === ']' || text === '}') {
        depth -= 1
        if (depth === 0) return index + 1
      }
    }
    return this.tokens.count
  }

  private type(allowDimensions = true): TypeNode {
    this.index = this.skipAnnotations(this.index)
    const from = this.start
    const result: TypeNode = {
      kind: 'Type', from, to: from, parent: NO_PARENT, primitive: null, segments: [], dims: 0, wildcard: null, bound: null, args: [],
    }
    if (this.tokens.kind[this.index] === TOKEN_KEYWORD && PRIMITIVES.has(this.tokens.text[this.index])) {
      result.primitive = this.tokens.text[this.index]
      this.index += 1
    } else {
      while (this.isName()) {
        const segment: TypeSegment = { name: this.tokens.text[this.index], from: this.start, to: this.tokens.to[this.index], args: null }
        this.index += 1
        if (this.is('<') && this.skipTypeArguments(this.index) >= 0) {
          segment.args = this.typeArguments()
          result.args.push(...segment.args)
        }
        result.segments.push(segment)
        if (!this.is('.') || !this.isName(this.index + 1)) break
        this.index += 1
      }
    }
    if (allowDimensions) result.dims = this.dimensions()
    result.to = Math.max(from, this.end)
    return result
  }

  private dimensions(): number {
    let count = 0
    while (this.is('[') && this.is(']', this.index + 1)) {
      this.index += 2
      count += 1
    }
    return count
  }

  private typeArguments(): TypeNode[] {
    const result: TypeNode[] = []
    this.index += 1
    while (!this.is('>') && !this.atEnd()) {
      this.index = this.skipAnnotations(this.index)
      const from = this.start
      if (this.accept('?')) {
        const wildcard: TypeNode = {
          kind: 'Type', from, to: from, parent: NO_PARENT, primitive: null, segments: [], dims: 0, wildcard: 'any', bound: null, args: [],
        }
        if (this.is('extends') || this.is('super')) {
          wildcard.wildcard = this.is('extends') ? 'extends' : 'super'
          this.index += 1
          wildcard.bound = this.type()
        }
        wildcard.to = this.end
        result.push(wildcard)
      } else {
        result.push(this.type())
      }
      if (!this.accept(',')) break
    }
    this.accept('>')
    return result
  }

  // --- declarations ----------------------------------------------------------

  unit(): UnitNode {
    const unit: UnitNode = { kind: 'Unit', from: 0, to: this.source.length, parent: NO_PARENT, packageName: '', imports: [], types: [] }
    while (!this.atEnd()) {
      const before = this.index
      if (this.is('package')) {
        this.index += 1
        unit.packageName = this.qualifiedName()
        this.accept(';')
      } else if (this.is('import')) {
        const from = this.start
        this.index += 1
        const isStatic = this.accept('static')
        const name = this.qualifiedName()
        const isWildcard = this.is('.') && this.is('*', this.index + 1)
        if (isWildcard) this.index += 2
        this.accept(';')
        unit.imports.push({ name, isStatic, isWildcard, from, to: this.end })
      } else {
        const member = this.member('')
        if (member?.kind === 'Class') {
          unit.types.push(member)
        } else if (member) {
          // Members after a surplus closing brace still belong to the class it closed early.
          let owner = unit.types.at(-1)
          if (!owner) {
            owner = this.newClass('class', member.from, [])
            owner.bodyFrom = member.from
            unit.types.push(owner)
          }
          owner.members.push(member)
          owner.to = owner.bodyTo = Math.max(owner.to, member.to)
        }
      }
      if (this.index === before) this.index += 1
    }
    setParents(unit)
    return unit
  }

  private qualifiedName(): string {
    let name = ''
    while (this.isName()) {
      name += this.tokens.text[this.index]
      this.index += 1
      if (!this.is('.') || !this.isName(this.index + 1)) break
      name += '.'
      this.index += 1
    }
    return name
  }

  private modifiers(): string[] {
    const result: string[] = []
    for (;;) {
      if (this.is('@') && !this.is('interface', this.index + 1)) {
        const next = this.skipAnnotations(this.index)
        if (next === this.index) return result
        this.index = next
      } else if (this.tokens.kind[this.index] === TOKEN_KEYWORD && MODIFIERS.has(this.tokens.text[this.index])
        && !(this.is('default') && (this.is(':', this.index + 1) || this.is('->', this.index + 1)))) {
        result.push(this.tokens.text[this.index])
        this.index += 1
      } else if (this.isWord('sealed') && this.isTypeKeyword(this.index + 1)) {
        this.index += 1
      } else if (this.isWord('non') && this.is('-', this.index + 1) && this.isWord('sealed', this.index + 2)) {
        this.index += 3
      } else {
        return result
      }
    }
  }

  private isTypeKeyword(at: number): boolean {
    return this.is('class', at) || this.is('interface', at) || this.is('enum', at) || this.is('abstract', at)
      || this.is('public', at) || this.is('static', at)
  }

  private isClassStart(): boolean {
    return this.is('class') || this.is('interface') || this.is('enum') || (this.is('@') && this.is('interface', this.index + 1))
      || (this.isWord('record') && this.isName(this.index + 1) && (this.is('(', this.index + 2) || this.is('<', this.index + 2)))
  }

  private newClass(form: ClassNode['form'], from: number, modifiers: string[]): ClassNode {
    return {
      kind: 'Class', from, to: from, parent: NO_PARENT, form, name: '', nameFrom: from, nameTo: from, modifiers, typeParameters: [],
      extendsTypes: [], implementsTypes: [], permitsTypes: [], components: [], constants: [], members: [], bodyFrom: from, bodyTo: from,
    }
  }

  private classDeclaration(from: number, modifiers: string[]): ClassNode {
    if (this.is('@')) this.index += 1
    const keyword = this.tokens.text[this.index]
    const form = this.tokens.text[this.index - 1] === '@' && keyword === 'interface' ? 'annotation' : keyword as ClassNode['form']
    this.index += 1
    const result = this.newClass(form, from, modifiers)
    result.nameFrom = this.start
    if (this.isName()) {
      result.name = this.tokens.text[this.index]
      this.index += 1
    }
    result.nameTo = Math.max(result.nameFrom, this.end)
    if (this.is('<')) result.typeParameters = this.typeParameters()
    if (form === 'record' && this.is('(')) result.components = this.parameters('recordComponent').list
    while (!this.is('{') && !this.atEnd()) {
      if (this.accept('extends')) {
        result.extendsTypes = this.typeList()
      } else if (this.accept('implements')) {
        result.implementsTypes = this.typeList()
      } else if (this.isWord('permits')) {
        this.index += 1
        result.permitsTypes = this.typeList()
      } else {
        break
      }
    }
    this.classBody(result)
    return result
  }

  private typeList(): TypeNode[] {
    const result: TypeNode[] = []
    while (this.isName() || this.is('@')) {
      const before = this.index
      result.push(this.type())
      if (!this.accept(',') || this.index === before) break
    }
    return result
  }

  private typeParameters(): TypeParameterNode[] {
    const result: TypeParameterNode[] = []
    this.index += 1
    while (!this.is('>') && !this.atEnd()) {
      this.index = this.skipAnnotations(this.index)
      if (!this.isName()) break
      const parameter: TypeParameterNode = {
        kind: 'TypeParameter', from: this.start, to: this.start, parent: NO_PARENT, name: this.tokens.text[this.index], bounds: [],
      }
      this.index += 1
      if (this.accept('extends')) {
        do parameter.bounds.push(this.type())
        while (this.accept('&'))
      }
      parameter.to = this.end
      result.push(parameter)
      if (!this.accept(',')) break
    }
    this.accept('>')
    return result
  }

  private classBody(result: ClassNode): void {
    result.bodyFrom = this.start
    if (this.accept('{')) {
      if (result.form === 'enum') this.enumConstants(result)
      while (!this.is('}') && !this.atEnd()) {
        const before = this.index
        const member = this.member(result.name)
        if (member) result.members.push(member)
        if (this.index === before) this.index += 1
      }
      this.accept('}')
    }
    result.bodyTo = result.to = Math.max(result.bodyFrom, this.end)
  }

  private enumConstants(owner: ClassNode): void {
    for (;;) {
      this.index = this.skipAnnotations(this.index)
      if (!this.isName()) break
      const constant = this.variable('enumConstant', null, [])
      if (this.is('(')) constant.args = this.argumentList().args
      if (this.is('{')) {
        constant.body = this.newClass('anonymous', this.start, [])
        this.classBody(constant.body)
      }
      constant.to = this.end
      owner.constants.push(constant)
      if (!this.accept(',')) break
    }
    this.accept(';')
  }

  private member(className: string): MemberNode | null {
    if (this.accept(';')) return null
    const from = this.start
    if (this.is('{')) return { kind: 'Initializer', isStatic: false, from, parent: NO_PARENT, body: this.block(), to: this.end }
    if (this.is('static') && this.is('{', this.index + 1)) {
      this.index += 1
      return { kind: 'Initializer', isStatic: true, from, parent: NO_PARENT, body: this.block(), to: this.end }
    }
    const modifiers = this.modifiers()
    if (this.isClassStart()) return this.classDeclaration(from, modifiers)
    const typeParameters = this.is('<') ? this.typeParameters() : []
    if (this.isName() && (this.is('(', this.index + 1) || (this.is('{', this.index + 1) && this.tokens.text[this.index] === className))) {
      return this.method(from, modifiers, typeParameters, null)
    }
    if (this.skipType(this.index) < 0) return null
    const type = this.type()
    if (!this.isName()) return null
    if (this.is('(', this.index + 1)) return this.method(from, modifiers, typeParameters, type)
    const variables = this.declarators('field', type, modifiers)
    this.accept(';')
    return { kind: 'Field', from, to: this.end, parent: NO_PARENT, type, variables }
  }

  private method(from: number, modifiers: string[], typeParameters: TypeParameterNode[], returnType: TypeNode | null): MethodNode {
    const result: MethodNode = {
      kind: 'Method', from, to: from, parent: NO_PARENT, name: this.tokens.text[this.index], nameFrom: this.start,
      nameTo: this.tokens.to[this.index], isConstructor: returnType === null, isCompact: false, modifiers, typeParameters, returnType,
      dims: 0, parameters: [], throwsTypes: [], body: null,
    }
    this.index += 1
    if (this.is('(')) result.parameters = this.parameters('parameter').list
    else result.isCompact = true
    result.dims = this.dimensions()
    if (this.accept('throws')) result.throwsTypes = this.typeList()
    // The default value of an annotation element.
    if (this.accept('default')) this.expression()
    if (this.is('{')) result.body = this.block()
    else this.accept(';')
    result.to = this.end
    return result
  }

  private parameters(role: VariableRole): { list: VariableNode[] } {
    const list: VariableNode[] = []
    this.index += 1
    while (!this.is(')') && !this.is('{') && !this.is(';') && !this.atEnd()) {
      const before = this.index
      const modifiers = this.modifiers()
      if (this.skipType(this.index) >= 0) {
        const type = this.type()
        const varargs = this.accept('...')
        if (this.isName()) {
          const variable = this.variable(role, type, modifiers)
          variable.varargs = varargs
          if (varargs) variable.dims += 1
          list.push(variable)
        } else {
          // A receiver parameter (`Foo this`) declares nothing.
          this.accept('this')
        }
      }
      if (!this.accept(',') && this.index === before) this.index += 1
    }
    this.accept(')')
    return { list }
  }

  /** A variable whose name is the current token; `from` is its type when it has its own. */
  private variable(role: VariableRole, type: TypeNode | null, modifiers: readonly string[]): VariableNode {
    const nameFrom = this.start
    const named = this.isName()
    const name = named ? this.tokens.text[this.index] : ''
    if (named) this.index += 1
    const nameTo = named ? this.end : nameFrom
    const dims = this.dimensions()
    return {
      kind: 'Variable', role, from: nameFrom, to: Math.max(nameTo, this.end), parent: NO_PARENT, name, nameFrom, nameTo, type,
      alternatives: [], dims, varargs: false, init: null, modifiers, args: [], body: null,
    }
  }

  private declarators(role: VariableRole, type: TypeNode, modifiers: string[]): VariableNode[] {
    const result: VariableNode[] = []
    while (this.isName()) {
      const variable = this.variable(role, type, modifiers)
      if (this.accept('=')) variable.init = this.initializer()
      variable.to = this.end
      result.push(variable)
      if (!this.accept(',')) break
    }
    return result
  }

  private initializer(): ExpressionNode {
    return this.is('{') ? this.arrayInit() : this.expression()
  }

  private arrayInit(): ArrayInitNode {
    const from = this.start
    const elements: ExpressionNode[] = []
    this.index += 1
    while (!this.is('}') && !this.is(';') && !this.atEnd()) {
      const before = this.index
      elements.push(this.initializer())
      if (this.accept(',')) continue
      if (this.is('}') || this.index === before || this.startsStatement(this.index)) break
      this.index += 1
    }
    this.accept('}')
    return { kind: 'ArrayInit', from, to: this.end, parent: NO_PARENT, elements }
  }

  // --- statements ------------------------------------------------------------

  private block(): BlockNode {
    const from = this.start
    this.accept('{')
    const statements = this.statements()
    this.accept('}')
    return { kind: 'Block', from, to: Math.max(from, this.end), parent: NO_PARENT, statements }
  }

  private statements(): StatementNode[] {
    const statements: StatementNode[] = []
    while (!this.is('}') && !this.atEnd() && !this.endsUnclosedBlock()) {
      const before = this.index
      statements.push(this.statement())
      if (this.index === before) this.index += 1
    }
    return statements
  }

  /** Whether a member or switch label starts here, which means that a closing brace is missing. */
  private endsUnclosedBlock(): boolean {
    if (this.switchDepth > 0 && (this.is('case') || (this.is('default') && (this.is(':', this.index + 1) || this.is('->', this.index + 1))))) {
      return true
    }
    let at = this.skipAnnotations(this.index)
    if (this.is('public', at) || this.is('private', at) || this.is('protected', at)) return true
    if (this.is('static', at) && !this.isTypeKeyword(at + 1)) return true
    while (this.is('final', at) || this.is('abstract', at)) at += 1
    if (this.is('void', at)) return this.isName(at + 1) && this.is('(', at + 2)
    const name = this.skipType(at)
    if (name < 0 || !this.isName(name) || !this.is('(', name + 1) || this.isWord('record', at)) return false
    const end = this.skipGroup(name + 1)
    return this.is('{', end) || this.is('throws', end)
  }

  private statement(): StatementNode {
    const from = this.start
    const text = this.tokens.text[this.index]
    if (this.tokens.kind[this.index] === TOKEN_OPERATOR) {
      if (text === '{') return this.block()
      if (text === ';') {
        this.index += 1
        return { kind: 'Empty', from, to: this.end, parent: NO_PARENT }
      }
    }
    if (this.tokens.kind[this.index] === TOKEN_KEYWORD) {
      const statement = this.keywordStatement(text, from)
      if (statement) return statement
    }
    if (this.isName() && this.is(':', this.index + 1)) {
      this.index += 2
      const body = this.is('}') ? this.emptyStatement() : this.statement()
      return { kind: 'Labeled', from, to: this.end, parent: NO_PARENT, label: text, body }
    }
    if (this.isWord('yield') && !this.is('=', this.index + 1) && !this.is('.', this.index + 1) && !this.is('(', this.index + 1)
      && !this.is('++', this.index + 1) && !this.is('--', this.index + 1) && !this.is('[', this.index + 1)) {
      this.index += 1
      const value = this.expression()
      this.endStatement()
      return { kind: 'Yield', from, to: this.end, parent: NO_PARENT, value }
    }
    const startIndex = this.index
    const modifiers = this.modifiers()
    if (this.isClassStart()) {
      const declaration = this.classDeclaration(from, modifiers)
      return { kind: 'LocalClass', from, to: this.end, parent: NO_PARENT, declaration }
    }
    if (this.isLocalDeclaration()) return this.localDeclaration(from, modifiers)
    if (modifiers.length > 0 || this.index !== startIndex) return { kind: 'Empty', from, to: this.end, parent: NO_PARENT }
    const expression = this.expression()
    this.endStatement()
    return { kind: 'ExpressionStatement', from, to: Math.max(expression.to, this.end), parent: NO_PARENT, expression }
  }

  /** Accept the semicolon; without one the statement simply ends. */
  private endStatement(): void {
    this.accept(';')
  }

  private emptyStatement(): StatementNode {
    return { kind: 'Empty', from: this.end, to: Math.max(this.end, this.start), parent: NO_PARENT }
  }

  private nestedStatement(): StatementNode {
    return this.is('}') || this.atEnd() ? this.emptyStatement() : this.statement()
  }

  private keywordStatement(keyword: string, from: number): StatementNode | null {
    switch (keyword) {
      case 'if': {
        this.index += 1
        const condition = this.condition()
        const whenTrue = this.nestedStatement()
        const whenFalse = this.accept('else') ? this.nestedStatement() : null
        return { kind: 'If', from, to: this.end, parent: NO_PARENT, condition, whenTrue, whenFalse }
      }
      case 'while': {
        this.index += 1
        const condition = this.condition()
        const body = this.nestedStatement()
        return { kind: 'While', from, to: this.end, parent: NO_PARENT, condition, body }
      }
      case 'do': {
        this.index += 1
        const body = this.nestedStatement()
        const condition = this.accept('while') ? this.condition() : this.missing()
        this.endStatement()
        return { kind: 'Do', from, to: this.end, parent: NO_PARENT, condition, body }
      }
      case 'for': return this.forStatement(from)
      case 'return': {
        this.index += 1
        const value = this.is(';') || this.is('}') || (this.tokens.lineStart[this.index] && this.startsStatement(this.index))
          ? null : this.expression()
        this.endStatement()
        return { kind: 'Return', from, to: this.end, parent: NO_PARENT, value }
      }
      case 'throw': {
        this.index += 1
        const value = this.expression()
        this.endStatement()
        return { kind: 'Throw', from, to: this.end, parent: NO_PARENT, value }
      }
      case 'break':
      case 'continue': {
        this.index += 1
        let label: string | null = null
        if (this.isName() && !this.tokens.lineStart[this.index]) {
          label = this.tokens.text[this.index]
          this.index += 1
        }
        this.endStatement()
        return { kind: 'Jump', from, to: this.end, parent: NO_PARENT, keyword, label }
      }
      case 'try': return this.tryStatement(from)
      case 'synchronized': {
        if (!this.is('(', this.index + 1)) return null
        this.index += 1
        const lock = this.condition()
        const block = this.block()
        return { kind: 'Synchronized', from, to: this.end, parent: NO_PARENT, lock, block }
      }
      case 'assert': {
        this.index += 1
        const condition = this.expression()
        const detail = this.accept(':') ? this.expression() : null
        this.endStatement()
        return { kind: 'Assert', from, to: this.end, parent: NO_PARENT, condition, detail }
      }
      default: return null
    }
  }

  /** A parenthesized condition, returned without a node for the parentheses. */
  private condition(): ExpressionNode {
    if (!this.accept('(')) return this.missing()
    const expression = this.expression()
    this.closeParenthesis()
    return expression
  }

  /** Skip leftovers on the same line up to the closing parenthesis. */
  private closeParenthesis(): void {
    while (!this.is(')') && !this.is('{') && !this.is('}') && !this.is(';') && !this.atEnd()
      && !this.tokens.lineStart[this.index]) this.index += 1
    this.accept(')')
  }

  private forStatement(from: number): StatementNode {
    this.index += 1
    if (!this.accept('(')) {
      return { kind: 'For', from, to: this.end, parent: NO_PARENT, init: [], condition: null, update: [], body: this.emptyStatement() }
    }
    const initFrom = this.start
    const checkpoint = this.index
    const modifiers = this.modifiers()
    const afterType = this.skipType(this.index)
    if (afterType >= 0 && this.isName(afterType) && this.is(':', afterType + 1)) {
      const type = this.type()
      const variable = this.variable('forEach', type, modifiers)
      this.index += 1
      const iterable = this.expression()
      this.closeParenthesis()
      const body = this.nestedStatement()
      return { kind: 'ForEach', from, to: this.end, parent: NO_PARENT, variable, iterable, body }
    }
    const init: (LocalNode | ExpressionStatementNode)[] = []
    if (afterType >= 0 && this.isName(afterType)) {
      const type = this.type()
      const variables = this.declarators('for', type, modifiers)
      init.push({ kind: 'Local', from: initFrom, to: this.end, parent: NO_PARENT, type, variables })
    } else {
      this.index = checkpoint
      init.push(...this.expressionList(';'))
    }
    let condition: ExpressionNode | null = null
    let update: ExpressionNode[] = []
    if (this.accept(';')) {
      if (!this.is(';')) condition = this.expression()
      if (this.accept(';')) update = this.expressionList(')').map((statement) => statement.expression)
    }
    this.closeParenthesis()
    const body = this.nestedStatement()
    return { kind: 'For', from, to: this.end, parent: NO_PARENT, init, condition, update, body }
  }

  private expressionList(end: string): ExpressionStatementNode[] {
    const result: ExpressionStatementNode[] = []
    while (!this.is(end) && !this.is(')') && !this.is('{') && !this.atEnd()) {
      const before = this.index
      const expression = this.expression()
      result.push({ kind: 'ExpressionStatement', from: expression.from, to: expression.to, parent: NO_PARENT, expression })
      if (!this.accept(',') || this.index === before) break
    }
    return result
  }

  private tryStatement(from: number): StatementNode {
    this.index += 1
    const resources: (VariableNode | ExpressionNode)[] = []
    if (this.accept('(')) {
      while (!this.is(')') && !this.is('{') && !this.atEnd()) {
        const before = this.index
        const modifiers = this.modifiers()
        const afterType = this.skipType(this.index)
        if (afterType >= 0 && this.isName(afterType)) {
          const type = this.type()
          resources.push(...this.declarators('resource', type, modifiers))
        } else {
          resources.push(this.expression())
        }
        if (!this.accept(';') || this.index === before) break
      }
      this.closeParenthesis()
    }
    const block = this.block()
    const catches: CatchNode[] = []
    while (this.is('catch')) {
      const catchFrom = this.start
      this.index += 1
      let variable: VariableNode | null = null
      if (this.accept('(')) {
        const modifiers = this.modifiers()
        const types: TypeNode[] = []
        while (this.skipType(this.index) >= 0) {
          types.push(this.type())
          if (!this.accept('|')) break
        }
        if (types.length > 0) {
          variable = this.variable('catch', types[0], modifiers)
          variable.alternatives = types.slice(1)
        }
        this.closeParenthesis()
      }
      const catchBlock = this.block()
      catches.push({ kind: 'Catch', from: catchFrom, to: this.end, parent: NO_PARENT, variable, block: catchBlock })
    }
    const finallyBlock = this.accept('finally') ? this.block() : null
    return { kind: 'Try', from, to: this.end, parent: NO_PARENT, resources, block, catches, finallyBlock }
  }

  /** Whether a type followed by a name starts here. `foo.bar` at the end of a line is an unfinished expression instead. */
  private isLocalDeclaration(): boolean {
    const after = this.skipType(this.index)
    if (after < 0) return false
    const isPrimitive = this.tokens.kind[this.index] === TOKEN_KEYWORD
    if (!this.isName(after)) return isPrimitive && !this.is('.', after) && !this.is('::', after) && !this.is('[', after)
    if (!this.tokens.lineStart[after] || isPrimitive) return true
    if (this.is('>', after - 1) || this.is(']', after - 1)) return true
    return after === this.index + 1 && /^[A-Z]/.test(this.tokens.text[this.index]) && this.is('=', after + 1)
  }

  private localDeclaration(from: number, modifiers: string[]): StatementNode {
    const type = this.type()
    const variables = this.declarators('local', type, modifiers)
    this.endStatement()
    return { kind: 'Local', from, to: this.end, parent: NO_PARENT, type, variables }
  }

  /** Tokens that begin a statement and can never continue an expression. */
  private startsStatement(at: number): boolean {
    const text = this.tokens.text[at]
    if (this.tokens.kind[at] === TOKEN_KEYWORD) {
      if (PRIMITIVES.has(text)) return !this.is('.', at + 1) && !this.is('[', at + 1)
      return !EXPRESSION_KEYWORDS.has(text) && text !== 'instanceof'
    }
    return this.tokens.kind[at] === TOKEN_END || (this.tokens.kind[at] === TOKEN_OPERATOR && (text === '}' || text === ';' || text === '@'))
  }

  private switchNode(): ExpressionNode {
    const from = this.start
    this.index += 1
    const selector = this.condition()
    const cases: CaseNode[] = []
    if (this.accept('{')) {
      this.switchDepth += 1
      while (!this.is('}') && !this.atEnd()) {
        const before = this.index
        if (this.is('case') || this.is('default')) cases.push(this.switchCase())
        else if (this.endsUnclosedBlock()) break
        else {
          // Statements before the first label are an error; keep them so that they still have types.
          const statement = this.statement()
          cases.push({ kind: 'Case', from: statement.from, to: statement.to, parent: NO_PARENT, labels: [], guard: null, isArrow: false, statements: [statement] })
        }
        if (this.index === before) this.index += 1
      }
      this.switchDepth -= 1
      this.accept('}')
    }
    return { kind: 'Switch', from, to: this.end, parent: NO_PARENT, selector, cases }
  }

  private switchCase(): CaseNode {
    const result: CaseNode = {
      kind: 'Case', from: this.start, to: this.start, parent: NO_PARENT, labels: [], guard: null, isArrow: false, statements: [],
    }
    if (this.accept('case')) {
      do {
        if (this.is('default')) this.index += 1
        else result.labels.push(this.caseLabel())
      } while (this.accept(','))
      if (this.isWord('when')) {
        this.index += 1
        result.guard = this.ternary()
      }
    } else {
      this.index += 1
    }
    if (this.accept('->')) {
      result.isArrow = true
      if (!this.is('}') && !this.is('case') && !this.is('default')) result.statements.push(this.statement())
    } else {
      this.accept(':')
      result.statements = this.statements()
    }
    // Whatever is typed before the next label belongs to this group.
    result.to = result.isArrow ? this.end : Math.max(this.end, this.start)
    return result
  }

  private caseLabel(): ExpressionNode | PatternNode {
    const after = this.skipType(this.index)
    if (after >= 0 && (this.is('(', after) || (this.isName(after) && !this.isWord('when', after))
      || (this.isWord('when', after) && (this.is('->', after + 1) || this.isWord('when', after + 1))))) return this.pattern()
    return this.binary(1)
  }

  private pattern(): PatternNode {
    const from = this.start
    const modifiers = this.modifiers()
    const type = this.type()
    let nested: PatternNode[] | null = null
    let variable: VariableNode | null = null
    if (this.is('(')) {
      nested = []
      this.index += 1
      while (this.skipType(this.index) >= 0) {
        nested.push(this.pattern())
        if (!this.accept(',')) break
      }
      this.accept(')')
    }
    if (this.isName() && !this.tokens.lineStart[this.index] && !(this.isWord('when') && !this.is('->', this.index + 1) && !this.is('&&', this.index + 1))) {
      variable = this.variable('pattern', type, modifiers)
    }
    return { kind: 'Pattern', from, to: this.end, parent: NO_PARENT, type, variable, nested }
  }

  // --- expressions -----------------------------------------------------------

  /** An absent operand covers the gap up to the next token, where the cursor is. */
  private missing(): MissingNode {
    return { kind: 'Missing', from: this.end, to: Math.max(this.end, this.start), parent: NO_PARENT }
  }

  expression(): ExpressionNode {
    if (this.isLambda()) return this.lambda()
    const target = this.ternary()
    const operator = this.operatorAt()
    if (!operator || !ASSIGNMENTS.has(operator.text)) return target
    this.index += operator.length
    const value = this.is('{') ? this.arrayInit() : this.expression()
    return { kind: 'Assign', from: target.from, to: Math.max(target.to, value.to), parent: NO_PARENT, operator: operator.text, target, value }
  }

  private isLambda(): boolean {
    if (this.isName()) return this.is('->', this.index + 1)
    if (!this.is('(')) return false
    // Look at the tokens a parameter list may hold before scanning for its end.
    const next = this.index + 1
    if (!this.is(')', next) && !this.isName(next) && !this.is('final', next) && !this.is('@', next)
      && !PRIMITIVES.has(this.tokens.text[next])) return false
    return this.is('->', this.skipGroup(this.index))
  }

  private lambda(): ExpressionNode {
    const from = this.start
    const parameters: VariableNode[] = []
    if (this.isName()) {
      parameters.push(this.variable('lambdaParameter', null, []))
    } else {
      this.index += 1
      while (!this.is(')') && !this.atEnd()) {
        const before = this.index
        const modifiers = this.modifiers()
        const after = this.skipType(this.index)
        if (this.isName() && (this.is(',', this.index + 1) || this.is(')', this.index + 1))) {
          parameters.push(this.variable('lambdaParameter', null, modifiers))
        } else if (after >= 0) {
          const type = this.type()
          const varargs = this.accept('...')
          if (this.isName()) {
            const parameter = this.variable('lambdaParameter', type, modifiers)
            parameter.varargs = varargs
            if (varargs) parameter.dims += 1
            parameters.push(parameter)
          }
        }
        if (!this.accept(',') && this.index === before) this.index += 1
      }
      this.accept(')')
    }
    this.accept('->')
    const body = this.is('{') ? this.block() : this.expression()
    return { kind: 'Lambda', from, to: Math.max(this.end, body.to === body.from ? this.end : body.to), parent: NO_PARENT, parameters, body }
  }

  private ternary(): ExpressionNode {
    const condition = this.binary(1)
    if (!this.is('?')) return condition
    this.index += 1
    const whenTrue = this.expression()
    let whenFalse: ExpressionNode
    if (this.accept(':')) whenFalse = this.isLambda() ? this.lambda() : this.ternary()
    else whenFalse = this.missing()
    return {
      kind: 'Conditional', from: condition.from, to: Math.max(whenTrue.to, whenFalse.to), parent: NO_PARENT, condition, whenTrue, whenFalse,
    }
  }

  private binary(minimum: number): ExpressionNode {
    let left = this.unary()
    for (;;) {
      const operator = this.operatorAt()
      const precedence = operator ? PRECEDENCE[operator.text] ?? 0 : 0
      if (!operator || precedence < minimum) return left
      if ((operator.text === '&&' || operator.text === '||') && this.tokens.kind[this.index] !== TOKEN_OPERATOR) return left
      this.index += operator.length
      if (operator.text === 'instanceof') {
        this.accept('final')
        const pattern = this.pattern()
        left = { kind: 'InstanceOf', from: left.from, to: Math.max(left.to, this.end), parent: NO_PARENT, operand: left, pattern }
        continue
      }
      const right = this.binary(precedence + 1)
      left = {
        kind: 'Binary', from: left.from, to: Math.max(left.to, right.to), parent: NO_PARENT, operator: operator.text, left, right,
      }
    }
  }

  private unary(): ExpressionNode {
    const from = this.start
    const text = this.tokens.text[this.index]
    if (this.tokens.kind[this.index] === TOKEN_OPERATOR) {
      if (text === '++' || text === '--') {
        this.index += 1
        const operand = this.unary()
        return { kind: 'Update', from, to: Math.max(this.end, operand.to), parent: NO_PARENT, operator: text, operand }
      }
      if (text === '+' || text === '-' || text === '!' || text === '~') {
        this.index += 1
        const operand = this.unary()
        return { kind: 'Unary', from, to: Math.max(this.end, operand.to), parent: NO_PARENT, operator: text, operand }
      }
      if (text === '(' && this.isCast()) {
        this.index += 1
        const types = [this.type()]
        while (this.accept('&')) types.push(this.type())
        this.accept(')')
        const operand = this.isLambda() ? this.lambda() : this.unary()
        return { kind: 'Cast', from, to: Math.max(this.end, operand.to), parent: NO_PARENT, types, operand }
      }
    }
    return this.postfix(this.primary())
  }

  private isCast(): boolean {
    let after = this.skipType(this.index + 1)
    if (after < 0) return false
    const isPrimitive = this.tokens.kind[after - 1] === TOKEN_KEYWORD
    while (this.is('&', after)) {
      after = this.skipType(after + 1)
      if (after < 0) return false
    }
    if (!this.is(')', after)) return false
    if (isPrimitive) return true
    const next = after + 1
    switch (this.tokens.kind[next]) {
      case TOKEN_NAME: return !this.tokens.lineStart[next] || this.is('>', after - 1)
      case TOKEN_NUMBER:
      case TOKEN_STRING:
      case TOKEN_CHAR: return true
      case TOKEN_KEYWORD: return EXPRESSION_KEYWORDS.has(this.tokens.text[next]) || (PRIMITIVES.has(this.tokens.text[next]) && this.is('.', next + 1))
      case TOKEN_OPERATOR: return this.is('(', next) || this.is('!', next) || this.is('~', next)
      default: return false
    }
  }

  private primary(): ExpressionNode {
    const from = this.start
    const text = this.tokens.text[this.index]
    switch (this.tokens.kind[this.index]) {
      case TOKEN_NAME: {
        if (this.is('<', this.index + 1) || this.is('[', this.index + 1) || this.is('.', this.index + 1)) {
          const typed = this.typeExpression()
          if (typed) return typed
        }
        this.index += 1
        if (this.is('(')) return this.call(null, [], this.index - 1)
        return { kind: 'Name', from, to: this.end, parent: NO_PARENT, name: text }
      }
      case TOKEN_NUMBER: return this.literal(numberKind(text))
      case TOKEN_STRING: return this.literal('String')
      case TOKEN_CHAR: return this.literal('char')
      case TOKEN_KEYWORD: break
      default: {
        if (text !== '(' || this.tokens.kind[this.index] !== TOKEN_OPERATOR) return this.missing()
        this.index += 1
        const expression = this.expression()
        this.closeParenthesis()
        return { kind: 'Paren', from, to: this.end, parent: NO_PARENT, expression }
      }
    }
    switch (text) {
      case 'true':
      case 'false': return this.literal('boolean')
      case 'null': return this.literal('null')
      case 'this':
        this.index += 1
        if (this.is('(')) return this.call(null, [], this.index - 1)
        return { kind: 'This', from, to: this.end, parent: NO_PARENT, qualifier: null }
      case 'super':
        this.index += 1
        if (this.is('(')) return this.call(null, [], this.index - 1)
        return { kind: 'Super', from, to: this.end, parent: NO_PARENT, qualifier: null }
      case 'new': return this.creation(null, from)
      case 'switch': return this.switchNode()
      default: return (PRIMITIVES.has(text) ? this.typeExpression() : null) ?? this.missing()
    }
  }

  /** `int[].class`, `int[]::new`, or `List<String>::new`, whose left side can only be a type. */
  private typeExpression(): ExpressionNode | null {
    const from = this.start
    const after = this.skipType(this.index)
    if (after < 0) return null
    const isPrimitive = this.tokens.kind[this.index] === TOKEN_KEYWORD
    if (!isPrimitive && !this.is('>', after - 1) && !this.is(']', after - 1)) return null
    if (this.is('.', after) && this.is('class', after + 1)) {
      const type = this.type()
      this.index += 2
      return { kind: 'ClassLiteral', from, to: this.end, parent: NO_PARENT, type }
    }
    if (!this.is('::', after)) return null
    return this.methodReference(this.type(), from)
  }

  private methodReference(target: ExpressionNode | TypeNode, from: number): ExpressionNode {
    this.accept('::')
    if (this.is('<') && this.skipTypeArguments(this.index) >= 0) this.typeArguments()
    const nameFrom = this.end
    let name = ''
    if ((this.isName() && !this.tokens.lineStart[this.index]) || this.is('new')) {
      name = this.tokens.text[this.index]
      this.index += 1
    }
    return {
      kind: 'MethodRef', from, to: this.end, parent: NO_PARENT, target, name, nameFrom: name ? this.end - name.length : nameFrom, nameTo: this.end,
    }
  }

  private literal(literal: LiteralNode['literal']): LiteralNode {
    const from = this.start
    const text = this.tokens.text[this.index]
    this.index += 1
    return { kind: 'Literal', from, to: this.end, parent: NO_PARENT, literal, text }
  }

  private call(target: ExpressionNode | null, typeArgs: TypeNode[], nameIndex: number): ExpressionNode {
    const { args, from: argsFrom, to: argsTo } = this.argumentList()
    return {
      kind: 'Call', from: target?.from ?? this.tokens.from[nameIndex], to: this.end, parent: NO_PARENT, target, typeArgs,
      name: this.tokens.text[nameIndex], nameFrom: this.tokens.from[nameIndex], nameTo: this.tokens.to[nameIndex], args, argsFrom, argsTo,
    }
  }

  /** Arguments up to the closing parenthesis, or up to the next statement when it is missing. */
  private argumentList(): { args: ExpressionNode[]; from: number; to: number } {
    const from = this.start
    const args: ExpressionNode[] = []
    this.index += 1
    if (this.accept(')')) return { args, from, to: this.end }
    for (;;) {
      const before = this.index
      args.push(this.expression())
      if (this.accept(',')) continue
      if (this.accept(')')) return { args, from, to: this.end }
      if (this.startsStatement(this.index) || this.tokens.lineStart[this.index] || this.is('{')) break
      // `foo(a |b)`: a word typed before an existing argument starts the next one.
      if (this.tokens.kind[this.index] === TOKEN_OPERATOR && !this.is('(')) this.index += 1
      if (this.startsStatement(this.index)) break
      if (this.index === before) this.index += 1
    }
    return { args, from, to: Math.max(this.end, args.at(-1)!.to) }
  }

  private creation(outer: ExpressionNode | null, from: number): ExpressionNode {
    this.index += 1
    if (this.is('<') && this.skipTypeArguments(this.index) >= 0) this.typeArguments()
    const type = this.type(false)
    if (this.is('[')) {
      const sizes: ExpressionNode[] = []
      let dims = 0
      while (this.is('[')) {
        this.index += 1
        dims += 1
        if (this.accept(']')) continue
        sizes.push(this.expression())
        if (!this.accept(']')) break
      }
      const init = this.is('{') ? this.arrayInit() : null
      return { kind: 'NewArray', from, to: this.end, parent: NO_PARENT, type, sizes, dims, init }
    }
    const argumentList = this.is('(') ? this.argumentList() : { args: [], from: this.end, to: this.end }
    let body: ClassNode | null = null
    if (this.is('{') && argumentList.to > argumentList.from) {
      body = this.newClass('anonymous', this.start, [])
      this.classBody(body)
    }
    return {
      kind: 'New', from, to: this.end, parent: NO_PARENT, outer, type, args: argumentList.args, argsFrom: argumentList.from,
      argsTo: argumentList.to, body,
    }
  }

  private postfix(primary: ExpressionNode): ExpressionNode {
    let result = primary
    const from = primary.from
    for (;;) {
      if (this.is('.')) {
        this.index += 1
        const typeArgs = this.is('<') && this.skipTypeArguments(this.index) >= 0 ? this.typeArguments() : []
        if (this.is('new')) {
          result = this.creation(result, from)
        } else if (this.is('class')) {
          this.index += 1
          result = { kind: 'ClassLiteral', from, to: this.end, parent: NO_PARENT, type: typeOfName(result) }
        } else if (this.is('this')) {
          this.index += 1
          result = { kind: 'This', from, to: this.end, parent: NO_PARENT, qualifier: result }
        } else if (this.is('super')) {
          this.index += 1
          if (this.is('(')) result = this.call(result, typeArgs, this.index - 1)
          else result = { kind: 'Super', from, to: this.end, parent: NO_PARENT, qualifier: result }
        } else if (this.isName()) {
          this.index += 1
          if (this.is('(')) {
            result = this.call(result, typeArgs, this.index - 1)
          } else {
            const nameIndex = this.index - 1
            result = {
              kind: 'Select', from, to: this.end, parent: NO_PARENT, target: result, name: this.tokens.text[nameIndex],
              nameFrom: this.tokens.from[nameIndex], nameTo: this.end,
            }
          }
        } else {
          result = { kind: 'Select', from, to: this.end, parent: NO_PARENT, target: result, name: '', nameFrom: this.end, nameTo: this.end }
        }
      } else if (this.is('[')) {
        this.index += 1
        const index = this.expression()
        this.accept(']')
        result = { kind: 'Index', from, to: Math.max(this.end, index.to), parent: NO_PARENT, target: result, index }
      } else if ((this.is('++') || this.is('--')) && !(this.tokens.lineStart[this.index] && this.isName(this.index + 1))) {
        this.index += 1
        result = { kind: 'Update', from, to: this.end, parent: NO_PARENT, operator: this.tokens.text[this.index - 1], operand: result }
      } else if (this.is('::')) {
        result = this.methodReference(result, from)
      } else {
        return result
      }
    }
  }

  /** Parse the whole input as one expression, for text that is not in the file. */
  onlyExpression(): ExpressionNode {
    return this.expression()
  }

  onlyType(): TypeNode {
    return this.type()
  }

  finished(): boolean {
    return this.atEnd()
  }
}

/** `Foo.Bar` before `.class`. */
function typeOfName(node: ExpressionNode): TypeNode | null {
  const segments: TypeSegment[] = []
  for (let current = node; ;) {
    if (current.kind === 'Name') {
      segments.unshift({ name: current.name, from: current.from, to: current.to, args: null })
      break
    }
    if (current.kind !== 'Select') return null
    segments.unshift({ name: current.name, from: current.nameFrom, to: current.nameTo, args: null })
    current = current.target
  }
  return {
    kind: 'Type', from: node.from, to: node.to, parent: NO_PARENT, primitive: null, segments, dims: 0, wildcard: null, bound: null, args: [],
  }
}

function numberKind(text: string): LiteralNode['literal'] {
  const isHex = /^0[xX]/.test(text)
  if (/[lL]$/.test(text)) return 'long'
  if (/^0[bB]/.test(text)) return 'int'
  if (isHex) return /[pP]/.test(text) ? (/[fF]$/.test(text) ? 'float' : 'double') : 'int'
  if (/[fF]$/.test(text)) return 'float'
  return /[.eEdD]/.test(text) ? 'double' : 'int'
}

export interface JavaParse {
  unit: UnitNode
  tokens: JavaTokens
}

export function parseJava(source: string, tokens = tokenizeJava(source)): JavaParse {
  return { unit: new Parser(source, tokens).unit(), tokens }
}

/** Parse detached expression text; null when it is not exactly one expression. */
export function parseJavaExpression(text: string): ExpressionNode | null {
  const parser = new Parser(text, tokenizeJava(text))
  const result = parser.onlyExpression()
  if (!parser.finished() || result.kind === 'Missing') return null
  setParents(result)
  return result
}

export function parseJavaType(text: string): TypeNode | null {
  const parser = new Parser(text, tokenizeJava(text))
  const result = parser.onlyType()
  if (!parser.finished() || (!result.primitive && result.segments.length === 0)) return null
  setParents(result)
  return result
}
