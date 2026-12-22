import type { JavaType } from '../../java-types'
import type { JavaOperandGroup } from '../operators'
import type { JavaSyntaxNode } from '../types'
import { children, descendants, nearestAncestor } from '../syntax'
import { isJavaVariableName, isMember, isTypeName } from '../scope'
import {
  accessedName, accessOf, argumentsOf, codeOf, hasValue, operandsOf, outsideParentheses, receiverOf, withoutParentheses, type JavaCodeIndex,
} from './code-index'
import { hasContents, isLibraryClass, type JavaPlaces, type Place } from './places'

type Node = JavaSyntaxNode

export interface Access { place: Place; node: Node }

/** What running code reads and changes. */
export interface Effects {
  reads: Map<string, Access>
  writes: Map<string, Access>
  /** Statements that can leave the code before its end. */
  exits: Node[]
  /** Code that the syntax tree does not describe. */
  unreadable: Node | null
}

/** Methods, constructors, and class bodies of this file that also run, with the expression that runs them. */
interface OwnEffects extends Effects { calls: Map<Node, Node> }

const LOOPS = ['WhileStatement', 'DoStatement', 'ForStatement', 'EnhancedForStatement']
const TYPE_DECLARATIONS = /^(?:Class|Interface|Enum|Record|AnnotationType)Declaration$/

/** Library classes whose methods change nothing but their own objects and the arguments listed below. */
const CONTAINED = /^java\.(?:math|time|util\.(?:stream|function|regex)|util\.concurrent\.atomic|io|text)\.|^java\.util\.[A-Z]|^java\.lang\.(?!System$|Thread|Runtime|Process|reflect)/
const READERS = /^(?:get\w*|size|isEmpty|contains\w*|peek\w*|first\w*|last\w*|floor\w*|ceiling\w*|higher\w*|lower\w*|element\w*|indexOf|keySet|values|entrySet|navigableKeySet|length|charAt|substring|toString|equals|hashCode|stream|parallelStream|chars|head\w+|tail\w+|sub[LMS]\w+|descending\w+|reversed|toArray|search|compareTo|cardinality|nextSetBit|nextClearBit|previousSetBit|previousClearBit|intersects|clone|hasNext|hasPrevious|capacity|iterator|listIterator|spliterator|forEach|comparator|isPresent|empty)$/
/** Calls that can run the `equals`, `hashCode`, or comparator of the elements. */
const COMPARES = /^(?:equals|hashCode|toString|contains\w*|indexOf|lastIndexOf|remove\w*|retainAll|sort|max|min|binarySearch|frequency|disjoint)$/
const NEVER_COMPARES = /^(?:size|isEmpty|peek\w*|element|iterator|keySet|values|entrySet|stream|first\w*|last\w*|getFirst|getLast|getKey|getValue|clear)$/
const CHANGES_FIRST_ARGUMENT = /^(?:fill|sort|setAll|parallel\w+|reverse|swap|shuffle|addAll|rotate|replaceAll|copy)$/
const CHANGES_ARGUMENTS = /^(?:toArray|getChars|drainTo|read)$/

function noEffects(): OwnEffects {
  return { reads: new Map(), writes: new Map(), exits: [], unreadable: null, calls: new Map() }
}

/** Add effects to others, as effects of `cause` when it is given. */
export function addEffects(into: Effects, from: Effects, cause?: Node): void {
  for (const kind of ['reads', 'writes'] as const) {
    for (const [key, access] of from[kind]) {
      if (!into[kind].has(key)) into[kind].set(key, cause ? { place: access.place, node: cause } : access)
    }
  }
  if (!cause) into.exits.push(...from.exits)
  into.unreadable ??= from.unreadable && (cause ?? from.unreadable)
}

