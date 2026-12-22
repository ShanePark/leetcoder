import type { JavaMethodInfo } from './class-info'
import type { ClassTable } from './classes'
import { isLeftOut } from './library'
import {
  ANY_WILDCARD,
  CapturedVariable,
  NULL,
  OBJECT,
  UNKNOWN,
  binaryPromotion,
  boxed,
  classType,
  erasure,
  isClass,
  mapType,
  primitiveType,
  sameType,
  someType,
  substitute,
  unboxed,
  variableKey,
  widensTo,
  type JavaClassType,
  type JavaSubstitution,
  type JavaType,
  type JavaTypeVariable,
  type JavaWildcardType,
} from './types'

const MARKERS = new Set(['java.io.Serializable', 'java.lang.Cloneable', 'java.lang.constant.Constable', 'java.lang.constant.ConstantDesc'])

export type BoundKind = 'equal' | 'lower' | 'upper'

let nextInferenceVariable = 1

/** A type parameter of a call whose argument is being worked out from bounds. */
export class InferenceVariable implements JavaTypeVariable {
  readonly kind = 'typeVariable'
  readonly name: string
  readonly owner = '<inference>'
  readonly bounds: readonly JavaType[] = []
  equal: JavaType[] = []
  lower: JavaType[] = []
  upper: JavaType[] = []
  resolution: JavaType | null = null
  /** Set when something that constrains the variable has no known type. */
  isIncomplete = false
  /** Set when an argument that may constrain the variable has not been written yet. */
  isAwaited = false

  constructor(readonly declared: JavaTypeVariable) {
    this.name = `${declared.name}#${nextInferenceVariable}`
    nextInferenceVariable += 1
  }
}

export function isInference(type: JavaType): boolean {
  return type instanceof InferenceVariable && !type.resolution
}

/** Note that something without a known type takes part in deciding these variables. */
export function markIncomplete(type: JavaType): void {
  someType(type, (part) => {
    if (part instanceof InferenceVariable) part.isIncomplete = true
    return false
  })
}

/** A type that is not known may be related to any other one, but it cannot decide what the other one leaves open. */
function assumeRelated(left: JavaType, right: JavaType): true {
  markIncomplete(left)
  markIncomplete(right)
  return true
}

export function mentionsInference(type: JavaType): boolean {
  return someType(type, isInference)
}

/** Subtyping, conversions and supertypes, on types that may contain inference variables. */
export class Relations {
  /** Counts the answers that took an unknown class for a subtype because nothing speaks against it. */
  assumptions = 0
  private depth = 0
  private readonly templates = new Map<string, JavaClassType | null>()
  private readonly functionalMethods = new Map<string, JavaMethodInfo | null>()

  constructor(readonly classes: ClassTable) {}

  // --- supertypes ------------------------------------------------------------

  directSupertypes(type: JavaClassType): JavaClassType[] {
    const info = this.classes.info(type.name)
    if (!info) return []
    const substitution = classSubstitution(info.typeParameters, type)
    // The supertypes of a raw type are raw as well.
    if (!substitution) return info.supertypes.map((supertype) => classType(supertype.name))
    return info.supertypes.map((supertype) => substitute(supertype, substitution) as JavaClassType)
  }

  /** The supertype named `target` of a class, in terms of the class's own type variables. */
  private template(name: string, target: string): JavaClassType | null {
    const key = `${name}<:${target}`
    const known = this.templates.get(key)
    if (known !== undefined) return known
    this.templates.set(key, null)
    const own = this.classes.ownType(name)
    let result: JavaClassType | null = null
    for (const supertype of this.directSupertypes(own)) {
      result = this.asSuperClass(supertype, target)
      if (result) break
    }
    this.templates.set(key, result)
    return result
  }

  private asSuperClass(type: JavaClassType, target: string): JavaClassType | null {
    if (type.name === target) return type
    if (target === OBJECT.name) return OBJECT
    const template = this.template(type.name, target)
    if (!template || template.args.length === 0) return template
    const substitution = classSubstitution(this.classes.info(type.name)?.typeParameters ?? [], type)
    return substitution ? substitute(template, substitution) as JavaClassType : classType(target)
  }

