import { EditorState, type Extension } from '@codemirror/state'
import { CompletionContext, insertCompletionText, type Completion, type CompletionResult } from '@codemirror/autocomplete'
import { ViewPlugin, type EditorView, type PluginValue } from '@codemirror/view'

import type { JavaTypeMembers, JavaTypeMembersMetadata } from '../../../src/backend'
import { javaCompletions, javaCompletionSource, javaIterTemplateExtension } from '../../../src/completions'
import { expandJavaLiveTemplate } from '../../../src/completions/templates'
import { javaTypeLookup } from '../../../src/editor/type-model'

export function complete(source: string, explicit = false, extensions: Extension = []) {
  const marker = source.indexOf('|')
  const cursor = marker >= 0 ? marker : source.length
  const document = marker >= 0 ? `${source.slice(0, marker)}${source.slice(marker + 1)}` : source
  return javaCompletions(new CompletionContext(EditorState.create({ doc: document, extensions }), cursor, explicit))
}

export type Inspect = (names: string[]) => Promise<JavaTypeMembersMetadata>

/** A class of the project as the native lookup describes it; methods are written `static int sum(int a, int b)`. */
export function projectType(typeName: string, members: { methods?: string[], fields?: Record<string, string> }): JavaTypeMembers {
  return {
    typeName,
    available: true,
    methods: (members.methods ?? []).map((text) => {
      const [, isStatic, returnType, name, parameters] = /^(static )?(.+) (\w+)\((.*)\)$/.exec(text)!
      return {
        name, returnType, isStatic: Boolean(isStatic),
        parameters: parameters.split(', ').filter(Boolean).map((parameter) => {
          const [parameterType, parameterName = null] = parameter.split(' ')
          return { name: parameterName, typeName: parameterType }
        }),
      }
    }),
    fields: Object.entries(members.fields ?? {}).map(([name, type]) => ({ name, typeName: type, isStatic: false })),
  }
}

/** Answers a lookup from these classes, and reports every other one as unavailable. */
export function projectTypes(...types: JavaTypeMembers[]): Inspect {
  return async (names) => ({
    fingerprint: 'project',
    types: names.map((name) => types.find((type) => type.typeName === name) ?? { typeName: name, available: false, methods: [], fields: [] }),
  })
}

/** An editor without browser layout whose type model learns of the project through `inspect`. */
export function editorWithLookup(marked: string, inspect: Inspect, extensions: Extension = []) {
  const position = marked.indexOf('|')
  const lookup = javaTypeLookup(inspect) as unknown[]
  let state = EditorState.create({
    doc: marked.replace('|', ''), selection: { anchor: position }, extensions: [lookup as Extension, extensions],
  })
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) { state = state.update(spec).state },
  } as unknown as EditorView
  const plugin = (lookup.find((part) => part instanceof ViewPlugin) as unknown as { create: (view: EditorView) => PluginValue }).create(view)
  return { view, position, close: () => { plugin.destroy!() } }
}

/** Ask the source of the popup, which may wait for a class of the project. */
export async function completeWithLookup(marked: string, inspect: Inspect = projectTypes(), extensions: Extension = []): Promise<CompletionResult | null> {
  const { view, position, close } = editorWithLookup(marked, inspect, extensions)
  try { return await javaCompletionSource(new CompletionContext(view.state, position, false, view)) }
  finally { close() }
}

/** What is shown for the options, in the order in which they are rated. */
export function ranked(result: CompletionResult | null): string[] {
  return [...result?.options ?? []].sort((left, right) => (right.boost ?? 0) - (left.boost ?? 0)).map(shownLabel)
}

/** What the popup shows for an option: a call's signature, not just the name it is matched by. */
export function shownLabel(option: Completion): string {
  return option.displayLabel ?? option.label
}

/** The options after a dot without the postfix templates, which fit any value. */
export function members(result: CompletionResult | null): string[] {
  return result?.options.filter((option) => option.type !== 'snippet').map(shownLabel) ?? []
}

export function labels(source: string, explicit = false): string[] {
  return complete(source, explicit)?.options.map(shownLabel) ?? []
}

export function applyCompletionState(source: string, label: string, extensions: Extension = []): EditorState {
  const marker = source.indexOf('|')
  if (marker < 0) throw new Error('Completion source must include a | cursor marker')
  const document = `${source.slice(0, marker)}${source.slice(marker + 1)}`
  let state = EditorState.create({ doc: document, extensions, selection: { anchor: marker } })
  const result = complete(source, false, extensions)
  const completion = result?.options.find((option) => shownLabel(option) === label)
  if (!result || !completion) throw new Error(`Completion not found: ${label}`)

  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state
    },
  } as unknown as EditorView

  if (typeof completion.apply === 'function') {
    completion.apply(view, completion, result.from, marker)
  } else {
    const insert = completion.apply ?? completion.label
    state = state.update(insertCompletionText(state, insert, result.from, marker)).state
  }
  return state
}

export function applyCompletion(source: string, label: string, extensions: Extension = []): string {
  return applyCompletionState(source, label, extensions).doc.toString()
}

export function expandPrintTemplateState(source: string, extensions: Extension = []): { expanded: boolean, state: EditorState } {
  const marker = source.indexOf('|')
  if (marker < 0) throw new Error('Expansion source must include a | cursor marker')
  let state = EditorState.create({
    doc: `${source.slice(0, marker)}${source.slice(marker + 1)}`,
    extensions: [EditorState.allowMultipleSelections.of(true), javaIterTemplateExtension, extensions],
    selection: { anchor: marker },
  })
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state
    },
  } as unknown as EditorView
  return { expanded: expandJavaLiveTemplate(view), state }
}

export function expandPrintTemplate(source: string, extensions: Extension = []): { expanded: boolean, source: string } {
  const result = expandPrintTemplateState(source, extensions)
  return { expanded: result.expanded, source: result.state.doc.toString() }
}