function keyOf(place: Place): string {
  switch (place.kind) {
    case 'variable': return `variable ${place.declaration}`
    case 'field': return `field ${place.name} ${place.isOwn}`
    case 'contents': return `contents ${place.holder ? `${place.holder.declaration} ${place.name}` : JSON.stringify(place.type)}`
    default: return place.kind
  }
}

/** Works out what the expressions and statements of a file read and change when they run. */
export class EffectAnalysis {
  private readonly own = new Map<string, OwnEffects>()
  private readonly outside = new Map<Node, Effects>()
  private comparators: Node[] | null = null

  constructor(private readonly code: JavaCodeIndex, private readonly places: JavaPlaces) {}

  /** Everything that running code reads and changes, through calls into this file as well. */
  of(part: Node | JavaOperandGroup): Effects {
    const own = 'operator' in part ? this.operationEffects(part) : this.ownEffects('operand' in part ? part.operand : part)
    if (own.calls.size === 0) return own
    const result: Effects = { reads: new Map(own.reads), writes: new Map(own.writes), exits: own.exits, unreadable: own.unreadable }
    for (const [called, cause] of own.calls) addEffects(result, this.outsideOf(called), cause)
    return result
  }

  /** Whether an expression calls a method that calls itself. */
  isRecursive(expression: Node): boolean {
    return [...this.ownEffects(expression).calls.keys()].some((called) => (
      [...this.ownEffects(called).calls.keys()].some((next) => this.reachedFrom(next).has(called))))
  }

  private reachedFrom(called: Node): Set<Node> {
    const reached = new Set([called])
    for (const next of reached) for (const further of this.ownEffects(next).calls.keys()) reached.add(further)
    return reached
  }

  /** What a method, constructor, or class body does to the code that runs it. */
  private outsideOf(called: Node): Effects {
    let result = this.outside.get(called)
    if (result) return result
    result = noEffects()
    for (const next of this.reachedFrom(called)) {
      const own = this.ownEffects(next)
      for (const kind of ['reads', 'writes'] as const) {
        for (const { place, node } of own[kind].values()) {
          const outer = this.outsidePlace(place, next)
          if (outer) result[kind].set(keyOf(outer), { place: outer, node })
        }
      }
      result.unreadable ??= own.unreadable
    }
    this.outside.set(called, result)
    return result
  }

  /** A place as the code around a call knows it, or null for one that exists only during the call. */
  private outsidePlace(place: Place, called: Node): Place | null {
    if (place.kind === 'variable') return null
    if (place.kind === 'field') return place.isOwn && called.name !== 'MethodDeclaration' ? null : place
    if (place.kind !== 'contents') return place
    const { holder } = place
    if (holder && (!holder.isLocal || holder.declaration < called.from || called.to <= holder.declaration)) return place
    return holder?.isNew ? null : { ...place, name: '', holder: null }
  }

  private ownEffects(root: Node): OwnEffects {
    const key = `${root.name} ${root.from} ${root.to}`
    let result = this.own.get(key)
    if (!result) {
      this.own.set(key, result = noEffects())
      for (const part of partsThatRun(root)) this.visit(part, { root, effects: result })
    }
    return result
  }

  /** The effects of an operation that the syntax tree may group in another way than Java. */
  private operationEffects(operation: JavaOperandGroup): OwnEffects {
    const effects = noEffects()
    const run = { root: this.code.root, effects }
    const isText = isLibraryClass(this.code.types.typeOf(operation), /^java\.lang\.String$/)
    const visit = (group: JavaOperandGroup): void => {
      if ('operator' in group) {
        visit(group.left)
        visit(group.right)
      } else {
        this.visit(group.operand, run)
        if (isText) this.readContents(group.operand, group.operand, run)
      }
    }
    visit(operation)
    return effects
  }

  // --- expressions and statements ----------------------------------------------

