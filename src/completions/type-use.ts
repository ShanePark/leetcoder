import { unboxed, type JavaType, type JavaTypeModel } from '../java-types'
import { isConcreteCatalogClass } from './constructors'
import type { JavaPlace } from './position'
import { isSubclass } from './type-options'

/** What the static members of a class are good for. */
interface StaticUse {
  /** The class has nothing but static methods, as `Math`. */
  isUtility: boolean
  hasMembers: boolean
  /** Whether a call of a static method can be a statement of its own. */
  hasAction: boolean
  /** The different types of its values. */
  values: JavaType[]
}

/** Reading the members takes a while, and those of a library class are the same in every file. */
const libraryUses = new Map<string, StaticUse>()

function staticUse(model: JavaTypeModel, name: string, position: number): StaticUse {
  const known = libraryUses.get(name)
  if (known) return known
  const type: JavaType = { kind: 'class', name, args: [] }
  const { fields, methods } = model.membersOf(type, { static: true, position })
  const instance = model.membersOf(type, { static: false, position })
  const accessible = methods.filter((method) => method.accessible)
  const values = new Map<string, JavaType>()
  for (const value of [...fields.filter((field) => field.accessible).map((field) => field.type), ...accessible.map(({ returnType }) => returnType)]) {
    if (value?.kind === 'class' || value?.kind === 'primitive' || value?.kind === 'array') values.set(model.format(value), value)
  }
  const use = {
    isUtility: accessible.length > 0
      && instance.methods.every((method) => method.isStatic || method.declaringType === 'java.lang.Object')
      && !instance.fields.some((field) => !field.isStatic),
    hasMembers: accessible.length > 0 || fields.some((field) => field.accessible),
    hasAction: accessible.some(({ returnType }) => returnType.kind === 'void'),
    values: [...values.values()],
  }
  if (/^(?:java|org\.assertj)\./.test(name) && instance.methods.length > 0) libraryUses.set(name, use)
  return use
}

/**
 * Rates a type by what can be done with it at a place. A value or a call that begins with a type name goes on with a
 * static member, `implements` takes interfaces, and `throws` is for exceptions that must be declared.
 */
export function typeUseBoost(
  model: JavaTypeModel, place: Extract<JavaPlace, { keywords: unknown }>, position: number, fit: (type: JavaType | null) => number,
): (qualifiedName: string) => number {
  const typed = model.source.slice(place.from, position)
  const declared = new Map(model.visibleTypes(position).map((type) => [type.qualifiedName, type]))
  const useOf = (name: string): StaticUse => staticUse(model, name, position)
  const abstractMethods = (name: string): number => (
    model.membersOf({ kind: 'class', name, args: [] }, { static: false, position }).methods.filter((method) => method.isAbstract).length
  )
  const isInterface = (name: string): boolean => {
    const type = declared.get(name)
    if (type) return type.kind === 'interface'
    return !isConcreteCatalogClass(simpleName(name)) && abstractMethods(name) > 0
  }
  // Where the overloads of a call disagree, a value may be for any of them.
  const call = place.kind === 'expression' && !model.expectedTypeAt(position) ? model.callAt(position) : null
  const wanted = call?.candidates.flatMap(({ parameters }) => parameters[call.argumentIndex]?.type ?? []) ?? []
  const isWanted = (type: JavaType): boolean => fit(type) > 0
    || wanted.some((other) => other.kind === 'class' && other.name !== 'java.lang.Object' && model.asSuper(type, other.name) !== null)
  const rateStatic = (name: string): number => {
    const { hasMembers, isUtility, values } = useOf(name)
    if (!hasMembers) return place.keywords.has('int') ? 0 : -10
    return (values.some(isWanted) ? 12 : isUtility ? 6 : 0) + (isWanted({ kind: 'class', name, args: [] }) ? 8 : 0)
  }
  return (qualifiedName) => {
    // Only a type that begins like the typed word can come first, and the members of all of them take a while to read.
    if (!typed || simpleName(qualifiedName)[0].toLowerCase() !== typed[0].toLowerCase()) return 0
    if (place.role === 'thrown') {
      return ['java.lang.RuntimeException', 'java.lang.Error'].some((unchecked) => isSubclass(model, qualifiedName, unchecked)) ? -15 : 0
    }
    if (place.role === 'interface') {
      if (!isInterface(qualifiedName)) return -25
      // Those of `java.lang` say what an object can do, most others are written as a lambda.
      const isLikely = declared.has(qualifiedName) || qualifiedName.startsWith('java.lang.')
      return (isLikely ? 10 : 0) - Math.min(20, abstractMethods(qualifiedName))
    }
    if (place.role === 'superclass') {
      const isValue = unboxed({ kind: 'class', name: qualifiedName, args: [] }) !== null || qualifiedName === 'java.lang.String'
      return isValue || isInterface(qualifiedName) || useOf(qualifiedName).isUtility ? -25 : 0
    }
    if (place.kind === 'expression') return rateStatic(qualifiedName)
    if (place.kind !== 'statement') return 0
    const { isUtility, hasAction } = useOf(qualifiedName)
    return isUtility && hasAction ? 3 : 0
  }
}

function simpleName(qualifiedName: string): string {
  return qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
}
