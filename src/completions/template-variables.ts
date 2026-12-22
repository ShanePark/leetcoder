import type { JavaType, JavaTypeModel, JavaVariable } from '../java-types'
import { JAVA_TYPE_IMPORTS, type JavaIterableCandidate } from './model'
import { loopVariableName } from './loop-names'

/** Variables that code at a position can name, nearest declaration first and fields last. */
export function nearestVariables(model: JavaTypeModel, position: number): JavaVariable[] {
  return model.visibleVariables(position)
    .filter(({ accessible, kind }) => accessible && kind !== 'enumConstant')
    .sort((left, right) => Number(left.kind === 'field') - Number(right.kind === 'field')
      || (right.declaration?.from ?? -1) - (left.declaration?.from ?? -1))
}

/** The same variables in the order a method is usually written about: its locals, then its parameters, then fields. */
export function variablesByUse(model: JavaTypeModel, position: number): JavaVariable[] {
  const variables = nearestVariables(model, position)
  return [
    ...variables.filter(({ kind }) => kind !== 'parameter' && kind !== 'field'),
    ...variables.filter(({ kind }) => kind === 'parameter').reverse(),
    ...variables.filter(({ kind }) => kind === 'field'),
  ]
}

/** What is written instead of a short name that is taken. */
const OTHER_NAMES: Readonly<Record<string, string[]>> = { i: [...'jklmnopqrstuvwxyz'], s: ['str'] }

/**
 * `name`, or the usual name instead of it, or `name2`, `name3`, … when code at the position already uses it.
 * `reserved` is a name that the inserted code itself declares.
 */
export function freeVariableName(name: string, model: JavaTypeModel, position: number, reserved?: string): string {
  const used = new Set([reserved, ...model.visibleVariables(position).map((variable) => variable.name)])
  const free = [name, ...OTHER_NAMES[name] ?? []].find((candidate) => !used.has(candidate))
  if (free) return free
  let suffix = 2
  while (used.has(`${name}${suffix}`)) suffix += 1
  return `${name}${suffix}`
}

/** How a type is written in a declaration at a position, or null when nothing would import it there. */
export function declaredTypeText(model: JavaTypeModel, type: JavaType, position: number): string | null {
  // Inserted code gets the imports of known types like typed code does.
  const isImported = (name: string): boolean => JAVA_TYPE_IMPORTS[name.slice(name.lastIndexOf('.') + 1)] === name
  return model.importsFor(type, position).every(isImported) ? model.format(type, position) : null
}

/**
 * Declaration of the elements of an iterated expression. An expression that is
 * not understood gets `var`, which compiles for every iterable. `index` is the
 * variable that the same loop counts with.
 */
export function loopElement(
  model: JavaTypeModel,
  expression: string,
  position: number,
  index?: string,
): { type: string, variable: string } {
  const iterated = model.typeOfExpression(expression, position)
  const element = iterated && model.iterableElement(iterated)
  const type = (element && declaredTypeText(model, element, position)) ?? 'var'
  return { type, variable: freeVariableName(loopVariableName(expression, type), model, position, index) }
}

export function isJavaArray({ type }: JavaVariable): boolean {
  return type?.kind === 'array'
}

/** Whether a variable is of a library class or interface, given by its qualified name, or of a subtype. */
export function isJavaSubtype(model: JavaTypeModel, { type }: JavaVariable, qualifiedName: string): boolean {
  return type !== null && model.asSuper(type, qualifiedName) !== null
}

/** Variables an enhanced `for` can loop over at a position, the most likely one first. */
export function iterableCandidates(
  model: JavaTypeModel,
  position: number,
  fits: (variable: JavaVariable) => boolean = () => true,
  index?: string,
): JavaIterableCandidate[] {
  return nearestVariables(model, position)
    .filter((variable) => variable.type && model.iterableElement(variable.type) && fits(variable))
    .map(({ name }) => {
      const { type, variable } = loopElement(model, name, position, index)
      return { name, elementType: type, variableName: variable }
    })
}

/** The expression for the number of elements in a value, or null when it has none. */
export function elementCount(model: JavaTypeModel, expression: string, type: JavaType | null): string | null {
  if (!type) return null
  if (type.kind === 'array') return `${expression}.length`
  if (model.asSuper(type, 'java.util.Collection')) return `${expression}.size()`
  return model.asSuper(type, 'java.lang.CharSequence') ? `${expression}.length()` : null
}
