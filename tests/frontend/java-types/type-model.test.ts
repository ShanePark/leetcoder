import { EditorState, type TransactionSpec } from '@codemirror/state'
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JavaTypeMembers, JavaTypeMembersMetadata } from '../../../src/backend'
import { setPsLibraryMetadata } from '../../../src/completions/library'
import { documentLoad } from '../../../src/editor/document-load'
import { javaTypeLookup, javaTypeModel, lookUpJavaTypes, TYPE_LOOKUP_DELAY_MS } from '../../../src/editor/type-model'

type Inspect = (names: string[]) => Promise<JavaTypeMembersMetadata>

const type = (typeName: string, fields: Record<string, string> = {}): JavaTypeMembers => ({
  typeName, available: true, methods: [], fields: Object.entries(fields).map(([name, fieldType]) => ({ name, typeName: fieldType, isStatic: false })),
})
const missing = (typeName: string): JavaTypeMembers => ({ typeName, available: false, methods: [], fields: [] })

const TREE = type('io.example.Tree', { left: 'io.example.Tree', data: 'io.example.Data' })
const DATA = type('io.example.Data', { size: 'int' })

/** Runs the extension's plugin without browser layout. */
function open(source: string, inspect: Inspect) {
  const requests: string[][] = []
  const extension = javaTypeLookup((names) => {
    requests.push(names)
    return inspect(names)
  })
  let state = EditorState.create({ doc: source, extensions: [extension] })
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec) {
      const transaction = state.update(spec)
      const startState = state
      state = transaction.state
      plugin.update?.({ view, startState, state, transactions: [transaction], docChanged: transaction.docChanged } as unknown as ViewUpdate)
    },
  } as unknown as EditorView
  const definition = (extension as unknown[]).find((part) => part instanceof ViewPlugin) as unknown as { create: (view: EditorView) => PluginValue }
  const plugin = definition.create(view)
  const typeOf = (text: string): string | null => {
    const from = state.doc.toString().indexOf(text)
    const model = javaTypeModel(state)
    const found = model.typeOf({ from, to: from + text.length })
    return found && model.format(found)
  }
  return { view, plugin, requests, typeOf }
}

const project: Inspect = async (names) => ({
  fingerprint: 'project', types: names.map((name) => [TREE, DATA].find((known) => known.typeName === name) ?? missing(name)),
})

const SOURCE = 'import io.example.Tree;\nclass A { void f(Tree tree) { Object o = tree.left; } }'

describe('the type model of an editor state', () => {
  it('is shared until the document changes', () => {
    const state = EditorState.create({ doc: SOURCE, extensions: [javaTypeLookup()] })
    const model = javaTypeModel(state)
    expect(model.source).toBe(SOURCE)
    expect(javaTypeModel(state.update({ selection: { anchor: 3 } }).state)).toBe(model)
    const edited = state.update({ changes: { from: 0, insert: '\n' } }).state
    expect(javaTypeModel(edited)).not.toBe(model)
    expect(javaTypeModel(edited).source).toBe(`\n${SOURCE}`)
  })

  it('needs no extension', () => {
    expect(javaTypeModel(EditorState.create({ doc: SOURCE })).source).toBe(SOURCE)
  })
})

