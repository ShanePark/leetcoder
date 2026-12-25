import { erasure, isPrimitive, type JavaTypeModel, type JavaVariable } from '../java-types'
import { LOOP_FIELD } from './loop-template'
import type { JavaIterableCandidate } from './model'
import {
  declaredTypeText,
  elementCount,
  freeVariableName,
  isJavaArray,
  isJavaSubtype,
  nearestVariables,
  variablesByUse,
} from './template-variables'

/** The code that declares a variable, from its name on. */
function declarationText({ source }: JavaTypeModel, { declaration }: JavaVariable): string {
  return declaration ? source.slice(declaration.from) : ''
}

/** A number that a loop runs up to: named like a size, or initialized from one. */
function isElementCount(model: JavaTypeModel, variable: JavaVariable): boolean {
  if (!isPrimitive(variable.type, 'int')) return false
  const text = declarationText(model, variable)
  // A variable that starts at a number is there to be changed.
  if (!variable.isFinal && /^[\w$]+\s*=\s*-?\d\w*\s*[;,]/.test(text)) return false
  return /^(?:n|m|len|size|length|count|cnt|rows?|cols?|width|height)$/i.test(variable.name)
    || /^[\w$]+\s*=\s*[^;,]*\.(?:length|size\(\)|length\(\))\s*[;,]/.test(text)
}

/** Local sizes, those of the innermost block first and in a block in the order they are declared. */
function localCounts(model: JavaTypeModel, variables: readonly JavaVariable[]): JavaVariable[] {
  return variables
    .filter((variable) => variable.kind === 'local' && isElementCount(model, variable))
    .sort((left, right) => left.scope!.to - right.scope!.to || left.scope!.from - right.scope!.from)
}

/** Index variables of the loops around a position, by what the loop runs up to. */
function enclosingIndexLoops(model: JavaTypeModel, variables: readonly JavaVariable[]): Map<string, string> {
  const loops = new Map<string, string>()
  for (const variable of variables) {
    const header = variable.kind === 'for'
      && /^[\w$]+\s*=[^;]*;\s*[\w$]+\s*<\s*([^;&|]+);/.exec(declarationText(model, variable))
    if (header && !loops.has(header[1].trim())) loops.set(header[1].trim(), variable.name)
  }
  return loops
}

/** What an index loop most likely runs up to, skipping what a loop around it already does. */
function loopLimit(model: JavaTypeModel, position: number): string {
  const variables = variablesByUse(model, position)
  const loops = enclosingIndexLoops(model, variables)
  const parameters = variables.filter(({ kind }) => kind === 'parameter')
  for (const variable of [...localCounts(model, variables), ...parameters, ...variables]) {
    const { name, type } = variable
    const limit = isElementCount(model, variable) ? name : elementCount(model, name, type)
    if (!limit) continue
    const index = loops.get(limit)
    if (index === undefined) return limit
    if (type?.kind === 'array' && type.element.kind === 'array') return `${name}[${index}].length`
  }
  return ''
}

/** The first of `i`, `j`, `k`, … that is not taken. */
export function indexName(model: JavaTypeModel, position: number): string {
  return freeVariableName('i', model, position)
}

/** `for (int i = 0; i < LIMIT; i++) {…}`; the limit is field 2, after the index. */
export function indexLoopTemplate(model: JavaTypeModel, position: number): string {
  const index = `\${1:${indexName(model, position)}}`
  return `for (int ${index} = 0; ${index} < \${2:${loopLimit(model, position)}}; ${index}++) {\n\t\${0}\n}`
}

/** An index loop that also declares the element, over an array or a list. */
export function elementLoopTemplate(
  candidate: JavaIterableCandidate,
  index: string,
  kind: 'array' | 'list',
  backwards = false,
): string {
  const target = `\${${LOOP_FIELD.target}:${candidate.name}}`
  const size = kind === 'array' ? `${target}.length` : `${target}.size()`
  const element = kind === 'array' ? `${target}[${index}]` : `${target}.get(${index})`
  const type = `\${${LOOP_FIELD.type}:${candidate.elementType ?? 'var'}}`
  const variable = `\${${LOOP_FIELD.variable}:${candidate.variableName}}`
  const header = backwards
    ? `int ${index} = ${size} - 1; ${index} >= 0; ${index}--`
    : `int ${index} = 0; ${index} < ${size}; ${index}++`
  return `for (${header}) {\n\t${type} ${variable} = ${element};\n\t\${0}\n}`
}

const EXTREME_NAMES = {
  max: /^(?:max|longest|largest|best|ans|answer|res|result)/i,
  min: /^(?:min|shortest|smallest|best|ans|answer|res|result)/i,
}

/** The variable that most likely collects a maximum or minimum. */
export function extremeVariable(model: JavaTypeModel, position: number, method: 'max' | 'min'): JavaVariable | undefined {
  const numbers = nearestVariables(model, position).filter(({ kind, type, isFinal }) => (
    (kind === 'local' || kind === 'field') && !isFinal && isPrimitive(type, 'int', 'long', 'double')
  ))
  return numbers.find(({ name }) => EXTREME_NAMES[method].test(name)) ?? numbers[0]
}

/** The variable that a null check is most likely about. */
export function nullableVariable(model: JavaTypeModel, position: number): JavaVariable | undefined {
  return variablesByUse(model, position).find(({ type }) => type && type.kind !== 'primitive')
}

/** `list.toArray(new T[0])` for the nearest collection. */
export function toArrayTemplate(model: JavaTypeModel, position: number, collection: JavaVariable | undefined): string {
  const element = collection?.type && model.iterableElement(collection.type)
  // A generic array cannot be created, so the element type goes without its arguments.
  const type = (element && declaredTypeText(model, erasure(element), position)) ?? 'Object'
  const [, base, dimensions] = /^(.*?)((?:\[\])*)$/.exec(type)!
  return `\${1:${collection?.name ?? 'collection'}}.toArray(new \${2:${base}}[0]${dimensions})\${0}`
}

export function nearestArray(model: JavaTypeModel, position: number): JavaVariable | undefined {
  return nearestVariables(model, position).find(isJavaArray)
}

export function nearestCollection(model: JavaTypeModel, position: number): JavaVariable | undefined {
  return nearestVariables(model, position).find((variable) => isJavaSubtype(model, variable, 'java.util.Collection'))
}