  private visit(node: Node, run: Run): void {
    const { code } = this
    if (node.type.isError) run.effects.unreadable ??= node
    if (TYPE_DECLARATIONS.test(node.name)) return
    switch (node.name) {
      case 'LambdaExpression':
      case 'ClassBody': return this.visitCapture(node, run)
      case 'MethodReference':
        // `name::length` looks `name` up at once.
        if (hasValue(node.firstChild!) && !isTypeName(code, node.firstChild!)) this.visit(node.firstChild!, run)
        return
      case 'MethodInvocation': return this.visitCall(node, run)
      case 'ObjectCreationExpression': return this.visitCreation(node, run)
      case 'ExplicitConstructorInvocation':
        this.visitParts(node, run)
        return write(run, { kind: 'anything' }, node)
      case 'AssignmentExpression': {
        const [target, ...rest] = codeOf(node)
        this.visitTarget(target, code.text(rest[0]) !== '=', node, run)
        for (const part of rest) this.visit(part, run)
        return
      }
      case 'UpdateExpression': return this.visitTarget(operandsOf(node)[0], true, node, run)
      case 'VariableDeclarator': {
        this.visitParts(node, run)
        const name = node.getChild('Definition')
        if (name && node.getChild('AssignOp')) write(run, { kind: 'variable', name: code.text(name), declaration: name.from }, node)
        return
      }
      case 'EnhancedForStatement': {
        const iterated = operandsOf(node.getChild('ForSpec')!).at(-1)
        const type = iterated ? code.types.typeOf(iterated) : null
        if (iterated && (type?.kind === 'array' || isLibraryClass(type, /^java\./))) read(run, this.places.contentsOf(iterated), iterated)
        else write(run, { kind: 'anything' }, node)
        break
      }
      case 'ArrayAccess':
        read(run, this.places.contentsOf(operandsOf(node)[0]), node)
        break
      case 'BinaryExpression':
        // Joining strings prints the operands.
        if (isLibraryClass(code.types.typeOf(node), /^java\.lang\.String$/)) for (const operand of operandsOf(node)) this.readContents(operand, operand, run)
        break
      case 'ReturnStatement':
      case 'ThrowStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        if (this.leaves(node, run.root)) run.effects.exits.push(node)
        break
      case 'FieldAccess':
      case 'Identifier': {
        if (node.name === 'FieldAccess' && !isTypeName(code, node.firstChild!)) this.visit(node.firstChild!, run)
        const place = this.placeOf(node)
        if (place) read(run, place, node)
        return
      }
      default:
    }
    this.visitParts(node, run)
  }

  /** Making a function runs none of its code, but takes over the variables around it. */
  private visitCapture(body: Node, run: Run): void {
    for (const name of descendants(body, isJavaVariableName)) {
      const place = accessOf(name) === name ? this.placeOf(name) : null
      if (place?.kind === 'variable' && !(body.from <= place.declaration && place.declaration < body.to)) read(run, place, body)
    }
  }

  private visitParts(node: Node, run: Run): void {
    for (const part of codeOf(node)) this.visit(part, run)
  }

  /** An assigned variable, field, or element: what it consists of is read, the place itself only by `+=` and the like. */
  private visitTarget(target: Node, isRead: boolean, assignment: Node, run: Run): void {
    const access = withoutParentheses(target)
    if (access.name === 'ArrayAccess') this.visitParts(access, run)
    else if (access.name === 'FieldAccess' && !isTypeName(this.code, access.firstChild!)) this.visit(access.firstChild!, run)
    const place = access.name === 'ArrayAccess' ? this.places.contentsOf(operandsOf(access)[0]) : this.placeOf(access, true)
    if (!place) return
    if (isRead) read(run, place, assignment)
    write(run, place, assignment)
  }

