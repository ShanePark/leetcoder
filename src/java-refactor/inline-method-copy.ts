import type { JavaMethod, JavaType } from '../java-types'
import type { JavaRange, JavaSyntaxNode } from './types'
import { children, descendants, firstChildNamed, nearestAncestor, statementEnd, TYPE_NODES } from './syntax'
import { isMember, isTypeName } from './scope'
import { COMMENTS, covers } from './selection'
import { accessOf, argumentsOf, codeOf, operandsOf, receiverOf, type JavaCodeIndex } from './evaluation/code-index'
import { InliningRefusal } from './inlining-refusal'
import { javaTypeBasedName, uniqueJavaName } from './names'
import { lineColumn, type JavaDraftChange, type JavaKeptLines } from './layout'

type Node = JavaSyntaxNode

const CLASS_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody', 'AnnotationTypeBody'])
const NAMES = new Set(['Definition', 'Identifier', 'TypeName', 'this', 'super'])

/** The body of the class that a piece of code belongs to. */
export function bodyAround(node: Node): Node | null {
  return nearestAncestor(node, CLASS_BODIES)
}

function topLevelClass(node: Node): number {
  let current = node
  while (current.parent?.parent) current = current.parent
  return current.from
}

function isStatic(declaration: Node): boolean {
  return /^(?:StaticInitializer|EnumDeclaration|InterfaceDeclaration)$/.test(declaration.name)
    || Boolean(declaration.getChild('Modifiers')?.getChild('static'))
}

/** Whether every object of a class belongs to an object of the class around it. */
function isInner(declaration: Node): boolean {
  return declaration.parent!.name !== 'InterfaceBody' && declaration.parent!.parent !== null && !isStatic(declaration)
}

/** Whether code runs for an object of the class around it that also holds the class with `body`. */
function isInstanceCode(node: Node, body: Node): boolean {
  let around = node
  for (; !covers(around, body) || !CLASS_BODIES.has(around.name); around = around.parent) {
    if (!around.parent || isStatic(around)) return false
  }
  return true
}

/** The expression that a `return` gives back. */
export function returnedValue(statement: Node): Node | null {
  return operandsOf(statement)[0] ?? null
}

/**
 * The code of a method, written as statements for the place of one of its
 * calls: parameters become variables, and names that mean something else
 * there are changed.
 */
export class MethodCopy {
  private text = ''
  private readonly names: { node: Node | null; offset: number }[] = []
  private readonly kept: JavaKeptLines[] = []
  private readonly words = new Map<number, string>()
  private readonly taken: Set<string>
  private readonly line: number
  /** The variable for the object the method is called on, when that is another one than `this`. */
  private readonly self: { name: string; readonly type: JavaType; readonly value: Node } | null = null

  constructor(
    private readonly code: JavaCodeIndex,
    private readonly method: Node,
    private readonly info: JavaMethod,
    private readonly call: Node,
    /** Names that the code after the call uses or declares. */
    following: ReadonlySet<string>,
  ) {
    const { types } = code
    this.line = code.line(call.getChild('MethodName')!.from)
    const names = this.namesIn(method)
    const visible = types.visibleVariables(call.from)
    const locals = new Set(visible.filter((variable) => !isMember(variable)).map(({ name }) => name))
    // The arguments are written after the parameters before them.
    const used = new Set([...following, ...this.namesIn(call).map((name) => code.text(name))])
    this.taken = new Set([...locals, ...used, ...names.map((name) => code.text(name))])

    const receiver = receiverOf(call)
    if (receiver?.name === 'super') this.refuse(`The call on line ${this.line} runs ${info.name} of the superclass.`)
    if (receiver && receiver.name !== 'this' && !isTypeName(code, receiver)) {
      const type = types.typeOf(receiver)
      const owner = type && types.asSuper(type, info.declaringType)
      if (!owner) this.refuse(`The type of ${code.text(receiver)} on line ${this.line} is not known.`)
      this.self = { name: '', type: owner, value: receiver }
    }
    this.chooseNames(names, locals, used)
  }

  private refuse(reason: string): never {
    throw new InliningRefusal(reason)
  }

  private namesIn(range: Node): Node[] {
    return descendants(range, (node) => NAMES.has(node.name))
  }

  /** A name that nothing around the call or in the method has. */
  freeName(base: string): string {
    const name = uniqueJavaName(base, this.taken)
    this.taken.add(name)
    return name
  }

  // --- names ---------------------------------------------------------------------

