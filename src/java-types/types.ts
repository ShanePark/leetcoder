/** Structured Java types. Class identity is the qualified name, so types can move between models of one file. */

export type JavaPrimitiveName = 'boolean' | 'byte' | 'short' | 'char' | 'int' | 'long' | 'float' | 'double'

export interface JavaPrimitiveType { readonly kind: 'primitive'; readonly name: JavaPrimitiveName }
export interface JavaVoidType { readonly kind: 'void' }
/** The type of the `null` literal. */
export interface JavaNullType { readonly kind: 'null' }
export interface JavaClassType {
  readonly kind: 'class'
  /** Qualified with dots only: `java.util.Map.Entry`. */
  readonly name: string
  /** Empty for a class without type parameters and for a raw type. */
  readonly args: readonly JavaType[]
}
export interface JavaArrayType { readonly kind: 'array'; readonly element: JavaType }
export interface JavaTypeVariable {
  readonly kind: 'typeVariable'
  readonly name: string
  /** The declaring class or method; two variables are the same when owner and name are. */
  readonly owner: string
  /** Empty when only `Object` bounds the variable. */
  readonly bounds: readonly JavaType[]
}
/** Only appears among type arguments. */
export interface JavaWildcardType {
  readonly kind: 'wildcard'
  readonly variance: 'any' | 'extends' | 'super'
  readonly bound: JavaType | null
}
/** A type argument that could not be determined. */
export interface JavaUnknownType { readonly kind: 'unknown' }

export type JavaType = JavaPrimitiveType | JavaVoidType | JavaNullType | JavaClassType | JavaArrayType | JavaTypeVariable
  | JavaWildcardType | JavaUnknownType

export const VOID: JavaVoidType = { kind: 'void' }
export const NULL: JavaNullType = { kind: 'null' }
export const UNKNOWN: JavaUnknownType = { kind: 'unknown' }
export const ANY_WILDCARD: JavaWildcardType = { kind: 'wildcard', variance: 'any', bound: null }

const PRIMITIVE_TYPES = Object.fromEntries((
  ['boolean', 'byte', 'short', 'char', 'int', 'long', 'float', 'double'] as const
).map((name) => [name, { kind: 'primitive', name }])) as unknown as Record<JavaPrimitiveName, JavaPrimitiveType>

export const BOOLEAN = PRIMITIVE_TYPES.boolean
export const CHAR = PRIMITIVE_TYPES.char
export const INT = PRIMITIVE_TYPES.int
export const LONG = PRIMITIVE_TYPES.long
export const DOUBLE = PRIMITIVE_TYPES.double

export function primitiveType(name: string): JavaPrimitiveType | null {
  return Object.hasOwn(PRIMITIVE_TYPES, name) ? PRIMITIVE_TYPES[name as JavaPrimitiveName] : null
}

export function classType(name: string, args: readonly JavaType[] = []): JavaClassType {
  return { kind: 'class', name, args }
}

export function arrayType(element: JavaType, dimensions = 1): JavaType {
  let result = element
  for (let index = 0; index < dimensions; index += 1) result = { kind: 'array', element: result }
  return result
}

export const OBJECT = classType('java.lang.Object')
export const STRING = classType('java.lang.String')

export function isClass(type: JavaType | null, name: string): boolean {
  return type?.kind === 'class' && type.name === name
}

const BOXES: Record<JavaPrimitiveName, JavaClassType> = {
  boolean: classType('java.lang.Boolean'),
  byte: classType('java.lang.Byte'),
  short: classType('java.lang.Short'),
  char: classType('java.lang.Character'),
  int: classType('java.lang.Integer'),
  long: classType('java.lang.Long'),
  float: classType('java.lang.Float'),
  double: classType('java.lang.Double'),
}
const UNBOXES = new Map(Object.entries(BOXES).map(([name, box]) => [box.name, PRIMITIVE_TYPES[name as JavaPrimitiveName]]))

/** `int` → `Integer`; every other type is returned as it is. */
export function boxed(type: JavaType): JavaType {
  return type.kind === 'primitive' ? BOXES[type.name] : type
}

