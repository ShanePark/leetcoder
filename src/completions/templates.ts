import {
  acceptCompletion,
  clearSnippet,
  closeCompletion,
  completionStatus,
  hasNextSnippetField,
  nextSnippetField,
  selectedCompletion,
  type Completion,
} from '@codemirror/autocomplete'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { javaTypeModel } from '../editor/type-model'
import type { JavaTypeModel } from '../java-types'
import { importLines } from './imports'
import {
  elementLoopTemplate,
  extremeVariable,
  indexLoopTemplate,
  nearestArray,
  nearestCollection,
  nullableVariable,
  toArrayTemplate,
} from './live-templates'
import {
  finishJavaLoop,
  insertJavaLoop,
  isJavaIterVariableNameField,
  mapTemplateRange,
} from './loop-template'
import type { JavaIterableCandidate, JavaPrintTemplateKind } from './model'
import { javaTemplatePlace, type JavaTemplatePlace } from './template-context'
import { insertJavaTemplate, type JavaTemplateApply } from './template-insertion'
import { isJavaArray, isJavaSubtype, iterableCandidates, nearestVariables } from './template-variables'

export type { JavaIterableCandidate, JavaPrintTemplateKind }
export { isJavaIterVariableNameField, javaIterTemplateExtension } from './loop-template'
export { expandJavaPostfixTemplate, introduceVariableForTemplate, javaPostfixCompletions } from './postfix-templates'
export { javaTemplateContext, type JavaTemplateContext } from './template-context'
export { linkedSnippet } from './template-insertion'

function javaPrintTemplateBody(kind: JavaPrintTemplateKind, variable: string): string {
  const stream = kind.startsWith('sout') ? 'out' : 'err'
  if (!kind.endsWith('v')) return `System.${stream}.println(\${})`

  // The two occurrences share snippet field 1. CodeMirror selects the first
  // field on activation, so the inferred variable can be replaced while the
  // string label and the expression stay in sync.
  const field = `\${1:${variable}}`
  return `System.${stream}.println("${field} = " + ${field})`
}

function javaIterTemplateBody(candidate: JavaIterableCandidate | null): string {
  const elementType = candidate?.elementType ?? 'var'
  const variableName = candidate?.variableName ?? 'item'
  const target = candidate?.name ?? 'items'
  // The expression being iterated is the first stop, matching the configured
  // live-template flow. The extension updates the default type and name
  // when the target resolves to a different iterable.
  return `for (\${2:${elementType}} \${3:${variableName}} : \${1:${target}}) {\n    \${0}\n}`
}

// The configured `test` template uses fully qualified names in its stored body,
// then shortens them and applies the configured static import. The generated
// problem files already carry those imports, so the editor inserts the same
// shortened form directly.
const JAVA_TEST_TEMPLATE_BODY = '@Test\npublic void \${1}() {\n\tassertThat(\${0})\n}'

const JAVA_TEST_IMPORT = 'org.junit.jupiter.api.Test'
const JAVA_ASSERT_IMPORT = 'org.assertj.core.api.Assertions.assertThat'

interface JavaTestImportChange {
  from: number
  insert: string
}

function hasJavaImport(
  imports: ReturnType<typeof importLines>,
  fullyQualifiedName: string,
  isStatic: boolean,
): boolean {
  const packageName = fullyQualifiedName.slice(0, fullyQualifiedName.lastIndexOf('.'))
  return imports.some((line) => line.static === isStatic
    && (line.name === fullyQualifiedName || line.name === `${packageName}.*`))
}