  private chooseNames(names: readonly Node[], locals: ReadonlySet<string>, following: ReadonlySet<string>): void {
    const { code, method, info, call, self } = this
    const { types } = code
    const body = method.getChild('Block')!
    const owner = bodyAround(method)!
    const isSameObject = !self && bodyAround(call)?.from === owner.from
    const isOtherClass = topLevelClass(call) !== topLevelClass(method)
    /** Whether the code at the call can use the object of a class around the method as well. */
    const hasOuterObject = !self || isInstanceCode(call, owner)
    const renamed = new Map<number, string>()
    for (const name of names) {
      const variable = name.name === 'Definition' ? code.variable(name) : null
      if (!variable || isMember(variable)) continue
      // Names inside a nested block or function are gone when the code after the call runs.
      const list = nearestAncestor(name, new Set(['FormalParameters', 'LocalVariableDeclaration', 'Block', 'LambdaExpression']))!
      const isOpen = list.parent!.from === (list.name === 'FormalParameters' ? method.from : body.from) && list.name !== 'Block'
      if (locals.has(variable.name) || (isOpen && following.has(variable.name))) renamed.set(name.from, this.freeName(variable.name))
    }
    // Last, because this variable is often inlined, and then its name is free again.
    if (self) self.name = this.freeName(javaTypeBasedName(types.format(self.type)))

    /** What has to stand before the name of a member of the class `declaring`. */
    const qualifier = (name: string, isStatic: boolean, declaring: string | null, isVisible: boolean): string => {
      if (declaring === null) return ''
      if (!isStatic) {
        if (self && types.asSuper({ kind: 'class', name: info.declaringType, args: [] }, declaring)) return `${self.name}.`
        if (!isVisible && isSameObject) return 'this.'
        if (!hasOuterObject) this.refuseMeaning(name)
      } else if (!isVisible && code.classNamed(declaring)) return `${this.pathOf(declaring) ?? this.refuseMeaning(name)}.`
      return isVisible ? '' : this.refuseMeaning(name)
    }
    const checkAccess = (name: string, declaration: JavaRange | null): void => {
      if (!isOtherClass || !declaration) return
      const declared = nearestAncestor(code.definitionAt(declaration.from), new Set(['FieldDeclaration', 'MethodDeclaration', 'ConstructorDeclaration']))
      if (declared?.getChild('Modifiers')?.getChild('private')) this.refuse(`${name} is private, so line ${this.line} cannot use it.`)
    }
    /** A member of a class that the method itself defines. */
    const isWithinMethod = ({ declaration }: { declaration: JavaRange | null }): boolean => declaration !== null && covers(method, declaration)
      && declaration.from !== info.declaration!.from
    const visible = types.visibleVariables(call.from)
    const typeArguments = this.typeArguments(owner)
    for (const name of names) {
      const text = code.text(name)
      const type = name.name === 'TypeName' || (name.name === 'Identifier' && isTypeName(code, name)) ? types.typeNameOf(name) : null
      if (type) {
        if (type.kind === 'typeParameter') this.words.set(name.from, typeArguments.get(text) ?? text)
        else if (type.declaration && !isWithinMethod(type) && name.parent!.name !== 'ScopedTypeName') {
          this.words.set(name.from, this.pathOf(type.qualifiedName) ?? text)
          const declared = code.definitionAt(type.declaration.from)!.parent!
          if (name.parent!.name === 'ObjectCreationExpression' && isInner(declared) && !isSameObject
            && (declared.parent!.from === owner.from || !hasOuterObject)) this.refuse(`${text} on line ${code.line(name.from)} belongs to another object than the code on line ${this.line}.`)
        }
        continue
      }
      if (name.name === 'this' || name.name === 'super') {
        if (bodyAround(name)!.from !== owner.from) continue
        // Not the end of `Outer.this`.
        if (name.name === 'this' && self && name.parent!.lastChild!.from !== name.from) this.words.set(name.from, self.name)
        else if (!isSameObject) this.refuse(`${text} means another object where ${info.name} is called on line ${this.line}.`)
      } else if (name.parent!.name === 'MethodName') {
        const invocation = name.parent!.parent!
        const called = types.methodOf(invocation)
        if (!called || isWithinMethod(called)) continue
        checkAccess(text, called.declaration)
        if (receiverOf(invocation)) continue
        const isVisible = types.methodsVisibleAt(call.from).some((candidate) => (
          candidate.declaration?.from === called.declaration?.from && candidate.declaringType === called.declaringType))
        this.words.set(name.from, qualifier(text, called.isStatic, called.declaringType, isVisible) + text)
      } else if (name.name !== 'TypeName') {
        const variable = code.variable(name)
        if (!variable || (isMember(variable) && isWithinMethod(variable))) continue
        if (!isMember(variable)) this.words.set(name.from, renamed.get(variable.declaration?.from ?? -1) ?? text)
        else {
          checkAccess(text, variable.declaration)
          if (name.name === 'Definition' || accessOf(name) !== name || name.parent!.name === 'SwitchLabel') continue
          const isVisible = visible.some((candidate) => candidate.name === text
            && candidate.declaration?.from === variable.declaration?.from && candidate.declaringType === variable.declaringType)
          this.words.set(name.from, qualifier(text, variable.isStatic, variable.declaringType, isVisible) + text)
        }
      }
    }
  }

