import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete'
import type { Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { applyWithSemicolon, insideWord } from './completions/accept'
import { ASSERT_THAT, ASSERTION_SNIPPETS, VALUE_SNIPPETS } from './completions/catalog'
import { asksForCollector, javaCollectorCompletions } from './completions/collectors'
import { javaConstructorCompletions } from './completions/constructors'
import { applyWithSpace, keywordCompletions } from './completions/keywords'
import { psLibraryAvailable } from './completions/library'
import {
  expectedTypeBoost, memberCompletions, methodCompletions, referenceCompletions, variableCompletions,
} from './completions/members'
import { javaVariableNames } from './completions/names'
import { overrideCompletions } from './completions/overrides'
import { javaPlaceAt, type JavaPlace } from './completions/position'
import { memberBoosts, type MemberWeight } from './completions/ranking'
import { maskJavaCommentsAndLiterals } from './completions/source'
import {
  isJavaIterVariableNameField,
  isJavaTestNameField,
  javaPostfixCompletions,
  javaTemplateCompletions,
} from './completions/templates'
import { addsOnlyImport, javaAnnotationCompletions, javaImportCompletions, javaTypeCompletions } from './completions/type-options'
import { typeUseBoost } from './completions/type-use'
import { javaTypeModel, lookUpJavaTypes } from './editor/type-model'
import { simpleTypeName, unboxed, type JavaMethod, type JavaReceiver, type JavaType, type JavaTypeModel } from './java-types'

export type {
  JavaIdentifier,
  ImportLine,
  JavaPrintTemplateKind,
} from './completions/model'
export type { PsLibraryMetadata, PsMethod, PsMethodParameter } from './completions/library'
export {
  psLibraryAvailable,
  psLibraryExtension,
  readPsLibraryMetadata,
  setPsLibraryMetadata,
} from './completions/library'
export {
  addJavaTypeImports,
  JAVA_TYPE_IMPORTS,
  importLines,
} from './completions/imports'
export {
  javaIdentifierAt,
  maskJavaCommentsAndLiterals,
} from './completions/source'
export {
  finishJavaTemplate,
  finishJavaIterTemplate,
  javaIterTemplateExtension,
  isJavaIterVariableNameField,
} from './completions/templates'

function boosted(options: Completion[], boost: number): Completion[] {
  return options.map((option) => ({ ...option, boost: (option.boost ?? 0) + boost }))
}

function uniqueOptions(options: Completion[]): Completion[] {
  const seen = new Set<string>()
  return options.filter((option) => {
    const shown = option.displayLabel ?? option.label
    return !seen.has(shown) && seen.add(shown)
  })
}

/** Accepting the option would add nothing to its label when that is typed, or only a space or an import. */
function addsNothing(option: Completion): boolean {
  return option.apply === undefined || option.apply === option.label || option.apply === applyWithSpace || addsOnlyImport(option)
}

/** The words after which the popup only stands in the way of Enter: they are complete and begin no longer option. */
function finishedWords(options: readonly Completion[]): Set<string> {
  const labels = options.map((option) => option.label.toLowerCase())
  return new Set(options.filter(addsNothing).map((option) => option.label).filter((word) => (
    labels.filter((label) => label.startsWith(word.toLowerCase())).length === 1
  )))
}

const MAX_BOOST = 99

/** A result that stays while more is typed, as long as the options are also `isCurrent` for it. */
function completionResult(
  context: CompletionContext, from: number, options: Completion[], isCurrent: (typed: string) => boolean = () => true,
): CompletionResult | null {
  const finished = context.explicit ? new Set<string>() : finishedWords(options)
  if (finished.has(context.state.sliceDoc(from, context.pos))) return null
  const inIdentifier = /[\w$]/.test(context.state.sliceDoc(context.pos, context.pos + 1))
  // A larger boost would outweigh how well an option matches what is typed.
  const scale = MAX_BOOST / Math.max(MAX_BOOST, ...options.map((option) => option.boost ?? 0))
  const rated = scale < 1 ? options.map((option) => ({ ...option, boost: (option.boost ?? 0) * scale })) : options
  return {
    from,
    options: inIdentifier ? rated.map(insideWord) : rated,
    // Rows show more than the name that is matched, which they start with.
    getMatch: (_option, matched) => matched ?? [],
    validFor: (text, _from, _to, state) => /^[\w$]*$/.test(text) && !finished.has(text) && isCurrent(text)
      && !isJavaIterVariableNameField(state) && !isJavaTestNameField(state),
  }
}

function nameCompletions(
  context: CompletionContext, place: Extract<JavaPlace, { kind: 'name' }>, model: JavaTypeModel,
): CompletionResult | null {
  const { source } = model
  const typed = source.slice(place.from, context.pos)
  const taken = new Set(model.visibleVariables(context.pos)
    .filter((variable) => variable.declaration?.from !== place.from).map((variable) => variable.name))
  // A name in front of `(` is a method's.
  const isMethod = /^[\w$]*\s*\(/.test(source.slice(context.pos))
  const names = place.type === null || isMethod ? [] : javaVariableNames(place.type, taken)
  const overrides = place.inType ? overrideCompletions(model, place.from, context.pos) : []
  if (names.includes(typed) && !overrides.some(({ label }) => label.startsWith(typed))) return null
  const options = [
    ...overrides, ...names.map((label, index) => ({ label, type: 'variable', boost: names.length - index })),
  ]
  return options.length > 0 ? completionResult(context, place.from, options) : null
}

/** The names listed in the `case` labels in front of a position in a switch. */
function listedCases(maskedSource: string, position: number): Set<string> {
  let own = ''
  let depth = 0
  for (let index = position - 1; index >= 0 && depth >= 0; index -= 1) {
    if (maskedSource[index] === '}') depth += 1
    else if (maskedSource[index] === '{') depth -= 1
    else if (depth === 0) own = maskedSource[index] + own
  }
  return new Set([...own.matchAll(/\bcase\s+([\w$\s,]+)/g)].flatMap(([, names]) => names.split(/[\s,]+/)))
}

/** The constants of the enum that `case` labels are compared with, except those that have a label already. */
function caseCompletions(model: JavaTypeModel, from: number, position: number): Completion[] {
  if (!/\bcase\s+(?:[\w$]+\s*,\s*)*$/.test(model.source.slice(0, from))) return []
  const type = model.expectedTypeAt(position)
  if (type?.kind !== 'class') return []
  const listed = listedCases(maskJavaCommentsAndLiterals(model.source), from)
  const constants = model.membersOf(type, { static: true, position }).fields
    .filter((field) => field.type?.kind === 'class' && field.type.name === type.name && !listed.has(field.name))
  return constants.map(({ name }, index) => ({
    label: name, type: 'constant', detail: simpleTypeName(type), boost: -Math.min(index, MAX_BOOST),
  }))
}

/** A condition is compared or combined with something else than `true`, and `if (true)` says nothing. */
const BEFORE_CONDITION = /(?:\bif\s*\(|[=!]=|&&|\|\||!)\s*$/

/** The operand of `==` or `!=` at the end of the text: names, calls, and indices joined by dots. */
const COMPARED = /((?:[\w$.]|\((?:[^()]|\([^()]*\))*\)|\[[^[\]]*\])+)\s*[=!]=\s*$/
/** A value begins here that is not part of a longer expression. */
const BEFORE_WHOLE_VALUE = /(?:[\w$\])>]\s*=|\breturn|\?)\s*$/

/**
 * Rates `null` and `new`: nothing is compared with a new object, solutions leave strings, boxes, and results that are
 * nodes empty, and create all others. Where a whole value is asked for, both are above variables of other types.
 */
function objectWordBoost(model: JavaTypeModel, from: number, position: number, word: 'null' | 'new'): number {
  const before = model.source.slice(Math.max(0, from - 200), from)
  if (/[=!]=\s*$/.test(before)) {
    if (word === 'new') return -60
    const operand = COMPARED.exec(before)
    return operand && model.typeOfExpression(operand[1], from)?.kind !== 'primitive' ? 85 : 0
  }
  const expected = model.expectedTypeAt(position)
  if (!expected || expected.kind === 'primitive') return 0
  const isLeftEmpty = unboxed(expected) !== null || (expected.kind === 'class' && (expected.name === 'java.lang.String'
    || (/(?:\breturn|\?)\s*$/.test(before) && !expected.name.startsWith('java.util.'))))
  const place = BEFORE_WHOLE_VALUE.test(before) ? 45 : 0
  return word === 'new' ? place : place + (isLeftEmpty ? 16 : place && 14)
}

/** Rates the literals and `this` by the type that is asked for, above the variables of other types. */
function valueWordBoost(
  model: JavaTypeModel, { kind, from }: JavaPlace, position: number, word: string, fit: (type: JavaType | null) => number,
): number {
  if (word === 'null' || word === 'new') return kind === 'expression' ? objectWordBoost(model, from, position, word) : 0
  // A statement begins with `this` for a field, but as a value `true` is more likely.
  if (word === 'this') return kind === 'statement' ? 1 : fit(model.typeOfExpression('this', from)) - 5
  if (word !== 'true' && word !== 'false') return 0
  return !BEFORE_CONDITION.test(model.source.slice(0, from)) && fit({ kind: 'primitive', name: 'boolean' }) > 0 ? 60 : 0
}

function wordCompletions(
  context: CompletionContext, place: Extract<JavaPlace, { topLevel?: unknown }>, model: JavaTypeModel,
): Completion[] {
  const position = context.pos
  const isValue = place.kind === 'statement' || place.kind === 'expression'
  const fit = isValue ? expectedTypeBoost(model, position) : () => 0
  const keywords = keywordCompletions(place, isValue ? (word) => valueWordBoost(model, place, position, word, fit) : undefined)
  if (place.kind === 'words' || (place.kind === 'member' && place.topLevel)) return keywords
  const types = javaTypeCompletions(
    model, maskJavaCommentsAndLiterals(model.source), position, psLibraryAvailable(context.state),
    place.role === 'thrown' || place.role === 'caught', typeUseBoost(model, place, position, fit))
  if (place.kind === 'type') return [...keywords, ...types]
  const constants = caseCompletions(model, place.from, position)
  if (constants.length > 0) return constants
  const templates = javaTemplateCompletions(context.state, position)
  if (place.kind === 'member') return [...keywords, ...overrideCompletions(model, place.from, position), ...types, ...templates]
  const nearness = (method: JavaMethod): number => (
    method.declaration ? 25 : method.declaringType === 'java.lang.Object' ? -99 : 20
  )
  return uniqueOptions([
    ...variableCompletions(model, model.visibleVariables(position), position,
      ({ declaringType, type }, index) => (declaringType === null ? 55 + Math.max(0, 15 - 3 * index) : 50) + fit(type)),
    ...methodCompletions(model, model.methodsVisibleAt(position).filter(({ name }) => name !== 'assertThat'), position,
      (method) => nearness(method) + fit(method.returnType, method.name), 'function'),
    { ...ASSERT_THAT, boost: 25 },
    ...keywords,
    ...types,
    ...VALUE_SNIPPETS,
    ...(place.kind === 'statement' ? boosted(ASSERTION_SNIPPETS, 10) : []),
    ...templates,
  ])
}

/** The class in front of the last dot of an import. */
function importedClass(path: string): JavaType | null {
  const name = path.slice(0, Math.max(0, path.lastIndexOf('.')))
  return /(?:^|\.)[A-Z][\w$]*$/.test(name) ? { kind: 'class', name, args: [] } : null
}

function importCompletions(
  context: CompletionContext, place: Extract<JavaPlace, { kind: 'import' }>, model: JavaTypeModel, type: JavaType | null,
): Completion[] {
  if (!type) return javaImportCompletions(place.path, place.static, psLibraryAvailable(context.state))
  const { fields, methods, types } = model.membersOf(type, { static: true })
  const names = new Map<string, Completion['type']>(types.map((name) => [name.slice(name.lastIndexOf('.') + 1), 'type']))
  if (place.static) {
    for (const { name, accessible } of fields) if (accessible) names.set(name, 'field')
    for (const { name, accessible } of methods) if (accessible) names.set(name, 'method')
  }
  const weight = memberBoosts('', 0, type.kind === 'class' ? simpleTypeName(type) : '')
  return [...names].map(([label, kind]) => ({ label, type: kind, boost: weight(label), apply: applyWithSemicolon(label) }))
}

/** The assertion in front of the dot when the asserted value has no type yet, as a call of a method still to be written. */
function assertionBefore(maskedSource: string, from: number): JavaReceiver | null {
  const before = maskedSource.slice(0, from).trimEnd().slice(0, -1).trimEnd()
  if (!before.endsWith(')')) return null
  let depth = 0
  let opening = before.length
  do {
    opening -= 1
    if (before[opening] === ')') depth += 1
    else if (before[opening] === '(') depth -= 1
  } while (depth > 0 && opening > 0)
  const start = /(?:\bAssertions\s*\.\s*)?\bassertThat\s*$/.exec(before.slice(0, opening))?.index
  return start === undefined ? null : {
    type: { kind: 'class', name: 'org.assertj.core.api.ObjectAssert', args: [] },
    isStatic: false, isSuper: false, range: { from: start, to: before.length }, nameFrom: from,
  }
}

/** What the chain in front has called already is not called again more often than anything else. */
function memberWeight(maskedSource: string, { type, range }: JavaReceiver): MemberWeight {
  return memberBoosts(maskedSource, range.from, type.kind === 'class' ? simpleTypeName(type) : '')
}

/**
 * Templates for the expression in front of the dot, below its members until the key is typed in full. Then the key
 * comes first, except where it begins a member that this file declares.
 */
function postfixCompletions(
  { state, pos }: CompletionContext, typed: string, members: readonly Completion[], model: JavaTypeModel, receiver: JavaReceiver | null,
): Completion[] {
  const lowest = Math.min(0, ...members.map(({ boost }) => boost ?? 0))
  const typedBoost = (): number => {
    if (members.some(({ label }) => label === typed)) return lowest - 1
    if (!receiver) return MAX_BOOST
    const { fields, methods } = model.membersOf(receiver.type, { static: receiver.isStatic, position: pos })
    const isDeclared = [...fields, ...methods].some(({ name, declaration }) => declaration && name.startsWith(typed))
    // The whole key matches better than the beginning of a name.
    return isDeclared ? -2 * MAX_BOOST : MAX_BOOST
  }
  return javaPostfixCompletions(state, pos).map((template, index) => ({
    ...template, boost: template.label === typed ? typedBoost() : lowest - 1 - index / 10,
  }))
}

/** Whether a supertype or a static import that is not known yet can declare a name that starts as it is typed. */
function mayBringMore(model: JavaTypeModel, position: number, typed: string): boolean {
  const imported = [...model.source.matchAll(/^[ \t]*import\s+static\s+[\w$.]+\.([\w$]+)\s*;/gm)].map(([, name]) => name)
  return [typed, ...imported.filter((name) => name.startsWith(typed))].some((name) => model.mayInheritUnknown(position, name))
}

interface Answer {
  result: CompletionResult | null
  /** Set when a class that is not known yet may add to the result. */
  incomplete?: boolean
}

function answer(context: CompletionContext): Answer {
  const { state, pos: position } = context
  if (isJavaIterVariableNameField(state, position) || isJavaTestNameField(state, position)) return { result: null }
  const source = state.doc.toString()
  const place = javaPlaceAt(source, position)
  if (!place) return { result: null }
  // The space after `new`, the `@`, and the dot of a package are requests of their own.
  if (place.from === position && !context.explicit
    && !['dot', 'constructor', 'annotation', 'reference'].includes(place.kind)
    && !(place.kind === 'import' && place.path)) return { result: null }
  const model = javaTypeModel(state)
  const isUnknown = (type: JavaType): boolean => type.kind === 'class' && model.missingTypes().includes(type.name)
  const complete = (options: Completion[], isCurrent?: (typed: string) => boolean): CompletionResult | null => (
    options.length > 0 ? completionResult(context, place.from, options, isCurrent) : null
  )
  switch (place.kind) {
    case 'reference': {
      const keywords = keywordCompletions(place)
      // An array type has nothing but its constructor to refer to.
      if (/\]\s*::\s*$/.test(source.slice(0, place.from))) return { result: complete(keywords) }
      const receiver = model.receiverBefore(position)
      if (!receiver || isUnknown(receiver.type)) return { result: complete(keywords), incomplete: true }
      const weight = memberWeight(maskJavaCommentsAndLiterals(source), receiver)
      return { result: complete([...keywords, ...referenceCompletions(model, receiver, position, weight)]) }
    }
    case 'dot': {
      const maskedSource = maskJavaCommentsAndLiterals(source)
      const receiver = model.receiverBefore(position) ?? assertionBefore(maskedSource, place.from)
      // Of a class that is not known only the methods that every class has could be offered.
      const known = receiver && !isUnknown(receiver.type) ? receiver : null
      const typed = source.slice(place.from, position)
      const members = known ? [
        // A recipe brings its own argument.
        ...(asksForCollector(known, typed) && !/^[\w$]*[ \t]*\(/.test(source.slice(position)) ? javaCollectorCompletions(model, position) : []),
        ...memberCompletions(model, known, position, memberWeight(maskedSource, known)),
      ] : []
      const templates = /^[\w$]/.test(source.slice(position)) ? [] : postfixCompletions(context, typed, members, model, known)
      // The recipes come and go with the letters of `collect`, and a template key counts once it is typed in full.
      const phase = (text: string): string => [
        known !== null && asksForCollector(known, text), templates.some(({ label }) => label === text) && text,
      ].join()
      return { result: complete([...members, ...templates], (text) => phase(text) === phase(typed)), incomplete: !known }
    }
    case 'import': {
      const type = importedClass(place.path)
      const options = importCompletions(context, place, model, type)
      return { result: complete(options), incomplete: type !== null && isUnknown(type) }
    }
    case 'annotation':
      return { result: complete(javaAnnotationCompletions(maskJavaCommentsAndLiterals(source))) }
    case 'constructor':
      return { result: complete(javaConstructorCompletions(model, position)) }
    case 'name':
      return { result: nameCompletions(context, place, model) }
    default:
      return {
        result: complete(wordCompletions(context, place, model)),
        incomplete: (place.kind === 'statement' || place.kind === 'expression')
          && mayBringMore(model, position, source.slice(place.from, position)),
      }
  }
}

/** Suggestions from what is known at the moment. */
export function javaCompletions(context: CompletionContext): CompletionResult | null {
  return answer(context).result
}

/** Suggestions in an editor, which wait for a class of the project that they depend on. */
export function javaCompletionSource(context: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> {
  const first = answer(context)
  const { view, state } = context
  return first.incomplete && view ? completed(context, view, state.doc, first) : first.result
}

async function completed(context: CompletionContext, view: EditorView, document: Text, first: Answer): Promise<CompletionResult | null> {
  let { result, incomplete } = first
  // A class that is found may lead to the next one, as in `node.data.size`.
  while (incomplete && await lookUpJavaTypes(view) && !context.aborted && view.state.doc === document) {
    ({ result, incomplete } = answer(new CompletionContext(view.state, context.pos, context.explicit, view)))
  }
  return result
}
