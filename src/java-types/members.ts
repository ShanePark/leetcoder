import type { JavaFieldInfo, JavaMethodInfo } from './class-info'
import { classSubstitution, type Relations } from './relations'
import {
  INT,
  OBJECT,
  classType,
  erasure,
  sameType,
  substitute,
  type JavaClassType,
  type JavaSubstitution,
  type JavaType,
  type JavaTypeVariable,
} from './types'

/** A method as it can be called on one receiver: class type parameters are replaced, its own remain. */
export interface Callable {
  readonly method: JavaMethodInfo
  readonly typeParameters: readonly JavaTypeVariable[]
  readonly parameters: readonly JavaType[]
  readonly returnType: JavaType
  /** What the class type parameters were replaced by, for the bounds of `typeParameters`. */
  readonly substitution: JavaSubstitution
}

const NO_SUBSTITUTION: JavaSubstitution = new Map()

export interface FieldMatch {
  readonly field: JavaFieldInfo
  readonly type: JavaType | null
}

const ARRAY_LENGTH: JavaFieldInfo = {
  name: 'length', owner: '', type: INT, isStatic: false, isFinal: true, access: 'public', node: null,
}

/** Fields and methods of a type, inherited ones included. */
export class Members {
  private readonly named = new Map<string, JavaMethodInfo[]>()

  constructor(private readonly relations: Relations) {}

  /** The classes that members of a type come from, nearest first. */
  private classesOf(type: JavaType, depth = 0): JavaClassType[] {
    if (type.kind === 'class') return [type]
    if (type.kind === 'typeVariable' && type.bounds.length > 0 && depth < 8) return type.bounds.flatMap((bound) => this.classesOf(bound, depth + 1))
    return type.kind === 'array' || type.kind === 'typeVariable' ? [OBJECT] : []
  }

  // --- fields ----------------------------------------------------------------

  field(type: JavaType, name: string): FieldMatch | null {
    if (type.kind === 'array' && name === 'length') return { field: ARRAY_LENGTH, type: INT }
    for (const receiver of this.classesOf(type)) {
      const field = this.findField(receiver.name, name, new Set())
      if (field) return { field, type: this.fieldType(field, receiver) }
    }
    return null
  }

  private findField(className: string, name: string, visited: Set<string>): JavaFieldInfo | null {
    if (visited.has(className)) return null
    visited.add(className)
    const info = this.relations.classes.info(className)
    if (!info) return null
    const own = info.fields.find((field) => field.name === name)
    if (own) return own
    for (const supertype of info.supertypes) {
      const inherited = this.findField(supertype.name, name, visited)
      if (inherited) return inherited
    }
    return null
  }

  private fieldType(field: JavaFieldInfo, receiver: JavaClassType): JavaType | null {
    if (!field.type || field.isStatic) return field.type
    const substitution = this.receiverSubstitution(field.owner, receiver)
    return substitution ? substitute(field.type, substitution) : erasure(field.type)
  }

  fields(type: JavaType): FieldMatch[] {
    if (type.kind === 'array') return [{ field: ARRAY_LENGTH, type: INT }]
    const result = new Map<string, FieldMatch>()
    const visited = new Set<string>()
    const visit = (className: string, receiver: JavaClassType): void => {
      if (visited.has(className)) return
      visited.add(className)
      const info = this.relations.classes.info(className)
      for (const field of info?.fields ?? []) {
        if (!result.has(field.name) && (field.access !== 'private' || className === receiver.name || field.node)) {
          result.set(field.name, { field, type: this.fieldType(field, receiver) })
        }
      }
      for (const supertype of info?.supertypes ?? []) visit(supertype.name, receiver)
    }
    for (const receiver of this.classesOf(type)) visit(receiver.name, receiver)
    return [...result.values()]
  }

  /** Arguments for the type parameters of `owner` when its member is used on `receiver`; null for a raw receiver. */
  private receiverSubstitution(owner: string, receiver: JavaClassType): JavaSubstitution | null {
    const parameters = this.relations.classes.info(owner)?.typeParameters ?? []
    if (parameters.length === 0) return NO_SUBSTITUTION
    const view = this.relations.asSuper(receiver, owner)
    return view && classSubstitution(parameters, view)
  }

  // --- methods ---------------------------------------------------------------