  /** The variable or field that a name stands for, or null when it never changes. */
  private placeOf(access: Node, isTarget = false): Place | null {
    const { code } = this
    const name = accessedName(access)
    if (!name) return null
    const variable = code.variable(name)
    if (variable?.declaration && !isMember(variable)) return { kind: 'variable', name: variable.name, declaration: variable.declaration.from }
    if (!isTarget) {
      if (variable ? variable.isFinal || (variable.declaration && !code.isWritten(variable)) : isTypeName(code, access)) return null
      if (access.name === 'FieldAccess' && code.text(name) === 'length' && code.types.typeOf(access.firstChild!)?.kind === 'array') return null
    }
    const isOwn = (access === name || access.firstChild!.name === 'this') && !variable?.isStatic
    return { kind: 'field', name: code.text(name), isOwn }
  }

  private leaves(jump: Node, root: Node): boolean {
    const label = jump.getChild('Label')
    const targets = new Set(['LambdaExpression', 'MethodDeclaration', 'ConstructorDeclaration'])
    if (label) targets.add('LabeledStatement')
    else if (jump.name === 'ContinueStatement' || jump.name === 'BreakStatement') for (const loop of LOOPS) targets.add(loop)
    if (jump.name === 'BreakStatement') targets.add('SwitchStatement')
    let target = nearestAncestor(jump.parent, targets)
    while (label && target?.name === 'LabeledStatement' && this.code.text(target.firstChild!) !== this.code.text(label)) target = nearestAncestor(target.parent, targets)
    return !target || (target.from <= root.from && root.to <= target.to && target.to - target.from > root.to - root.from)
  }

  // --- calls -----------------------------------------------------------------

  private visitCreation(node: Node, run: Run): void {
    const { code } = this
    for (const part of codeOf(node)) if (part.name === 'ArgumentList' || hasValue(part)) this.visit(part, run)
    if (node.getChild('ClassBody')) return
    if (code.isLibraryCall(node)) {
      for (const argument of argumentsOf(node)) this.readContents(argument, node, run)
      if (argumentsOf(node).length > 0) this.compare(node, run)
      return
    }
    const type = code.types.typeOf(node)
    const declaration = type?.kind === 'class' ? code.classNamed(type.name) : null
    if (!declaration) return write(run, { kind: 'anything' }, node)
    const constructor = code.types.methodOf(node)?.declaration
    if (constructor) run.effects.calls.set(code.definitionAt(constructor.from)!.parent!, node)
    const body = children(declaration).find((child) => /Body$/.test(child.name))
    if (body) run.effects.calls.set(body, node)
    // Creating the first object of a class runs its static initializer.
    if (declaration.getChild('Superclass') || body?.getChild('StaticInitializer')) write(run, { kind: 'anything' }, node)
  }