  /** `ArrayList<Integer>` seen as `Collection` is `Collection<Integer>`; null when it is no such type. */
  asSuper(type: JavaType, target: string, depth = 0): JavaClassType | null {
    if (type instanceof InferenceVariable && type.resolution) return this.asSuper(type.resolution, target, depth)
    if (type.kind === 'class') return this.asSuperClass(type, target)
    if (type.kind === 'array') return isClass(OBJECT, target) || MARKERS.has(target) && !target.includes('constant') ? classType(target) : null
    if (type.kind === 'typeVariable' && depth < 8) {
      for (const bound of type.bounds) {
        const result = this.asSuper(bound, target, depth + 1)
        if (result) return result
      }
      return target === OBJECT.name ? OBJECT : null
    }
    return null
  }

  /** Replace wildcard arguments by fresh variables, so that members can be typed. */
  capture(type: JavaType): JavaType {
    if (type.kind !== 'class' || !type.args.some((arg) => arg.kind === 'wildcard')) return type
    const parameters = this.classes.info(type.name)?.typeParameters ?? []
    const args = type.args.map((arg) => arg.kind === 'wildcard' ? new CapturedVariable(arg) : arg)
    const substitution = new Map(parameters.map((parameter, index) => [variableKey(parameter), args[index] ?? UNKNOWN]))
    args.forEach((arg, index) => {
      if (!(arg instanceof CapturedVariable)) return
      const declared = (parameters[index]?.bounds ?? []).map((bound) => substitute(bound, substitution))
      const { wildcard } = arg
      const own = wildcard.variance === 'extends' && wildcard.bound ? [wildcard.bound] : []
      arg.bounds = [...own, ...declared.filter((bound) => !isClass(bound, OBJECT.name) && !own.some((other) => sameType(other, bound)))]
    })
    return classType(type.name, args)
  }

  // --- subtyping -------------------------------------------------------------

  /** Whether `from` is a subtype of `to`; bounds are added to inference variables on either side. */
  subtype(from: JavaType, to: JavaType): boolean {
    if (from === to) return true
    if (from.kind === 'unknown' || to.kind === 'unknown') return assumeRelated(from, to)
    if (from instanceof InferenceVariable && from.resolution) return this.subtype(from.resolution, to)
    if (to instanceof InferenceVariable && to.resolution) return this.subtype(from, to.resolution)
    if (to instanceof InferenceVariable) return this.addBound(to, 'lower', from)
    if (from instanceof InferenceVariable) return this.addBound(from, 'upper', to)
    if (from.kind === 'primitive' || to.kind === 'primitive') {
      return from.kind === 'primitive' && to.kind === 'primitive' && widensTo(from, to)
    }
    if (from.kind === 'void' || to.kind === 'void' || to.kind === 'null') return from.kind === to.kind
    if (from.kind === 'null' || isClass(to, OBJECT.name)) return true
    if (to instanceof CapturedVariable && to.lower && this.subtype(from, to.lower)) return true
    if (to.kind === 'typeVariable') {
      return sameType(from, to) || (from.kind === 'typeVariable' && this.guarded(() => from.bounds.some((bound) => this.subtype(bound, to))))
    }
    if (from.kind === 'typeVariable') return this.guarded(() => from.bounds.some((bound) => this.subtype(bound, to)))
    if (from.kind === 'wildcard' || to.kind === 'wildcard') return this.contains(to, from)
    if (from.kind === 'array') {
      if (to.kind !== 'array') return this.asSuper(from, to.name) !== null
      if (from.element.kind === 'primitive' || to.element.kind === 'primitive') {
        if (isInference(to.element) || isInference(from.element)) return false
        return sameType(from.element, to.element)
      }
      return this.subtype(from.element, to.element)
    }
    if (to.kind === 'array') return false
    const supertype = this.asSuperClass(from, to.name)
    if (!supertype) return this.mayExtend(from.name, to.name)
    if (to.args.length === 0 || supertype.args.length === 0) return true
    return this.guarded(() => to.args.every((arg, index) => this.contains(arg, supertype.args[index] ?? UNKNOWN)))
  }

