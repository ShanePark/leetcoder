import type { Completion } from '@codemirror/autocomplete'

import type { JavaTypeModel } from '../java-types'
import { applyWithSemicolon } from './accept'
import { applyJavaType, applyJavaTypeText, importLines } from './imports'
import {
  JAVA_ANNOTATIONS, JAVA_HELPER_NODE_TYPES, JAVA_LANG_TYPES, JAVA_TYPE_IMPORTS,
} from './model'
import { typeBoost } from './ranking'

/** Library types inside another one that solutions use, written with the outer type, which is imported. */
const NESTED_TYPES = ['java.util.Map.Entry']

const THROWABLE = /(?:Exception|Error|Throwable|ThreadDeath)$/

function packageOf(fullyQualifiedName: string): string {
  return fullyQualifiedName.slice(0, fullyQualifiedName.lastIndexOf('.'))
}

/** Whether every value of a class is also one of `ancestor`. */
export function isSubclass(model: JavaTypeModel, name: string, ancestor: string): boolean {
  return model.asSuper({ kind: 'class', name, args: [] }, ancestor) !== null
}

const importing = new WeakSet<object>()

/** Inserts the name and its import, which the editor adds to a typed name as well. */
function applyWithImport(fullyQualifiedName: string): Completion['apply'] {
  const apply = applyJavaType(fullyQualifiedName)
  importing.add(apply as object)
  return apply
}

/** Whether accepting the option adds no more than an import to its label when that is typed. */
export function addsOnlyImport({ apply }: Completion): boolean {
  return typeof apply === 'function' && importing.has(apply)
}

function helperLibraryType(name: string): boolean {
  return name === 'Ps' || JAVA_HELPER_NODE_TYPES.has(name)
}

/**
 * Options for the types a file can name: its own, the imported ones, and the catalog's, which bring their import.
 * `rate` adds to how often a type is used how well it fits the place.
 */
export function javaTypeCompletions(
  model: JavaTypeModel, maskedSource: string, position: number, hasPsLibrary: boolean, throwable: boolean,
  rate: (qualifiedName: string) => number,
): Completion[] {
  const options = new Map<string, Completion>()
  const add = (qualifiedName: string, packageName: string | undefined, apply: Completion['apply'], boost: number): void => {
    const name = qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
    if (!options.has(name)) options.set(name, { label: name, type: 'type', detail: packageName, apply, boost: boost + rate(qualifiedName) })
  }
  for (const { name, qualifiedName } of model.visibleTypes(position)) {
    if (!throwable || isSubclass(model, qualifiedName, 'java.lang.Throwable')) add(qualifiedName, undefined, name, 22)
  }
  const wildcards = new Set<string>()
  for (const line of importLines(maskedSource)) {
    if (line.static) continue
    const packageName = packageOf(line.name)
    const name = line.name.slice(packageName.length + 1)
    if (name === '*') wildcards.add(packageName)
    else if (!throwable || THROWABLE.test(name)) add(line.name, packageName, name, Math.max(typeBoost(name), 0) + 2)
  }
  for (const name of JAVA_LANG_TYPES) {
    if (!throwable || THROWABLE.test(name)) add(`java.lang.${name}`, 'java.lang', name, typeBoost(name))
  }
  for (const [name, fullyQualifiedName] of Object.entries(JAVA_TYPE_IMPORTS)) {
    if ((helperLibraryType(name) && !hasPsLibrary) || (throwable && !THROWABLE.test(name))) continue
    const packageName = packageOf(fullyQualifiedName)
    add(fullyQualifiedName, packageName, wildcards.has(packageName) ? name : applyWithImport(fullyQualifiedName), typeBoost(name))
  }
  for (const nested of throwable ? [] : NESTED_TYPES) {
    const outer = packageOf(nested)
    add(nested, outer, applyJavaTypeText(outer, nested.slice(packageOf(outer).length + 1)), typeBoost(nested.slice(outer.length + 1)))
  }
  return [...options.values()]
}

/** Options after `@`. */
export function javaAnnotationCompletions(maskedSource: string): Completion[] {
  const imported = new Set(importLines(maskedSource).map((line) => line.name))
  return JAVA_ANNOTATIONS.map(([name, packageName], index) => ({
    label: name,
    type: 'type',
    detail: packageName || 'java.lang',
    boost: JAVA_ANNOTATIONS.length - index,
    apply: !packageName || imported.has(`${packageName}.${name}`) || imported.has(`${packageName}.*`)
      ? name
      : applyWithImport(`${packageName}.${name}`),
  }))
}

/**
 * Options in an import line whose text up to the word is `path`: the types and
 * packages below that path, or without a path every known type by simple name.
 */
export function javaImportCompletions(path: string, isStatic: boolean, hasPsLibrary: boolean): Completion[] {
  const names = Object.entries(JAVA_TYPE_IMPORTS)
    .filter(([name]) => hasPsLibrary || !helperLibraryType(name))
    .map(([, fullyQualifiedName]) => fullyQualifiedName)
  names.push(...JAVA_ANNOTATIONS.filter(([, packageName]) => packageName).map(([name, packageName]) => `${packageName}.${name}`))
  // Only the static members of `java.lang` types are ever worth an import.
  if (isStatic) names.push(...[...JAVA_LANG_TYPES].map((name) => `java.lang.${name}`))

  const parent = path.slice(0, path.lastIndexOf('.') + 1)
  const options = new Map<string, Completion>()
  for (const fullyQualifiedName of names) {
    if (!fullyQualifiedName.startsWith(parent)) continue
    const rest = fullyQualifiedName.slice(parent.length)
    const name = rest.slice(rest.lastIndexOf('.') + 1)
    if (name === rest || !parent) {
      options.set(fullyQualifiedName, {
        label: name, type: 'type', detail: packageOf(fullyQualifiedName), boost: typeBoost(name),
        apply: isStatic ? rest : applyWithSemicolon(rest),
      })
    }
    if (name !== rest) {
      const segment = rest.slice(0, rest.indexOf('.'))
      options.set(`${segment}.`, { label: segment, type: 'namespace', boost: 30 })
    }
  }
  return [...options.values()]
}