  /** The shortest name of a class that means it at the call. */
  private pathOf(qualifiedName: string): string | undefined {
    const parts = qualifiedName.split('.')
    return parts.map((_, index) => parts.slice(-index - 1).join('.')).find((path) => {
      const found = this.code.types.resolveType(path, this.call.from)
      return found?.kind === 'class' && found.name === qualifiedName
    })
  }

  /** What the type parameters of the class are for the object of the call. */
  private typeArguments(owner: Node): Map<string, string> {
    const { code, call, self } = this
    const values = self?.type.kind === 'class' ? self.type.args : []
    const parameters = children(owner.parent!.getChild('TypeParameters') ?? owner).filter((node) => node.name === 'TypeParameter')
    if (values.length !== parameters.length || values.some((value) => value.kind === 'wildcard')) return new Map()
    return new Map(parameters.map((parameter, index) => [code.text(parameter.getChild('Definition')!), code.types.format(values[index], call.from)]))
  }

  private refuseMeaning(name: string): never {
    this.refuse(`${name} means something else where ${this.info.name} is called on line ${this.line}.`)
  }

  /** Every name in the copied code still has to mean what it meant in the method. */
  checkMeaning(positions: readonly number[], after: JavaCodeIndex, moved: (position: number) => number): void {
    const { code } = this
    const places = new Map(this.names.flatMap(({ node }, index) => (node ? [[node.from, positions[index]]] : [])))
    const isSame = (
      before: { declaration: JavaRange | null; declaringType?: string | null } | null,
      now: { declaration: JavaRange | null; declaringType?: string | null } | null,
    ): boolean => {
      if (!before || !now) return before === now
      const copied = before.declaration && places.get(before.declaration.from)
      if (copied) return now.declaration?.from === copied
      return now.declaration?.from === (before.declaration ? moved(before.declaration.from) : undefined) && before.declaringType === now.declaringType
    }
    for (const { node } of this.names) {
      if (!node || node.name === 'this' || node.name === 'super') continue
      const text = this.words.get(node.from) ?? code.text(node)
      const from = places.get(node.from)! + text.lastIndexOf('.') + 1
      const range = { from, to: places.get(node.from)! + text.length }
      const type = node.name === 'TypeName' ? code.types.typeNameOf(node) : null
      const isUnchanged = node.name === 'TypeName'
        ? type?.qualifiedName === after.types.typeNameOf(range)?.qualifiedName || (type?.kind === 'typeParameter' && this.words.get(node.from) !== code.text(node))
        : node.parent!.name === 'MethodName' ? isSame(code.types.methodOf(node), after.types.methodOf(range))
          : isSame(code.variable(node), after.types.variableOf(range))
      if (!isUnchanged) this.refuseMeaning(code.text(node))
    }
  }

  // --- text ----------------------------------------------------------------------

  write(text: string): void {
    this.text += text
  }

  /** Remember the place where the text goes on, and give its number. */
  mark(): number {
    return this.names.push({ node: null, offset: this.text.length }) - 1
  }

  /** Write code of the method with the names it needs around the call. */
  copy(node: Node, start = node.from, end = statementEnd(this.code.source, node)): void {
    const { code } = this
    const from = this.text.length
    let position = start
    for (const name of this.namesIn(node)) {
      if (name.from < start || name.to > end) continue
      this.text += code.source.slice(position, name.from)
      this.names.push({ node: name, offset: this.text.length })
      this.text += this.words.get(name.from) ?? code.text(name)
      position = name.to
    }
    this.text += code.source.slice(position, end)
    this.keep(from, start)
  }

  /** Write code from around the call as it is. */
  private quote(node: Node): void {
    const from = this.text.length
    this.text += this.code.text(node)
    this.keep(from, node.from)
  }

  private keep(from: number, original: number): void {
    this.kept.push({ from, to: this.text.length, column: lineColumn(this.code.source, original) })
  }