  /**
   * Whether a class whose supertypes are not all known may turn out to be a subtype of `target`. Reflected members
   * include inherited ones, so a class without a method of `target` is no subtype of it.
   */
  mayExtend(name: string, target: string): boolean {
    if (this.classes.isKnown(name)) return false
    const info = this.classes.info(name)
    const isReflected = info !== null && !info.node && info.methods.length > 0
    // That a class of the project extends one the table leaves out is not worth a doubt.
    if ((isReflected && isLeftOut(target)) || !this.classes.isExtensible(target)) return false
    if (isReflected) {
      const names = new Set(info.methods.map((method) => method.name))
      const parent = this.classes.info(target)
      if (parent?.methods.some((method) => method.access === 'public' && !method.isStatic && !names.has(method.name))) return false
    }
    this.assumptions += 1
    return true
  }

  /** Recursive bounds such as `T extends Comparable<T>` may lead back to the same question; assume the best. */
  private guarded(test: () => boolean): boolean {
    if (this.depth > 24) return true
    this.depth += 1
    try {
      return test()
    } finally {
      this.depth -= 1
    }
  }

  /** Whether the type argument `argument` lies within the type argument `container`. */
  private contains(container: JavaType, argument: JavaType): boolean {
    if (container.kind !== 'wildcard') {
      if (argument.kind !== 'wildcard') return this.equate(container, argument)
      if (container instanceof InferenceVariable) return this.equate(container, this.captureArgument(argument))
      return container.kind === 'unknown'
    }
    if (container.variance === 'any' || !container.bound) return true
    if (container.variance === 'extends') {
      if (argument.kind !== 'wildcard') return this.subtype(argument, container.bound)
      return argument.variance === 'extends' && argument.bound ? this.subtype(argument.bound, container.bound)
        : isInference(container.bound) ? this.subtype(OBJECT, container.bound) : isClass(container.bound, OBJECT.name)
    }
    if (argument.kind !== 'wildcard') return this.subtype(container.bound, argument)
    return argument.variance === 'super' && argument.bound !== null && this.subtype(container.bound, argument.bound)
  }

  private captureArgument(argument: JavaWildcardType): JavaType {
    const captured = new CapturedVariable(argument)
    if (argument.variance === 'extends' && argument.bound) captured.bounds = [argument.bound]
    return captured
  }

  equate(left: JavaType, right: JavaType): boolean {
    if (left === right) return true
    if (left.kind === 'unknown' || right.kind === 'unknown') return assumeRelated(left, right)
    if (left instanceof InferenceVariable && left.resolution) return this.equate(left.resolution, right)
    if (right instanceof InferenceVariable && right.resolution) return this.equate(left, right.resolution)
    if (left instanceof InferenceVariable) return this.addBound(left, 'equal', right)
    if (right instanceof InferenceVariable) return this.addBound(right, 'equal', left)
    if (left.kind === 'class' && right.kind === 'class') {
      if (left.name !== right.name) return false
      if (left.args.length === 0 || right.args.length === 0) return true
      return this.guarded(() => left.args.every((arg, index) => this.equate(arg, right.args[index] ?? UNKNOWN)))
    }
    if (left.kind === 'array' && right.kind === 'array') return this.equate(left.element, right.element)
    if (left.kind === 'wildcard' && right.kind === 'wildcard') {
      return left.variance === right.variance && (!left.bound || !right.bound || this.equate(left.bound, right.bound))
    }
    return sameType(left, right)
  }

  /** Assignment and loose invocation: subtyping plus boxing, unboxing and unchecked conversion. */
  compatible(from: JavaType, to: JavaType): boolean {
    if (from.kind === 'unknown' || to.kind === 'unknown') return assumeRelated(from, to)
    if (from instanceof InferenceVariable && from.resolution) return this.compatible(from.resolution, to)
    if (to instanceof InferenceVariable && to.resolution) return this.compatible(from, to.resolution)
    if (from.kind === 'void' || to.kind === 'void') return from.kind === to.kind
    if (from.kind === 'primitive' && to.kind !== 'primitive') return this.subtype(boxed(from), to)
    if (to.kind === 'primitive' && from.kind !== 'primitive') {
      if (from instanceof InferenceVariable) {
        // `int x = max(list)`: the target says nothing once the arguments have constrained the variable.
        return from.equal.length > 0 || from.lower.length > 0 || this.addBound(from, 'equal', boxed(to))
      }
      const value = unboxed(from)
      return value !== null && widensTo(value, to)
    }
    return this.subtype(this.capture(from), to)
  }

  // --- inference bounds ------------------------------------------------------