/** `Integer` → `int`; a primitive type returns itself, and any other type null. */
export function unboxed(type: JavaType): JavaPrimitiveType | null {
  if (type.kind === 'primitive') return type
  if (type.kind === 'class') return UNBOXES.get(type.name) ?? null
  // `T extends Integer` and captures of `? extends Integer` unbox through their bound.
  return type.kind === 'typeVariable' && type.bounds.length > 0 ? unboxed(type.bounds[0]) : null
}

const NUMERIC_RANK: Partial<Record<JavaPrimitiveName, number>> = { byte: 1, short: 2, char: 2, int: 3, long: 4, float: 5, double: 6 }

export function isPrimitive(type: JavaType | null, ...names: JavaPrimitiveName[]): type is JavaPrimitiveType {
  return type?.kind === 'primitive' && (names.length === 0 || names.includes(type.name))
}

/** Whether a type is a primitive number; `char` counts, as it does in arithmetic. */
export function isNumeric(type: JavaType | null): type is JavaPrimitiveType {
  return type?.kind === 'primitive' && type.name !== 'boolean'
}

/** Whether a primitive value converts to another primitive type without a cast. */
export function widensTo(from: JavaPrimitiveType, to: JavaPrimitiveType): boolean {
  if (from.name === to.name) return true
  const source = NUMERIC_RANK[from.name]
  const target = NUMERIC_RANK[to.name]
  return source !== undefined && target !== undefined && source < target && to.name !== 'char'
}

/** The type of arithmetic on two operands after unboxing, or null when one is not a number. */
export function binaryPromotion(left: JavaType | null, right: JavaType | null): JavaPrimitiveType | null {
  const first = left && unboxed(left)
  const second = right && unboxed(right)
  if (!isNumeric(first) || !isNumeric(second)) return null
  for (const name of ['double', 'float', 'long'] as const) {
    if (first.name === name || second.name === name) return PRIMITIVE_TYPES[name]
  }
  return INT
}

export function unaryPromotion(type: JavaType | null): JavaPrimitiveType | null {
  return binaryPromotion(type, INT)
}

export function sameType(left: JavaType, right: JavaType): boolean {
  if (left === right) return true
  if (left.kind !== right.kind) return false
  switch (left.kind) {
    case 'primitive': return left.name === (right as JavaPrimitiveType).name
    case 'class': {
      const other = right as JavaClassType
      return left.name === other.name && left.args.length === other.args.length
        && left.args.every((arg, index) => sameType(arg, other.args[index]))
    }
    case 'array': return sameType(left.element, (right as JavaArrayType).element)
    case 'typeVariable': {
      const other = right as JavaTypeVariable
      return left.name === other.name && left.owner === other.owner
    }
    case 'wildcard': {
      const other = right as JavaWildcardType
      return left.variance === other.variance && (left.bound && other.bound ? sameType(left.bound, other.bound) : left.bound === other.bound)
    }
    default: return true
  }
}

/** Rebuild a type from its parts, keeping the same object when nothing changed. */
export function mapType(type: JavaType, map: (part: JavaType) => JavaType): JavaType {
  switch (type.kind) {
    case 'class': {
      let changed = false
      const args = type.args.map((arg) => {
        const mapped = map(arg)
        if (mapped !== arg) changed = true
        return mapped
      })
      return changed ? classType(type.name, args) : type
    }
    case 'array': {
      const element = map(type.element)
      return element === type.element ? type : { kind: 'array', element }
    }
    case 'wildcard': {
      if (!type.bound) return type
      const bound = map(type.bound)
      return bound === type.bound ? type : { ...type, bound }
    }
    default: return type
  }
}

export function someType(type: JavaType, test: (part: JavaType) => boolean): boolean {
  if (test(type)) return true
  switch (type.kind) {
    case 'class': return type.args.some((arg) => someType(arg, test))
    case 'array': return someType(type.element, test)
    case 'wildcard': return type.bound !== null && someType(type.bound, test)
    default: return false
  }
}

export function isComplete(type: JavaType): boolean {
  return !someType(type, (part) => part.kind === 'unknown')
}