  private visitCall(call: Node, run: Run): void {
    const { code } = this
    const receiver = receiverOf(call)
    const isStatic = receiver !== null && isTypeName(code, receiver)
    if (receiver && !isStatic) this.visit(receiver, run)
    const given = argumentsOf(call)
    for (const argument of given) this.visit(argument, run)

    const called = code.methodsRunBy(call)
    for (const method of called) {
      run.effects.calls.set(method, call)
      // A lambda may stand for a method without a body.
      if (!method.getChild('Block') && !called.some((other) => other.getChild('Block'))) write(run, { kind: 'anything' }, call)
    }
    const method = code.types.methodOf(call)
    if (method?.declaration || (!method && called.length > 0)) return
    const type = receiver && !isStatic ? code.types.typeOf(receiver) : null
    if (type?.kind === 'array') return this.readContents(receiver!, call, run)
    // `values()` of an enum and the accessors of a record have no declaration.
    if (method && code.classNamed(method.declaringType)) return
    if (!method || !CONTAINED.test(method.declaringType)) return this.visitOutsideCall(call, given, method?.declaringType ?? null, run)

    const name = code.nameOf(call)
    for (const argument of given) {
      this.readContents(argument, call, run)
      const type = code.types.typeOf(argument)
      if (type && code.types.functionalSignature(type)) this.visitFunction(argument, call, run)
      if (CHANGES_ARGUMENTS.test(name) && type?.kind === 'array') write(run, this.places.contentsOf(argument), call)
    }
    if (method.isStatic) {
      if (CHANGES_FIRST_ARGUMENT.test(name) && given.length > 0) write(run, this.places.contentsOf(given[0]), call)
      if (name === 'now') this.readTime(call, run)
      if (name === 'random') write(run, { kind: 'contents', name, type: { kind: 'class', name: 'java.util.Random', args: [] }, holder: null }, call)
    } else if (type && method.isAbstract && code.types.functionalSignature(type) && !isLibraryClass(type, /\.Comparable$/)) {
      this.visitFunction(receiver!, call, run)
    } else if (hasContents(type) && (isLibraryClass(type, /^java\./) || !/^java\.lang\.(?:Object|Enum|Record|Comparable)$/.test(method.declaringType))) {
      const place = receiver ? this.places.contentsOf(receiver) : { kind: 'anything' } as const
      if (isLibraryClass(type, /^java\.util\.(?:stream\.|(?:List)?Iterator$)/) && isJavaVariableName(withoutParentheses(receiver!))) read(run, { kind: 'anything' }, call)
      read(run, place, call)
      if (!READERS.test(name) || this.reordersOnRead(name)) write(run, place, call)
    }
    const compares = method.isStatic ? /^java\.util\./.test(method.declaringType) : hasContents(type) && !NEVER_COMPARES.test(name)
    if (compares && (COMPARES.test(name) || !isLibraryClass(type, /^java\.(?:lang\.|util\.(?:Array)?(?:List|Deque)$)/))) this.compare(call, run)
  }

  private visitOutsideCall(call: Node, given: Node[], owner: string | null, run: Run): void {
    const name = this.code.nameOf(call)
    if (owner === 'java.lang.System') {
      if (name === 'arraycopy') {
        this.readContents(given[0], call, run)
        return write(run, this.places.contentsOf(given[2]), call)
      }
      if (/^(?:nanoTime|currentTimeMillis)$/.test(name)) return this.readTime(call, run)
      if (/^(?:lineSeparator|identityHashCode|getenv|getProperty)$/.test(name)) return
    }
    write(run, { kind: 'anything' }, call)
  }

  private readTime(call: Node, run: Run): void {
    read(run, { kind: 'time' }, call)
    write(run, { kind: 'time' }, call)
  }