  /** Declare a variable for the object and one for each parameter, and give the numbers of the marks at their names. */
  declareParameters(): number[] {
    const { code, method, info, call, self } = this
    const values = argumentsOf(call)
    const parameters = children(method.getChild('FormalParameters')!).filter((node) => /Parameter$/.test(node.name))
    const marks: number[] = []
    if (self) {
      this.write(`${code.types.format(self.type, call.from)} `)
      marks.push(this.mark())
      this.write(`${self.name} = `)
      this.quote(self.value)
      this.write(';\n')
    }
    parameters.forEach((parameter, index) => {
      const type = firstChildNamed(parameter, TYPE_NODES)!
      const definition = descendants(parameter).find((node) => node.name === 'Definition')!
      const isRepeated = parameter.name === 'SpreadParameter'
      if (isRepeated) {
        this.copy(type)
        this.write('[] ')
        marks.push(this.mark())
        this.copy(definition)
      } else {
        this.copy(parameter, type.from, definition.from)
        marks.push(this.mark())
        this.copy(parameter, definition.from)
      }
      this.write(' = ')
      const rest = values.slice(index)
      if (isRepeated && !this.takesArray(rest)) {
        if (type.name === 'GenericType') this.refuse(`${info.name} takes a variable number of generic arguments, which only a call can pass.`)
        this.write('{')
        rest.forEach((value, position) => {
          if (position > 0) this.write(', ')
          this.quote(value)
        })
        this.write('}')
      } else if (values[index]) this.quote(values[index])
      else this.refuse(`The call on line ${this.line} does not pass all parameters of ${info.name}.`)
      this.write(';\n')
    })
    return marks
  }

  /** Whether the variable arguments are given as one array. */
  private takesArray(values: readonly Node[]): boolean {
    if (values.length !== 1) return false
    const { types } = this.code
    const type = types.typeOf(values[0])
    const result = type && type.kind !== 'null' ? types.isAssignable(type, this.info.parameters.at(-1)!.type) : null
    if (result === null) this.refuse(`It is not certain what ${this.code.text(values[0])} on line ${this.line} passes to ${this.info.name}.`)
    return result
  }

  /** Write the statements of the method. `end` writes the last `return`, or leaves it out. */
  copyStatements(end: ((statement: Node) => void) | null): void {
    const { code, method } = this
    const items = children(method.getChild('Block')!).filter((node) => node.name !== '{' && node.name !== '}')
    const last = items.filter((node) => !COMMENTS.has(node.name)).at(-1)
    let previous: Node | null = null
    for (const item of items) {
      const isReplaced = end !== null && item === last && item.name === 'ReturnStatement'
      const between = previous ? code.source.slice(statementEnd(code.source, previous), item.from) : ''
      const separator = between.replace(/[^\n]/g, '') || (previous && COMMENTS.has(item.name) ? between || ' ' : '\n')
      const start = this.text.length
      if (this.text !== '' && !(previous === null && this.text.endsWith('\n'))) this.write(separator)
      const from = this.text.length
      if (isReplaced) end(item)
      else this.copy(item)
      if (this.text.length === from) {
        this.text = this.text.slice(0, start)
        previous = null
      } else previous = item
    }
    this.text = this.text.trimEnd()
  }

  /** Write a declaration of `name` with the value of a `return`. */
  copyResult(name: string, statement: Node): number {
    this.copy(firstChildNamed(this.method, TYPE_NODES)!)
    this.write(' ')
    const mark = this.mark()
    this.write(`${name} = `)
    const start = statement.getChild('return')!.to
    this.copy(statement, start + /^\s*/.exec(this.code.source.slice(start))![0].length)
    return mark
  }

  isEmpty(): boolean {
    return this.text === ''
  }

  /** Whether the first declared variable holds the object that the method is called on. */
  get hasReceiver(): boolean {
    return this.self !== null
  }

  /** The written code as the change of a draft. */
  replacing({ from, to }: JavaRange, before = '', after = ''): JavaDraftChange {
    return {
      from,
      to,
      insert: before + this.text + after,
      names: this.names.map(({ offset }) => before.length + offset),
      copied: this.kept.map((kept) => ({ ...kept, from: before.length + kept.from, to: before.length + kept.to })),
    }
  }

  /** The comments of the method that do not stand inside `value`. */
  commentsOutside(value: Node): string[] {
    return descendants(this.method.getChild('Block')!, (node) => COMMENTS.has(node.name) && !covers(value, node)).map((node) => this.code.text(node))
  }
}

/** The statements of a method, without comments. */
export function statementsOf(method: Node): Node[] {
  return codeOf(method.getChild('Block')!).filter((node) => node.name !== '{' && node.name !== '}')
}