export type JavaSubstitution = ReadonlyMap<string, JavaType>

export function variableKey(variable: JavaTypeVariable): string {
  return `${variable.owner}#${variable.name}`
}

export function substitute(type: JavaType, substitution: JavaSubstitution): JavaType {
  if (substitution.size === 0) return type
  if (type.kind === 'typeVariable') return substitution.get(variableKey(type)) ?? type
  const result = mapType(type, (part) => substitute(part, substitution))
  // `? extends E` with a wildcard for `E` keeps the inner wildcard's bound.
  if (result.kind === 'wildcard' && result.bound?.kind === 'wildcard') {
    return result.variance === result.bound.variance ? result.bound : ANY_WILDCARD
  }
  // An array of a wildcard can only be read through its bound.
  if (result.kind === 'array' && result.element.kind === 'wildcard') {
    return { kind: 'array', element: result.element.variance === 'extends' ? result.element.bound! : OBJECT }
  }
  return result
}

/** The type without type arguments; a type variable erases to its first bound. */
export function erasure(type: JavaType): JavaType {
  switch (type.kind) {
    case 'class': return type.args.length > 0 ? classType(type.name) : type
    case 'array': return { kind: 'array', element: erasure(type.element) }
    case 'typeVariable': return type.bounds.length > 0 ? erasure(type.bounds[0]) : OBJECT
    case 'wildcard': return type.variance === 'extends' && type.bound ? erasure(type.bound) : OBJECT
    default: return type
  }
}

/** The last name of a type without arguments: `Entry`, `int`, `int[]`. */
export function simpleTypeName(type: JavaType): string {
  switch (type.kind) {
    case 'class': return type.name.slice(type.name.lastIndexOf('.') + 1)
    case 'array': return `${simpleTypeName(type.element)}[]`
    case 'primitive':
    case 'typeVariable': return type.name
    case 'wildcard': return type.bound && type.variance === 'extends' ? simpleTypeName(type.bound) : 'Object'
    default: return type.kind
  }
}

let nextCapture = 1

/** The unnamed type standing for one wildcard while a member of `List<? extends T>` is used. */
export class CapturedVariable implements JavaTypeVariable {
  readonly kind = 'typeVariable'
  readonly name: string
  readonly owner = '<capture>'
  bounds: readonly JavaType[] = []

  constructor(readonly wildcard: JavaWildcardType) {
    this.name = `capture#${nextCapture}`
    nextCapture += 1
  }

  /** The type every value of the captured type can hold, known only for `? super T`. */
  get lower(): JavaType | null {
    return this.wildcard.variance === 'super' ? this.wildcard.bound : null
  }
}

/** Replace captures by types that can be written: their bound, or the wildcard itself among type arguments. */
export function withoutCaptures(type: JavaType, depth = 0): JavaType {
  if (type instanceof CapturedVariable) return type.bounds.length > 0 && depth < 8 ? withoutCaptures(type.bounds[0], depth + 1) : OBJECT
  if (type.kind === 'class') {
    return mapType(type, (arg) => {
      if (!(arg instanceof CapturedVariable)) return withoutCaptures(arg, depth + 1)
      if (arg.lower) return { kind: 'wildcard', variance: 'super', bound: withoutCaptures(arg.lower, depth + 1) }
      const { bound } = arg.wildcard
      return bound ? { kind: 'wildcard', variance: 'extends', bound: withoutCaptures(bound, depth + 1) } : ANY_WILDCARD
    })
  }
  if (type.kind === 'wildcard' && type.bound instanceof CapturedVariable) {
    // `? super (capture of ? extends T)` accepts nothing that can be named.
    if (type.variance === 'super') {
      return type.bound.lower ? { kind: 'wildcard', variance: 'super', bound: withoutCaptures(type.bound.lower, depth + 1) } : ANY_WILDCARD
    }
    const bound = withoutCaptures(type.bound, depth + 1)
    return isClass(bound, OBJECT.name) ? ANY_WILDCARD : { kind: 'wildcard', variance: 'extends', bound }
  }
  return mapType(type, (part) => withoutCaptures(part, depth + 1))
}