  private addBound(variable: InferenceVariable, kind: BoundKind, bound: JavaType): boolean {
    const type = bound.kind === 'primitive' ? boxed(bound) : bound
    if (type === variable || type.kind === 'null') return true
    if (type.kind === 'void') return false
    const list = variable[kind]
    if (list.some((other) => sameType(other, type))) return true
    list.push(type)
    // A bound that mentions its own variable, as in `T extends Comparable<T>`, only constrains other bounds.
    return this.guarded(() => {
      let holds = true
      if (type instanceof InferenceVariable && !type.resolution) {
        const mirrored = kind === 'lower' ? 'upper' : kind === 'upper' ? 'lower' : 'equal'
        holds = this.addBound(type, mirrored, variable)
      }
      const check = (result: boolean): void => {
        if (!result) holds = false
      }
      if (kind === 'equal') {
        for (const other of [...variable.equal]) if (other !== type) check(this.equate(other, type))
        for (const lower of [...variable.lower]) check(this.subtype(lower, type))
        for (const upper of [...variable.upper]) check(this.subtype(type, upper))
      } else if (kind === 'lower') {
        for (const equal of [...variable.equal]) check(this.subtype(type, equal))
        for (const upper of [...variable.upper]) check(this.subtype(type, upper))
      } else {
        for (const equal of [...variable.equal]) check(this.subtype(equal, type))
        for (const lower of [...variable.lower]) check(this.subtype(lower, type))
      }
      return holds
    })
  }

  // --- least upper bound -----------------------------------------------------

  /** A type every given type converts to. An intersection is reduced to its most telling part. */
  lub(types: readonly JavaType[], depth = 0): JavaType {
    const distinct: JavaType[] = []
    for (const type of types) {
      if (type.kind === 'unknown') return UNKNOWN
      if (type.kind !== 'null' && !distinct.some((other) => sameType(other, type))) distinct.push(boxed(type))
    }
    if (distinct.length === 0) return types.length > 0 ? NULL : OBJECT
    if (distinct.length === 1) return distinct[0]
    const top = distinct.find((candidate) => distinct.every((type) => type === candidate || this.subtype(type, candidate)))
    if (top) return top
    if (distinct.every((type) => type.kind === 'array')) {
      const elements = distinct.map((type) => (type as { element: JavaType }).element)
      if (elements.some((element) => element.kind === 'primitive')) return OBJECT
      return { kind: 'array', element: this.lub(elements, depth) }
    }
    const shared = this.supertypeNames(distinct[0]).filter((name) => distinct.every((type) => this.asSuper(type, name)))
    const minimal = shared.filter((name) => !shared.some((other) => other !== name && this.template(other, name)))
    const isClassName = (name: string): boolean => this.classes.info(name)?.form !== 'interface'
    const best = minimal.find((name) => isClassName(name) && name !== OBJECT.name)
      ?? minimal.find((name) => !MARKERS.has(name) && name !== OBJECT.name)
      ?? minimal.find((name) => name !== OBJECT.name)
    if (!best) return OBJECT
    const views = distinct.map((type) => this.asSuper(type, best)!)
    if (views.some((view) => view.args.length === 0)) return classType(best)
    return classType(best, views[0].args.map((arg, index) => {
      const all = views.map((view) => view.args[index])
      if (all.every((other) => sameType(other, arg))) return arg
      const bounds = all.map((other) => other.kind === 'wildcard' ? (other.variance === 'extends' ? other.bound! : OBJECT) : other)
      const bound = depth < 2 ? this.lub(bounds, depth + 1) : OBJECT
      return isClass(bound, OBJECT.name) ? ANY_WILDCARD : { kind: 'wildcard', variance: 'extends', bound }
    }))
  }

  /** All supertypes of a type by name, classes before interfaces and nearer ones first. */
  private supertypeNames(type: JavaType): string[] {
    const names: string[] = []
    const visit = (name: string): void => {
      if (names.includes(name)) return
      names.push(name)
      for (const supertype of this.classes.info(name)?.supertypes ?? []) visit(supertype.name)
    }
    if (type.kind === 'class') visit(type.name)
    else if (type.kind === 'typeVariable') for (const bound of type.bounds) for (const name of this.supertypeNames(bound)) visit(name)
    else if (type.kind === 'array') names.push('java.lang.Cloneable', 'java.io.Serializable')
    return names
  }