describe('looking up classes of the project', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const rest = () => vi.advanceTimersByTimeAsync(TYPE_LOOKUP_DELAY_MS)

  it('starts once the document rests and needs no question first', async () => {
    const editor = open(SOURCE, project)
    expect(editor.typeOf('tree.left')).toBeNull()
    await vi.advanceTimersByTimeAsync(TYPE_LOOKUP_DELAY_MS - 1)
    editor.view.dispatch({ changes: { from: 0, insert: '\n' } })
    await vi.advanceTimersByTimeAsync(TYPE_LOOKUP_DELAY_MS - 1)
    expect(editor.requests).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(editor.requests).toEqual([['io.example.Tree']])
    expect(editor.typeOf('tree.left')).toBe('Tree')
  })

  it('is known where a name is still missing, and in models of an edited text', async () => {
    const editor = open('import io.example.Tree;\nclass A { void f(Tree tree) { tree.left.; } }', project)
    await rest()
    const model = javaTypeModel(editor.view.state)
    const position = model.source.indexOf('left.') + 'left.'.length
    const receiver = model.receiverBefore(position)
    expect(receiver && model.membersOf(receiver.type).fields.map(({ name }) => name)).toEqual(['left', 'data'])
    expect(model.withSource(SOURCE).receiverBefore(SOURCE.indexOf('left'))?.type).toEqual(receiver?.type)
  })

  it('goes on with classes that the found ones lead to', async () => {
    const editor = open(SOURCE.replace('tree.left', 'tree.data.size'), project)
    await rest()
    expect(editor.typeOf('tree.data.size')).toBeNull()
    await rest()
    expect(editor.requests).toEqual([['io.example.Tree'], ['io.example.Data']])
    expect(editor.typeOf('tree.data.size')).toBe('int')
  })

  it('asks for each class once, found or not, even when the request fails', async () => {
    for (const inspect of [project, async () => { throw new Error('no class path') }] satisfies Inspect[]) {
      const editor = open('import q.Unknown;\nclass A { Unknown u; }', inspect)
      await rest()
      editor.view.dispatch({ changes: { from: 0, insert: '\n' } })
      await rest()
      expect(editor.requests).toEqual([['q.Unknown']])
    }
  })

  it('starts over with another document and drops what arrives for the one before', async () => {
    const answers: (() => void)[] = []
    const editor = open(SOURCE, (names) => new Promise((resolve) => answers.push(() => resolve(project(names)))))
    await rest()
    editor.view.dispatch({ changes: { from: 0, insert: '\n' }, annotations: documentLoad.of(true) })
    answers[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(editor.typeOf('tree.left')).toBeNull()
    await rest()
    expect(editor.requests).toEqual([['io.example.Tree'], ['io.example.Tree']])
    answers[1]()
    await vi.advanceTimersByTimeAsync(0)
    expect(editor.typeOf('tree.left')).toBe('Tree')
    editor.view.dispatch({ annotations: documentLoad.of(true) })
    expect(editor.typeOf('tree.left')).toBeNull()
  })

  describe('when the library of the project changes', () => {
    const PS = 'import io.example.Ps;\nclass A { Object o = Ps.value; }'
    const changeTo = (fingerprint: string) => ({ effects: setPsLibraryMetadata.of({ fingerprint, methods: [] }) })
    const ps = (valueType: string): JavaTypeMembersMetadata => ({
      fingerprint: valueType,
      types: [{ typeName: 'io.example.Ps', available: true, methods: [], fields: [{ name: 'value', typeName: valueType, isStatic: true }] }],
    })

    it('follows the new version', async () => {
      let version = ps('int')
      const editor = open(PS, async () => version)
      await rest()
      expect(editor.typeOf('Ps.value')).toBe('int')
      version = ps('java.lang.String')
      editor.view.dispatch(changeTo('v2'))
      expect(editor.typeOf('Ps.value')).toBeNull()
      await rest()
      expect(editor.requests).toEqual([['io.example.Ps'], ['io.example.Ps']])
      expect(editor.typeOf('Ps.value')).toBe('String')
    })

    it('asks again for a class that was not found before', async () => {
      let version: JavaTypeMembersMetadata = { fingerprint: '', types: [missing('io.example.Ps')] }
      const editor = open(PS, async () => version)
      await rest()
      expect(await lookUpJavaTypes(editor.view)).toBe(false)
      version = ps('int')
      editor.view.dispatch(changeTo('v1'))
      expect(await lookUpJavaTypes(editor.view)).toBe(true)
      expect(editor.typeOf('Ps.value')).toBe('int')
    })

    it('drops the answer to a request from before the change', async () => {
      const answers: ((metadata: JavaTypeMembersMetadata) => void)[] = []
      const editor = open(PS, () => new Promise((resolve) => answers.push(resolve)))
      await rest()
      editor.view.dispatch(changeTo('v2'))
      answers[0](ps('int'))
      await vi.advanceTimersByTimeAsync(0)
      expect(editor.typeOf('Ps.value')).toBeNull()
      await rest()
      answers[1](ps('java.lang.String'))
      await vi.advanceTimersByTimeAsync(0)
      expect(editor.typeOf('Ps.value')).toBe('String')
    })
  })

  it('can be hurried by a feature that waits for the answer', async () => {
    const answers: (() => void)[] = []
    const editor = open(SOURCE, (names) => new Promise((resolve) => answers.push(() => resolve(project(names)))))
    const first = lookUpJavaTypes(editor.view)
    const second = lookUpJavaTypes(editor.view)
    expect(editor.requests).toHaveLength(1)
    answers[0]()
    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(editor.typeOf('tree.left')).toBe('Tree')
  })

  it('asks for many classes in rounds, each after the one before', async () => {
    const names = Array.from({ length: 70 }, (_, index) => `q.Unknown${index}`)
    const answers: (() => void)[] = []
    const editor = open(`${names.map((name) => `import ${name};`).join('\n')}\nclass A { ${names.map((name, index) => `${name} u${index};`).join(' ')} }`,
      (requested) => new Promise((resolve) => answers.push(() => resolve(project(requested)))))
    await rest()
    editor.view.dispatch({ changes: { from: 0, insert: '\n' } })
    await rest()
    expect(editor.requests).toEqual([names.slice(0, 64)])
    answers[0]()
    await rest()
    expect(editor.requests).toEqual([names.slice(0, 64), names.slice(64)])
    answers[1]()
    await rest()
    await rest()
    expect(editor.requests).toHaveLength(2)
  })

  it('does not wait for an answer about the document before', async () => {
    const editor = open(SOURCE, () => new Promise(() => {}))
    await rest()
    editor.view.dispatch({ annotations: documentLoad.of(true) })
    await rest()
    expect(editor.requests).toHaveLength(2)
  })

  it('stops when the view is closed', async () => {
    const answers: (() => void)[] = []
    const waiting = open(SOURCE, (names) => new Promise((resolve) => answers.push(() => resolve(project(names)))))
    await rest()
    waiting.plugin.destroy?.()
    waiting.view.dispatch = () => { throw new Error('dispatched to a closed view') }
    answers[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(await lookUpJavaTypes(waiting.view)).toBe(false)

    const resting = open(SOURCE, project)
    resting.plugin.destroy?.()
    await rest()
    expect(resting.requests).toEqual([])
  })
})