function javaTestImportChange(source: string): JavaTestImportChange | null {
  const imports = importLines(source)
  const addTest = !hasJavaImport(imports, JAVA_TEST_IMPORT, false)
  const addAssert = !hasJavaImport(imports, JAVA_ASSERT_IMPORT, true)
  if (!addTest && !addAssert) return null

  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const ordinary = imports.filter((line) => !line.static)
  const statics = imports.filter((line) => line.static)
  const ordinaryLines = addTest ? `import ${JAVA_TEST_IMPORT};${newline}` : ''
  const staticLines = addAssert ? `import static ${JAVA_ASSERT_IMPORT};${newline}` : ''

  if (addTest && ordinary.length > 0) {
    const from = statics[0]?.from ?? ordinary.at(-1)!.to
    if (statics.length > 0) {
      return {
        from,
        insert: `${ordinaryLines}${addAssert ? newline + staticLines : ''}`,
      }
    }
    return {
      from,
      insert: `${ordinaryLines}${addAssert ? newline + staticLines : ''}`,
    }
  }

  if (addTest && statics.length > 0) {
    return {
      from: statics[0].from,
      insert: `${ordinaryLines}${addAssert ? newline + staticLines : ''}`,
    }
  }

  if (addAssert && statics.length > 0) {
    return { from: statics.at(-1)!.to, insert: staticLines }
  }

  if (addAssert && ordinary.length > 0) {
    return { from: ordinary.at(-1)!.to, insert: `${newline}${staticLines}` }
  }

  const packageMatch = /^[\t ]*package[\t ]+[\w.]+[\t ]*;[^\S\r\n]*(?:\r?\n|$)/m.exec(source)
  if (packageMatch) {
    return {
      from: packageMatch.index + packageMatch[0].length,
      insert: `${ordinaryLines}${addAssert ? newline + staticLines : ''}`,
    }
  }
  return {
    from: 0,
    insert: `${ordinaryLines}${addAssert ? newline + staticLines : ''}${newline}`,
  }
}

function applyJavaTestTemplate(
  view: EditorView,
  completion: Completion | null,
  from: number,
  to: number,
): void {
  const imports = javaTestImportChange(view.state.doc.toString()) ?? []
  const name = insertJavaTemplate(view, completion, JAVA_TEST_TEMPLATE_BODY, from, to, imports)?.fields.get(1)
  if (!name) return
  const effects: StateEffect<unknown>[] = [setJavaTestNameField.of(name)]
  if (view.state.field(javaTestNameField, false) === undefined) {
    effects.unshift(StateEffect.appendConfig.of(javaTestNameField))
  }
  view.dispatch({ effects })
}

const setJavaTestNameField = StateEffect.define<{ from: number, to: number }>()

const javaTestNameField = StateField.define<{ from: number, to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setJavaTestNameField)) return effect.value
    }
    if (!value) return null
    const mapped = tr.docChanged ? mapTemplateRange(value, tr.changes) : value
    if (!mapped || (tr.selection && !tr.newSelection.ranges.every(
      (range) => range.from >= mapped.from && range.to <= mapped.to,
    ))) return null
    return mapped
  },
})

/** Whether the active test template is editing its method declaration name. */
export function isJavaTestNameField(state: EditorState, position = state.selection.main.head): boolean {
  const name = state.field(javaTestNameField, false)
  return !!name
    && hasNextSnippetField(state)
    && state.selection.ranges.length === 1
    && state.selection.main.from >= name.from
    && state.selection.main.to <= name.to
    && position >= name.from
    && position <= name.to
}

/** Finish the active iter template at its body placeholder. */
export function finishJavaIterTemplate(view: EditorView): boolean {
  // Completion's own keymap normally runs first. Keep the same precedence for
  // callers that invoke this command directly, including the short interaction
  // delay during which acceptCompletion may decline an otherwise selected item.
  if (acceptCompletion(view)) return true
  // A selected completion can be temporarily unaccepted during CodeMirror's
  // interaction delay. Keep Enter with the popup until it can be accepted.
  if (completionStatus(view.state) === 'active' && selectedCompletion(view.state)) return true

  return finishJavaLoop(view)
}