  /** The most specific of several upper bounds. */
  glb(types: readonly JavaType[]): JavaType {
    return types.find((candidate) => types.every((type) => type === candidate || this.subtype(candidate, type)))
      ?? types.find((type) => type.kind !== 'class' || this.classes.info(type.name)?.form !== 'interface')
      ?? types[0]
  }

  /** The type of `condition ? left : right` for operands without a target. Null when it depends on an unknown part. */
  conditional(left: JavaType | null, right: JavaType | null, isSmallConstant: (index: 0 | 1, name: string) => boolean): JavaType | null {
    if (!left || !right || left.kind === 'void' || right.kind === 'void') return null
    if (sameType(left, right)) return left
    const first = unboxed(left)
    const second = unboxed(right)
    if (first && second) {
      if (first.name === second.name) return first
      if (first.name !== 'boolean' && second.name !== 'boolean') {
        const names = [first.name, second.name]
        if (names.includes('byte') && names.includes('short')) return primitiveType('short')
        if (left.kind === 'primitive' && first.name === 'int' && isSmallConstant(0, second.name)) return second
        if (right.kind === 'primitive' && second.name === 'int' && isSmallConstant(1, first.name)) return first
        return binaryPromotion(first, second)
      }
    }
    return this.lub([left, right])
  }

  // --- functional interfaces -------------------------------------------------

  /** The one abstract method of an interface, as it is declared. */
  functionalMethod(name: string): JavaMethodInfo | null {
    const known = this.functionalMethods.get(name)
    if (known !== undefined) return known
    let result: JavaMethodInfo | null = null
    let isFunctional = this.classes.info(name)?.form === 'interface'
    const visited = new Set<string>()
    const visit = (current: string): void => {
      if (visited.has(current)) return
      visited.add(current)
      const info = this.classes.info(current)
      if (!info) {
        isFunctional = false
        return
      }
      for (const method of info.methods) {
        if (!method.isAbstract || isObjectMethod(method)) continue
        if (!result) result = method
        else if (result.name !== method.name || result.parameters.length !== method.parameters.length) isFunctional = false
      }
      for (const supertype of info.supertypes) visit(supertype.name)
    }
    if (isFunctional) visit(name)
    if (!isFunctional) result = null
    this.functionalMethods.set(name, result)
    return result
  }

  /** Parameter and return types of a functional interface type; wildcards are replaced by their bounds. */
  functionType(type: JavaType): { parameters: JavaType[]; returnType: JavaType; method: JavaMethodInfo } | null {
    if (type instanceof InferenceVariable) return type.resolution ? this.functionType(type.resolution) : null
    if (type.kind !== 'class') return null
    const method = this.functionalMethod(type.name)
    if (!method) return null
    const parameters = this.classes.info(type.name)!.typeParameters
    const args = type.args.map((arg, index) => {
      if (arg.kind !== 'wildcard') return arg
      return arg.bound ?? parameters[index]?.bounds[0] ?? OBJECT
    })
    const owner = this.asSuper(classType(type.name, args), method.owner)
    const substitution = owner && classSubstitution(this.classes.info(method.owner)!.typeParameters, owner)
    const apply = (part: JavaType): JavaType => substitution ? substitute(part, substitution) : erasure(part)
    return { parameters: method.parameters.map((parameter) => apply(parameter.type)), returnType: apply(method.returnType), method }
  }
}

/** Maps a class's type parameters to the arguments of `type`; null for a raw use of a generic class. */
export function classSubstitution(parameters: readonly JavaTypeVariable[], type: JavaClassType): JavaSubstitution | null {
  if (parameters.length > 0 && type.args.length === 0) return null
  return new Map(parameters.map((parameter, index) => [variableKey(parameter), type.args[index] ?? UNKNOWN]))
}

function isObjectMethod(method: JavaMethodInfo): boolean {
  return (method.name === 'equals' && method.parameters.length === 1)
    || ((method.name === 'hashCode' || method.name === 'toString') && method.parameters.length === 0)
}

/** Replace solved inference variables; unsolved ones become unknown. */
export function solved(type: JavaType, depth = 0): JavaType {
  if (type instanceof InferenceVariable) return type.resolution && depth < 16 ? solved(type.resolution, depth + 1) : UNKNOWN
  if (type instanceof CapturedVariable) return type
  return mapType(type, (part) => solved(part, depth))
}