  /** Methods of a class by name, without those that another one in the list overrides. */
  private methodsNamed(className: string, name: string | null): JavaMethodInfo[] {
    const key = name === null ? className : `${className} ${name}`
    const known = this.named.get(key)
    if (known) return known
    const result: JavaMethodInfo[] = []
    const signatures = new Map<string, JavaType[][]>()
    const own = this.relations.classes.ownType(className)
    const visited = new Set<string>()
    const visit = (current: string): void => {
      if (visited.has(current)) return
      visited.add(current)
      const info = this.relations.classes.info(current)
      if (!info) return
      for (const method of info.methods) {
        if (name !== null && method.name !== name) continue
        if (current !== className && (method.access === 'private' || (method.isStatic && info.form === 'interface'))) continue
        const signature = this.erasedParameters(method, own)
        const others = signatures.get(method.name) ?? []
        if (others.some((other) => other.length === signature.length && other.every((type, index) => sameType(type, signature[index])))) continue
        signatures.set(method.name, [...others, signature])
        result.push(method)
      }
      for (const supertype of info.supertypes) visit(supertype.name)
    }
    visit(className)
    visit(OBJECT.name)
    this.named.set(key, result)
    return result
  }

  private erasedParameters(method: JavaMethodInfo, receiver: JavaClassType): JavaType[] {
    if (method.parameters.length === 0) return []
    const substitution = method.owner === receiver.name ? null : this.receiverSubstitution(method.owner, receiver)
    return method.parameters.map((parameter) => erasure(substitution ? substitute(parameter.type, substitution) : parameter.type))
  }

  /** Methods of supertypes that a method overrides or implements, those of nearer classes first. */
  overridden(method: JavaMethodInfo): JavaMethodInfo[] {
    if (method.isStatic || method.access === 'private') return []
    const own = this.relations.classes.ownType(method.owner)
    const signature = this.erasedParameters(method, own)
    const result: JavaMethodInfo[] = []
    const visited = new Set([method.owner])
    const visit = (className: string): void => {
      if (visited.has(className)) return
      visited.add(className)
      const info = this.relations.classes.info(className)
      for (const other of info?.methods ?? []) {
        if (other.name !== method.name || other.isStatic || other.access === 'private') continue
        const parameters = this.erasedParameters(other, own)
        if (parameters.length === signature.length && parameters.every((type, index) => sameType(type, signature[index]))) result.push(other)
      }
      for (const supertype of info?.supertypes ?? []) visit(supertype.name)
    }
    for (const supertype of this.relations.classes.info(method.owner)?.supertypes ?? []) visit(supertype.name)
    visit(OBJECT.name)
    return result
  }

  /** Methods that can be called on a receiver, by name or, with null, all of them. */
  methods(type: JavaType, name: string | null): Callable[] {
    const result: Callable[] = []
    for (const receiver of this.classesOf(type)) {
      const captured = this.relations.capture(receiver) as JavaClassType
      for (const method of this.methodsNamed(receiver.name, name)) {
        if (result.some((other) => other.method === method)) continue
        result.push(this.bind(method, captured, type))
      }
    }
    return result
  }

  private bind(method: JavaMethodInfo, receiver: JavaClassType, type: JavaType): Callable {
    if (method.owner === OBJECT.name) {
      if (method.name === 'getClass') {
        const returnType = classType('java.lang.Class', [{ kind: 'wildcard', variance: 'extends', bound: erasure(type) }])
        return { method, typeParameters: [], parameters: [], returnType, substitution: NO_SUBSTITUTION }
      }
      if (method.name === 'clone' && type.kind === 'array') {
        return { method, typeParameters: [], parameters: [], returnType: type, substitution: NO_SUBSTITUTION }
      }
    }
    const substitution = method.isStatic ? NO_SUBSTITUTION : this.receiverSubstitution(method.owner, receiver)
    if (!substitution) {
      return {
        method, typeParameters: [], parameters: method.parameters.map((parameter) => erasure(parameter.type)), returnType: erasure(method.returnType),
        substitution: NO_SUBSTITUTION,
      }
    }
    return {
      method,
      typeParameters: method.typeParameters,
      parameters: method.parameters.map((parameter) => substitute(parameter.type, substitution)),
      returnType: substitute(method.returnType, substitution),
      substitution,
    }
  }

  /** Constructors for `new type(...)`. With `isDiamond` the class's type parameters are left to inference. */
  constructors(type: JavaClassType, isDiamond: boolean): Callable[] | null {
    const info = this.relations.classes.info(type.name)
    if (!info?.constructors) return null
    const substitution = isDiamond ? NO_SUBSTITUTION : classSubstitution(info.typeParameters, type)
    const returnType = isDiamond ? this.relations.classes.ownType(type.name) : type
    return info.constructors.map((method) => ({
      method,
      typeParameters: isDiamond ? [...info.typeParameters, ...method.typeParameters] : method.typeParameters,
      parameters: method.parameters.map((parameter) => substitution ? substitute(parameter.type, substitution) : erasure(parameter.type)),
      returnType,
      substitution: substitution ?? NO_SUBSTITUTION,
    }))
  }
}