/** Go to the final field of the active live template, so that no linked field receives a line break. */
function finishActiveJavaTemplate(view: EditorView): boolean {
  if (finishJavaLoop(view)) return true
  if (hasNextSnippetField(view.state)) {
    while (nextSnippetField(view)) {
      // The last call selects the final field and clears CodeMirror's active
      // snippet state, collapsing linked ranges to one cursor.
    }
    return true
  }

  const cursor = view.state.selection.main.head
  if (!clearSnippet(view)) return false
  if (view.state.selection.ranges.length > 1) {
    view.dispatch({ selection: { anchor: cursor } })
  }
  return true
}

/** Whether the cursor is in the name of something new, which no completion may replace. */
function isJavaTemplateNameField(state: EditorState): boolean {
  return isJavaTestNameField(state) || isJavaIterVariableNameField(state)
}

/**
 * Accept the selected completion. The cursor stays in its template field, as
 * the accepted name may be the start of an expression: `s` of
 * `s.toCharArray()`.
 */
export function acceptJavaTemplateCompletion(view: EditorView): boolean {
  if (isJavaTemplateNameField(view.state)) {
    closeCompletion(view)
    return false
  }
  return acceptCompletion(view)
}

export function finishJavaTemplate(view: EditorView): boolean {
  if (isJavaTemplateNameField(view.state)) {
    closeCompletion(view)
    return finishActiveJavaTemplate(view)
  }
  if (acceptCompletion(view)) return true

  // A selected completion can be temporarily unaccepted during CodeMirror's
  // interaction delay. Keep Enter with the popup until it can be accepted.
  if (completionStatus(view.state) === 'active' && selectedCompletion(view.state)) {
    return true
  }

  return finishActiveJavaTemplate(view)
}

/** The semicolon that ends a template's statement, unless one is there already or a lambda takes none. */
function statementEnd(source: string, position: number): string {
  return /^[\t ]*;/.test(source.slice(position)) || javaTemplatePlace(source, position).lambdaBody ? '' : ';'
}

/** An `apply` that inserts a template built from the code around it. */
function insertBuilt(build: (model: JavaTypeModel, position: number, end: string) => string): JavaTemplateApply {
  return (view, completion, from, to) => {
    const end = statementEnd(view.state.doc.toString(), to)
    insertJavaTemplate(view, completion, build(javaTypeModel(view.state), from, end), from, to)
  }
}

function applyJavaPrintTemplate(kind: JavaPrintTemplateKind): JavaTemplateApply {
  return insertBuilt((model, position, end) => {
    const body = javaPrintTemplateBody(kind, nearestVariables(model, position)[0]?.name ?? 'value')
    return `${body}${end}${kind.endsWith('v') ? '${0}' : ''}`
  })
}

function applyIndexLoop(view: EditorView, completion: Completion | null, from: number, to: number): void {
  insertJavaTemplate(view, completion, indexLoopTemplate(javaTypeModel(view.state), from), from, to)
  // The limit is what changes most; the index is one step back.
  nextSnippetField(view)
}

function applyJavaIterTemplate(candidate: JavaIterableCandidate | null): JavaTemplateApply {
  return (view, completion, from, to) => insertJavaLoop(view, completion, javaIterTemplateBody(candidate), from, to)
}

export function javaIterCompletion(candidate: JavaIterableCandidate | null, label = 'iter'): Completion {
  const detail = candidate
    ? `Loops over ${candidate.name}${candidate.elementType ? ` (${candidate.elementType})` : ''}`
    : 'Creates an enhanced for loop'
  return {
    label,
    type: 'snippet',
    detail,
    apply: applyJavaIterTemplate(candidate),
  }
}

function javaIterCompletions(model: JavaTypeModel, position: number): Completion[] {
  const candidates = iterableCandidates(model, position)
  if (candidates.length <= 1) {
    return [javaIterCompletion(candidates[0] ?? null)]
  }
  // The popup sorts equal matches by name; the boosts keep the order in which Tab picks.
  return candidates.map((candidate, index) => ({
    ...javaIterCompletion(candidate, `iter (${candidate.name})`),
    boost: Math.max(-99, -index),
  }))
}