  /** A `LinkedHashMap` in access order moves the entries it is asked for. */
  private reordersOnRead(name: string): boolean {
    return /^get/.test(name) && /\bLinkedHashMap\b/.test(this.code.source) && /,\s*true\s*\)/.test(this.code.source)
  }

  /** Code that runs when a call invokes the function it was given. */
  private visitFunction(expression: Node, call: Node, run: Run): void {
    const { code } = this
    const value = withoutParentheses(expression)
    if (value.name === 'LambdaExpression') return this.visit(value.lastChild!, run)
    if (value.name === 'null') return
    if (value.name === 'MethodReference') {
      const method = code.types.methodOf(value)
      const declaration = method?.declaration && code.definitionAt(method.declaration.from)?.parent
      if (declaration) run.effects.calls.set(declaration, call)
      else if (!method || !CONTAINED.test(method.declaringType)) write(run, { kind: 'anything' }, call)
      return
    }
    if (value.name === 'ObjectCreationExpression' && value.getChild('ClassBody')) {
      for (const method of value.getChild('ClassBody')!.getChildren('MethodDeclaration')) run.effects.calls.set(method, call)
      return
    }
    // `Comparator.comparing(...).reversed()` runs the functions it was made from.
    if (value.name === 'MethodInvocation' && code.isLibraryCall(value) && isLibraryClass(code.types.typeOf(value), /^java\.util\.(?:Comparator$|function\.)/)) {
      const receiver = receiverOf(value)
      for (const part of [...receiver && !isTypeName(code, receiver) ? [receiver] : [], ...argumentsOf(value)]) {
        const type = code.types.typeOf(part)
        if (!type || code.types.functionalSignature(type)) this.visitFunction(part, call, run)
      }
      return
    }
    const name = accessedName(value)
    const variable = name && code.variable(name)
    const initializer = variable && !code.isWritten(variable) ? code.initializerOf(variable) : null
    if (initializer && !(initializer.from <= call.from && call.to <= initializer.to)) return this.visitFunction(initializer, call, run)
    write(run, { kind: 'anything' }, call)
  }

  /** The library compares or prints objects of this file, or uses a comparator that a collection was made with. */
  private compare(call: Node, run: Run): void {
    const { code } = this
    const isComparator = (node: Node): boolean => isLibraryClass(code.types.typeOf(node), /^java\.util\.Comparator$/)
    this.comparators ??= code.nodes.filter((node) => node.name === 'LambdaExpression' && (isComparator(node)
      || (node.parent?.name === 'ArgumentList' && isComparator(node.parent.parent!))))
    const receiver = call.name === 'MethodInvocation' ? receiverOf(call) : null
    const compared = [call, ...receiver && !isTypeName(code, receiver) ? [receiver] : [], ...argumentsOf(call)]
    const methods = compared.some((node) => mayHoldOwnObjects(code.types.typeOf(node))) ? code.comparisonMethods() : []
    for (const comparison of [...methods, ...this.comparators]) run.effects.calls.set(comparison, call)
  }

  /** A call that is given a list or an array can look at everything in it. */
  private readContents(expression: Node, reader: Node, run: Run): void {
    const readInner = (type: JavaType | null): void => {
      const parts = type?.kind === 'array' ? [type.element] : type?.kind === 'class' ? type.args : []
      for (const part of parts) {
        if (part.kind !== 'array' && !isLibraryClass(part, /^java\.util\./)) continue
        if (hasContents(part)) read(run, { kind: 'contents', name: this.code.text(expression), type: part, holder: null }, reader)
        readInner(part)
      }
    }
    const type = this.code.types.typeOf(expression)
    if (type?.kind === 'class' && !isLibraryClass(type, /^java\./)) return
    if (hasContents(type)) read(run, this.places.contentsOf(expression), reader)
    readInner(type)
  }
}

/** Whether objects of a class of this file can be of a type or in a collection of it. */
function mayHoldOwnObjects(type: JavaType | null): boolean {
  if (type?.kind === 'array') return mayHoldOwnObjects(type.element)
  if (type?.kind === 'class' && type.args.length > 0) return type.args.some(mayHoldOwnObjects)
  return !type || (hasContents(type) && !isLibraryClass(type, /^java\.(?:io\.|lang\.String|util\.(?:BitSet|Random|Scanner|String\w+)$)/))
}

interface Run { root: Node; effects: OwnEffects }

function read({ effects }: Run, place: Place, node: Node): void {
  const key = keyOf(place)
  if (!effects.reads.has(key)) effects.reads.set(key, { place, node })
}

function write({ effects }: Run, place: Place, node: Node): void {
  const key = keyOf(place)
  if (!effects.writes.has(key)) effects.writes.set(key, { place, node })
}

/** For a class body, what creating an object runs; for a method, its body. */
function partsThatRun(root: Node): Node[] {
  switch (root.name) {
    case 'LambdaExpression': return [root.lastChild!]
    case 'MethodDeclaration':
    case 'ConstructorDeclaration': return children(root).filter((child) => ['Block', 'ConstructorBody'].includes(child.name))
    case 'ClassBody':
    case 'EnumBody':
    case 'RecordBody': return children(root).filter((child) => child.name === 'Block'
      || (child.name === 'FieldDeclaration' && !child.getChild('Modifiers')?.getChild('static')))
    default: return [root]
  }
}
