import type { Completion } from '@codemirror/autocomplete'

import { sameType, unboxed, type JavaMethod, type JavaReceiver, type JavaType, type JavaTypeModel, type JavaVariable } from '../java-types'
import { applyJavaCall } from './accept'
import { collectorBoost } from './collectors'
import { javaPlaceAt } from './position'
import { USUALLY_WITH_ARGUMENTS, type MemberWeight } from './ranking'

/** More rows than this of one method would push the other methods out of sight; parameter info lists every overload. */
const MAX_ROWS_PER_METHOD = 4
/** Overloads with as many parameters that differ in more than the types, as `append(char c)` and `append(int i)` do. */
const MAX_ROWS_PER_ARITY = 3
const MAX_RETURN_TYPES = 4

/** Behind the colon of `for (int value : `. */
const LOOP_SOURCE = /\bfor\s*\([^;:(){}]*:[^;:{}]*$/

/** Rates a value by its type, and by whether its name asks a question, from what the code around the position asks for. */
export function expectedTypeBoost(model: JavaTypeModel, position: number): (type: JavaType | null, name?: string) => number {
  const expected = model.expectedTypeAt(position)
  const isLoopSource = expected ? expected.kind === 'class' && expected.name === 'java.lang.Iterable'
    : LOOP_SOURCE.test(model.source.slice(0, position))
  if (isLoopSource) {
    const [wanted] = expected?.kind === 'class' ? expected.args : []
    return (type) => {
      const element = type && model.iterableElement(type)
      return element && (!wanted || model.isAssignable(element, wanted.kind === 'wildcard' && wanted.bound ? wanted.bound : wanted) !== false) ? 25 : 0
    }
  }
  if (!expected || expected.kind === 'typeVariable' || (expected.kind === 'class' && expected.name === 'java.lang.Object')) return () => 0
  const wanted = unboxed(expected) ?? expected
  // `add` answers a boolean too, but a condition rather asks `isEmpty` or `contains`.
  const isQuestion = (name: string): boolean => (
    wanted.kind === 'primitive' && wanted.name === 'boolean' && /^(?:is|has|contains)(?![a-z])/.test(name)
  )
  return (type, name = '') => {
    if (!type) return 0
    if (type.kind === 'void') return -20
    if (sameType(unboxed(type) ?? type, wanted)) return isQuestion(name) ? 40 : 25
    return model.isAssignable(type, expected) ? 18 : 0
  }
}

/** Methods that change nothing, which a statement calls only to go on with the answer. */
const ANSWERS = /^(?:is|has|contains|equals|compare|size|length|indexOf|lastIndexOf|charAt|startsWith|endsWith)(?![a-z])/

/** Tells the members whose value has no use at the position. A type that is not known may have one. */
function uselessAt(
  model: JavaTypeModel, receiver: JavaReceiver, position: number,
): (type: JavaType | null, methodName?: string) => boolean {
  const expected = model.expectedTypeAt(position)
  if (!expected) {
    const isStatement = javaPlaceAt(model.source, receiver.range.from)?.kind === 'statement'
    return (type, methodName = '') => isStatement && type?.kind === 'primitive' && ANSWERS.test(methodName)
  }
  const wanted = unboxed(expected) ?? expected
  // Any value can begin a comparison, which is what a condition asks for more often than for a boolean.
  if (expected.kind === 'typeVariable' || (wanted.kind === 'primitive' && wanted.name === 'boolean')) return () => false
  return (type) => type !== null && (type.kind === 'void' || (model.isAssignable(type, expected) === false
    // A stream always goes on to a value of another type.
    && !(type.kind === 'class' && type.name.startsWith('java.util.stream.'))))
}

/** Type text as a row shows it, without the wildcards that matter only to the compiler. */
export function rowTypeText(model: JavaTypeModel, type: JavaType, position: number): string {
  return model.format(type, position).replace(/\? (?:extends|super) /g, '')
}

/** The overloads of one method, those that a single row stands for in one list. */
function overloadRows(overloads: readonly JavaMethod[], typeText: (type: JavaType) => string): JavaMethod[][] {
  const repeated = new Set(overloads.filter((method) => method.isVarargs && method.parameters.length === 1)
    .map((method) => typeText(method.parameters[0].type)))
  // `of(E... elements)` says all that `of(E e1, E e2, E e3)` does.
  const distinct = overloads.filter(({ parameters, isVarargs }) => isVarargs || parameters.length < 2
    || !parameters.every(({ type }) => repeated.has(`${typeText(type)}[]`)))
  const rows = new Map<string, JavaMethod[]>()
  for (const method of distinct) {
    const key = method.parameters.map(({ name, type }) => name ?? typeText(type)).join()
    rows.set(key, [...rows.get(key) ?? [], method])
  }
  const byArity = new Map<number, JavaMethod[][]>()
  for (const row of rows.values()) {
    const arity = row[0].parameters.length
    byArity.set(arity, [...byArity.get(arity) ?? [], row])
  }
  return [...byArity].sort(([left], [right]) => left - right)
    .flatMap(([, group]) => group.length > MAX_ROWS_PER_ARITY ? [group.flat()] : group)
    .slice(0, MAX_ROWS_PER_METHOD)
}

function parameterText(row: readonly JavaMethod[], index: number, typeText: (type: JavaType) => string): string {
  const types = new Set(row.map(({ parameters, isVarargs }) => {
    const text = typeText(parameters[index].type)
    return isVarargs && index === parameters.length - 1 ? text.replace(/\[\]$/, '...') : text
  }))
  const { name } = row[0].parameters[index]
  const [type] = types
  if (!name) return type
  return types.size === 1 ? `${type} ${name}` : name
}

/** Options for calls: a row shows the overloads that differ only in types as one, usually the shortest first. */
export function methodCompletions(
  model: JavaTypeModel, methods: readonly JavaMethod[], position: number,
  rate: (method: JavaMethod) => number, type: Completion['type'] = 'method',
): Completion[] {
  const texts = new Map<JavaType, string>()
  const typeText = (javaType: JavaType): string => {
    const text = texts.get(javaType) ?? rowTypeText(model, javaType, position)
    texts.set(javaType, text)
    return text
  }
  const byName = new Map<string, JavaMethod[]>()
  for (const method of methods) {
    if (method.accessible && !method.isConstructor) byName.set(method.name, [...byName.get(method.name) ?? [], method])
  }
  return [...byName].flatMap(([name, overloads]) => {
    const rows = overloadRows(overloads, typeText)
    if (rows[0][0].parameters.length === 0 && USUALLY_WITH_ARGUMENTS.has(name)) rows.push(rows.shift()!)
    return rows.map((row): Completion => {
      const parameters = row[0].parameters.map((_, index) => parameterText(row, index, typeText))
      const returnTypes = [...new Set(row.map(({ returnType }) => typeText(returnType)))]
      return {
        label: name,
        displayLabel: `${name}(${parameters.join(', ')})`,
        type,
        detail: returnTypes.slice(0, MAX_RETURN_TYPES).join(', ') + (returnTypes.length > MAX_RETURN_TYPES ? ', …' : ''),
        boost: Math.max(...row.map(rate)),
        apply: applyJavaCall(name, (rows.length > 1 ? row : overloads).some((method) => method.parameters.length > 0)),
      }
    })
  })
}

/** Options for the names of methods, as after `::`. */
export function methodNameCompletions(
  model: JavaTypeModel, methods: readonly JavaMethod[], position: number, rate: (method: JavaMethod) => number,
): Completion[] {
  const names = new Map<string, Completion>()
  for (const method of methods) {
    const boost = rate(method)
    if (method.accessible && boost > (names.get(method.name)?.boost ?? -Infinity)) {
      names.set(method.name, { label: method.name, type: 'method', detail: rowTypeText(model, method.returnType, position), boost })
    }
  }
  return [...names.values()]
}

export function variableCompletions(
  model: JavaTypeModel, variables: readonly JavaVariable[], position: number,
  rate: (variable: JavaVariable, index: number) => number, type: Completion['type'] = 'variable',
): Completion[] {
  return variables.filter((variable) => variable.accessible).map((variable, index) => ({
    label: variable.name,
    type,
    detail: variable.type ? rowTypeText(model, variable.type, position) : undefined,
    boost: rate(variable, index),
  }))
}

/** Methods of `Object`, and the like on every assertion, that hardly any call site wants on another type. */
function isInheritedByAll({ name, declaringType }: JavaMethod): boolean {
  return declaringType === 'java.lang.Object'
    || (declaringType.startsWith('org.assertj.') && /^(?:equals|hashCode|toString|is|has)$/.test(name))
}

/** Options after a dot. */
export function memberCompletions(
  model: JavaTypeModel, receiver: JavaReceiver, position: number, weight: MemberWeight,
): Completion[] {
  const { type, isStatic } = receiver
  const members = model.membersOf(type, { static: isStatic, position })
  const fit = expectedTypeBoost(model, position)
  const isUseless = uselessAt(model, receiver, position)
  const fitCollector = collectorBoost(model, receiver)
  const rateField = (field: JavaVariable, index: number): number => weight(field.name, false, isUseless(field.type)) + fit(field.type)
    // Constants of an enum, which stay in the order they are declared in.
    + (isStatic && field.type && sameType(field.type, type) ? 30 : 0) + (field.declaration ? 30 : 0) - index / 100
  // An array may be copied from outside, and into an array of its own type.
  const isCopy = (method: JavaMethod): boolean => type.kind === 'array' && method.name === 'clone'
  const rateMethod = (method: JavaMethod): number => (
    weight(method.name, isInheritedByAll(method) && !isCopy(method), isUseless(method.returnType, method.name))
      + fit(method.returnType, method.name) + fitCollector(method.returnType) + (method.declaration ? 30 : 0)
  )
  return [
    ...variableCompletions(model, members.fields, position, rateField, 'field'),
    ...methodCompletions(model, members.methods.map((method) => (
      isCopy(method) ? { ...method, accessible: true, returnType: type } : method
    )), position, rateMethod),
    ...members.types.map((qualifiedName) => {
      const name = qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
      return { label: name, type: 'type', boost: weight(name) }
    }),
    ...(isStatic ? [{ label: 'class', type: 'keyword', boost: -20 }] : []),
  ]
}

/** Options after `::`, those that can stand for the function that is asked for first. */
export function referenceCompletions(
  model: JavaTypeModel, receiver: JavaReceiver, position: number, weight: MemberWeight,
): Completion[] {
  const { type, isStatic } = receiver
  const expected = model.expectedTypeAt(position)
  const wanted = expected && model.functionalSignature(expected)
  const { methods } = model.membersOf(type, { position, ...(isStatic ? {} : { static: false }) })
  const fits = (method: JavaMethod): boolean => {
    if (!wanted) return false
    const declared = method.parameters.map((parameter) => parameter.type)
    // `String::length` takes the string itself as the first argument.
    const parameters = isStatic && !method.isStatic ? [type, ...declared] : declared
    return parameters.length === wanted.parameters.length
      && parameters.every((parameter, index) => model.isAssignable(wanted.parameters[index], parameter) !== false)
      && (wanted.returnType.kind === 'void' || (method.returnType.kind !== 'void'
        && model.isAssignable(method.returnType, wanted.returnType) !== false))
  }
  // The numbers that `compare` answers have a use only where an order is asked for.
  const isOrder = expected?.kind === 'class' && expected.name === 'java.util.Comparator'
  return methodNameCompletions(model, methods, position, (method) => (
    weight(method.name, isInheritedByAll(method)) + (fits(method) && (isOrder || method.name !== 'compare') ? 45 : 0)
      + (method.declaration ? 30 : 0)
  ))
}