const elementLoopCandidates = {
  array: (model: JavaTypeModel, position: number) => iterableCandidates(model, position, isJavaArray),
  list: (model: JavaTypeModel, position: number) => (
    iterableCandidates(model, position, (variable) => isJavaSubtype(model, variable, 'java.util.List'))
  ),
}

function applyElementLoop(kind: 'array' | 'list', backwards = false): JavaTemplateApply {
  return (view, completion, from, to) => {
    const model = javaTypeModel(view.state)
    const candidate = elementLoopCandidates[kind](model, from)[0] ?? { name: kind, variableName: 'item' }
    insertJavaLoop(view, completion, elementLoopTemplate(model, from, candidate, kind, backwards), from, to)
  }
}

function applyExtreme(method: 'max' | 'min'): JavaTemplateApply {
  return insertBuilt((model, position, end) => {
    const target = `\${1:${extremeVariable(model, position, method)?.name ?? method}}`
    return `${target} = Math.${method}(${target}, \${2})${end}\${0}`
  })
}

function applyNullCheck(operator: '==' | '!='): JavaTemplateApply {
  return insertBuilt((model, position) => (
    `if (\${1:${nullableVariable(model, position)?.name ?? 'value'}} ${operator} null) {\n\t\${0}\n}`
  ))
}

const isStatement = (place: JavaTemplatePlace): boolean => place.context === 'statement'
const isPrintable = (place: JavaTemplatePlace): boolean => isStatement(place) || place.lambdaBody
const isMember = (place: JavaTemplatePlace): boolean => place.context === 'member' && place.inType && place.fresh
const isValue = (place: JavaTemplatePlace): boolean => place.context === 'expression' && place.fresh

/** A live template, expanded by Tab after its key or picked in the completion popup. */
interface JavaLiveTemplate {
  key: string
  detail: string
  fits: (place: JavaTemplatePlace) => boolean
  /** Whether the code around has something for the template to work on. The popup leaves it out otherwise. */
  isUseful?: (model: JavaTypeModel, position: number) => boolean
  apply: JavaTemplateApply
}

const JAVA_LIVE_TEMPLATES: readonly JavaLiveTemplate[] = [
  { key: 'sout', detail: 'Prints a string to System.out', fits: isPrintable, apply: applyJavaPrintTemplate('sout') },
  { key: 'soutv', detail: 'Prints a value to System.out', fits: isPrintable, apply: applyJavaPrintTemplate('soutv') },
  { key: 'serr', detail: 'Prints a string to System.err', fits: isPrintable, apply: applyJavaPrintTemplate('serr') },
  { key: 'serrv', detail: 'Prints a value to System.err', fits: isPrintable, apply: applyJavaPrintTemplate('serrv') },
  {
    key: 'mod',
    detail: 'Declares the common modulo constant',
    fits: (place) => isStatement(place) || isMember(place),
    apply: insertBuilt((_model, _position, end) => `final int MOD = (int) 1e9 + 7${end}`),
  },
  { key: 'fori', detail: 'Creates an index loop', fits: isStatement, apply: applyIndexLoop },
  {
    key: 'iter',
    detail: 'Creates an enhanced for loop',
    fits: isStatement,
    apply: (view, completion, from, to) => {
      const candidate = iterableCandidates(javaTypeModel(view.state), from)[0] ?? null
      applyJavaIterTemplate(candidate)(view, completion, from, to)
    },
  },
  {
    key: 'itar',
    detail: 'Loops over an array by index',
    fits: isStatement,
    isUseful: (model, position) => elementLoopCandidates.array(model, position).length > 0,
    apply: applyElementLoop('array'),
  },
  {
    key: 'ritar',
    detail: 'Loops over an array from its end',
    fits: isStatement,
    isUseful: (model, position) => elementLoopCandidates.array(model, position).length > 0,
    apply: applyElementLoop('array', true),
  },
  {
    key: 'itli',
    detail: 'Loops over a List by index',
    fits: isStatement,
    isUseful: (model, position) => elementLoopCandidates.list(model, position).length > 0,
    apply: applyElementLoop('list'),
  },
  {
    key: 'mx',
    detail: 'Raises a variable to a larger value',
    fits: isStatement,
    isUseful: (model, position) => extremeVariable(model, position, 'max') !== undefined,
    apply: applyExtreme('max'),
  },
  {
    key: 'mn',
    detail: 'Lowers a variable to a smaller value',
    fits: isStatement,
    isUseful: (model, position) => extremeVariable(model, position, 'min') !== undefined,
    apply: applyExtreme('min'),
  },
  {
    key: 'ifn',
    detail: 'Checks whether a value is null',
    fits: isStatement,
    isUseful: (model, position) => nullableVariable(model, position) !== undefined,
    apply: applyNullCheck('=='),
  },
  {
    key: 'inn',
    detail: 'Checks whether a value is not null',
    fits: isStatement,
    isUseful: (model, position) => nullableVariable(model, position) !== undefined,
    apply: applyNullCheck('!='),
  },
  {
    key: 'lst',
    detail: 'Reads the last element of an array',
    fits: (place) => isStatement(place) || isValue(place),
    isUseful: (model, position) => nearestArray(model, position) !== undefined,
    apply: insertBuilt((model, position) => {
      const target = `\${1:${nearestArray(model, position)?.name ?? 'array'}}`
      return `${target}[${target}.length - 1]\${0}`
    }),
  },
  {
    key: 'toar',
    detail: 'Copies a collection into an array',
    fits: isValue,
    isUseful: (model, position) => nearestCollection(model, position) !== undefined,
    apply: insertBuilt((model, position) => toArrayTemplate(model, position, nearestCollection(model, position))),
  },
  { key: 'thr', detail: 'Throws a new exception', fits: isStatement, apply: insertBuilt(() => 'throw new ${0}') },
  {
    key: 'St',
    detail: 'Inserts the String type',
    fits: (place) => isStatement(place) || isValue(place) || (place.context === 'member' && place.inType),
    // The type itself is in the popup already.
    isUseful: () => false,
    apply: insertBuilt(() => 'String ${0}'),
  },
  { key: 'psf', detail: 'Declares a constant', fits: isMember, apply: insertBuilt(() => 'public static final ${0}') },
  {
    key: 'psvm',
    detail: 'Creates a main method',
    fits: isMember,
    apply: insertBuilt(() => 'public static void main(String[] args) {\n\t${0}\n}'),
  },
  { key: 'test', detail: 'Creates a JUnit test method', fits: isMember, apply: applyJavaTestTemplate },
]

/** Completion entries of the live templates that fit at a position. */
export function javaTemplateCompletions(state: EditorState, position: number): Completion[] {
  const place = javaTemplatePlace(state.doc.toString(), position)
  const model = javaTypeModel(state)
  return JAVA_LIVE_TEMPLATES
    .filter(({ fits, isUseful }) => fits(place) && (isUseful?.(model, position) ?? true))
    .flatMap(({ key, detail, apply }) => key === 'iter'
      ? javaIterCompletions(model, position)
      : [{ label: key, type: 'snippet', detail, apply }])
}

/** Expand the live-template abbreviation that ends at the cursor, or at every one of several cursors. */
export function expandJavaLiveTemplate(view: EditorView): boolean {
  const { state } = view
  if (!state.selection.ranges.every(({ empty }) => empty)) return false
  const position = state.selection.main.head
  const source = state.doc.toString()
  if (/[\w$]/.test(source[position] ?? '')) return false
  const key = /[\w$]*$/.exec(source.slice(0, position))![0]
  const from = position - key.length
  const template = JAVA_LIVE_TEMPLATES.find((candidate) => candidate.key === key)
  if (!template?.fits(javaTemplatePlace(source, position))
    || javaTypeModel(state).visibleVariables(from).some(({ name }) => name === key)) return false
  template.apply(view, null, from, position)
  return true
}
