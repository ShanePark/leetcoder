import { pickedCompletion } from '@codemirror/autocomplete'
import { java } from '../../../src/java-language'
import { EditorState, type Extension } from '@codemirror/state'
import {
  EditorView as EditorViewClass, runScopeHandlers, showTooltip, ViewPlugin, type EditorView, type PluginValue, type ViewUpdate,
} from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPsLibraryMetadata } from '../../../src/completions/library'
import { documentLoad } from '../../../src/editor/document-load'
import { createJavaParameterInfo, javaParameterCallAt } from '../../../src/editor/parameter-info'
import { javaTypeLookup } from '../../../src/editor/type-model'
import type { JavaTypeMembersMetadata } from '../../../src/backend'
import { projectType, projectTypes, type Inspect } from '../completions/helpers'

function harness(marked: string, inspect: Inspect = projectTypes()) {
  const position = marked.indexOf('|')
  const feature = createJavaParameterInfo()
  const extensions = [javaTypeLookup(inspect), feature.extension] as unknown[][]
  let state = EditorState.create({ doc: marked.replace('|', ''), selection: { anchor: position }, extensions: [java(), extensions as Extension] })
  const plugins: PluginValue[] = []
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorView['dispatch']>[0]) {
      const startState = state
      const transaction = state.update(spec)
      state = transaction.state
      const { docChanged, changes } = transaction
      const update = { state, startState, view, docChanged, changes, transactions: [transaction] } as unknown as ViewUpdate
      for (const plugin of plugins) plugin.update?.(update)
      for (const listener of state.facet(EditorViewClass.updateListener)) listener(update)
    },
  } as EditorView
  for (const extension of extensions.flat()) {
    if (extension instanceof ViewPlugin) plugins.push((extension as unknown as { create: (view: EditorView) => PluginValue }).create(view))
  }
  const destroy = () => { for (const plugin of plugins) plugin.destroy?.() }
  return { feature, view, destroy, tooltip: () => state.facet(showTooltip).filter(Boolean)[0] }
}

const Tools = projectType('example.Tools', { methods: [
  'static void sort(int[] a)', 'static void sort(java.lang.Integer[] a, java.util.Comparator<java.lang.Integer> c)', 'static int sum(int... values)',
] })

/** Answers each lookup when told to. */
function delayed() {
  const answers: (() => void)[] = []
  const requests: string[][] = []
  const inspect: Inspect = (names) => {
    requests.push(names)
    return new Promise<JavaTypeMembersMetadata>((resolve) => answers.push(() => resolve(projectTypes(Tools)(names))))
  }
  return { answers, requests, inspect }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const settle = () => vi.advanceTimersByTimeAsync(0)
const ESCAPE = { key: 'Escape', code: 'Escape', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {} } as KeyboardEvent

class Element {
  className = ''
  textContent = ''
  readonly parts: (Element | string)[] = []
  constructor(readonly tag: string) {}
  setAttribute() {}
  append(...parts: (Element | string)[]) { this.parts.push(...parts) }
  get text(): string { return this.textContent + this.parts.map((part) => typeof part === 'string' ? part : part.text).join('') }
}

function render(editor: ReturnType<typeof harness>): Element {
  const original = globalThis.document
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => new Element(tag) } })
  try { return editor.tooltip()!.create(editor.view).dom as unknown as Element }
  finally { Object.defineProperty(globalThis, 'document', { configurable: true, value: original }) }
}

const shown = (editor: ReturnType<typeof harness>) => editor.tooltip() ? render(editor).parts.map((row) => (row as Element).text) : null
const current = (editor: ReturnType<typeof harness>) => render(editor).parts.flatMap((row) => (row as Element).parts)
  .filter((part): part is Element => part instanceof Element && part.tag === 'strong').map((part) => part.text)
const cursorTo = (editor: ReturnType<typeof harness>, text: string) => {
  editor.view.dispatch({ selection: { anchor: editor.view.state.doc.toString().lastIndexOf(text) } })
}

describe('Java parameter information', () => {
  it('finds the outer call from inside the parameters of a lambda', () => {
    const editor = harness('class A { void f(Integer[] nums) { Arrays.sort(nums, (a, |b) -> a - b); } }')
    expect(javaParameterCallAt(editor.view.state)).toMatchObject({ name: 'sort', argumentIndex: 1 })
  })

  it('counts only direct commas across nested expressions, generics, strings and lambda bodies', () => {
    for (const expression of ['new HashMap<String, Integer>()', 'new int[]{1, 2}', '"a,b"', '(a, b) -> { return a + b; }']) {
      const editor = harness(`class A { void f() { dfs(${expression}, |3); } }`)
      expect(javaParameterCallAt(editor.view.state)).toMatchObject({ name: 'dfs', argumentIndex: 1 })
    }
    expect(javaParameterCallAt(harness('class A { void f() { dfs(1, nested(2, |3)); } }').view.state)).toMatchObject({ name: 'nested', argumentIndex: 1 })
  })

  it('opens immediately after the opening parenthesis and supports incomplete calls', () => {
    expect(javaParameterCallAt(harness('class A { void f() { dfs(|); } }').view.state)).toMatchObject({ name: 'dfs', argumentIndex: 0 })
    expect(javaParameterCallAt(harness('class A { void f() { dfs(1, |').view.state)).toMatchObject({ name: 'dfs', argumentIndex: 1 })
  })

  it('does not treat a declaration or the end of a statement as a call', () => {
    for (const source of ['class A { void dfs(int |a) {} }', 'class A { void f() { dfs(1);| } }']) {
      expect(javaParameterCallAt(harness(source).view.state)).toBeNull()
    }
  })

  it('shows the constructors of a class of the file and of the library', () => {
    const own = harness('class A { static class Node { Node(int val) {} Node(int val, Node next) {} } void f() { new Node(1, |); } }')
    own.feature.show(own.view)
    expect(shown(own)).toEqual(['int val, Node next'])
    const library = harness('import java.util.*;\nclass A { void f() { Queue<Integer> queue = new PriorityQueue<>(|); } }')
    library.feature.show(library.view)
    expect(shown(library)).toContain('int initialCapacity')
  })

  it('shows typed local overloads, array suffixes and varargs and follows the current argument', () => {
    const editor = harness('class A { void dfs(int a, String values[]) {} void dfs(String... names) {} void f() { dfs(1, |"x"); } }')
    expect(editor.feature.show(editor.view)).toBe(true)
    expect(shown(editor)).toEqual(['int a, String[] values', 'String... names'])
    expect(current(editor)).toEqual(['String[] values', 'String... names'])
    cursorTo(editor, '1, "x"')
    expect(current(editor)).toEqual(['int a', 'String... names'])
  })

  it('describes the call whose name holds the cursor', () => {
    const declared = 'class A { void dfs(int a, int b) {} void dfs() {}'
    for (const name of ['|dfs', 'd|fs', 'dfs|']) {
      const editor = harness(`${declared} void f() { ${name}(1, 2); } }`)
      expect(editor.feature.show(editor.view)).toBe(true)
      expect(shown(editor)).toEqual(['int a, int b', 'No parameters'])
      expect(current(editor)).toEqual([])
      cursorTo(editor, '2)')
      expect(current(editor)).toEqual(['int b'])
      cursorTo(editor, '; } }')
      expect(shown(editor)).toBeNull()
    }
    // An argument is about the call that takes it.
    const inner = harness(`${declared} int g(int c) { return 1; } void f() { dfs(g|(1), 2); } }`)
    inner.feature.show(inner.view)
    expect(shown(inner)).toEqual(['int a, int b'])
    for (const other of ['void h|() {}', 'void h() { if| (true) return; }', 'void h() { retu|rn (1); }']) {
      const editor = harness(`${declared} ${other} }`)
      expect(editor.feature.show(editor.view)).toBe(false)
    }
  })

  it('knows the library at once, with the types of the receiver filled in', () => {
    const editor = harness('import java.util.*;\nclass A { void f(Map<String, List<Integer>> map) { map.put("a", |); } }')
    editor.feature.show(editor.view)
    expect(shown(editor)).toEqual(['String key, List<Integer> value'])
    expect(current(editor)).toEqual(['List<Integer> value'])
  })

  it('waits for a class of the project and shows the argument that the cursor has reached by then', async () => {
    const { answers, requests, inspect } = delayed()
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort(|nums, comparator); } }', inspect)
    expect(editor.feature.show(editor.view)).toBe(true)
    expect(render(editor).text).toBe('Loading parameters…')
    expect(requests).toEqual([['example.Tools']])
    cursorTo(editor, 'comparator')
    answers[0]()
    await settle()
    expect(shown(editor)).toEqual(['Integer[] a, Comparator<Integer> c'])
    expect(current(editor)).toEqual(['Comparator<Integer> c'])
  })

  it('goes on to the class that a found one leads to', async () => {
    const Tree = projectType('example.Tree', { fields: { tools: 'example.Tools' } })
    const editor = harness('import example.Tree;\nclass A { void f(Tree tree) { tree.tools.sum(|); } }', projectTypes(Tree, Tools))
    editor.feature.show(editor.view)
    await settle()
    expect(shown(editor)).toEqual(['int... values'])
  })

  it('shows methods of a statically imported class of the project', async () => {
    for (const member of ['sum', '*']) {
      const editor = harness(`import static example.Tools.${member};\nclass A { void f() { sum(|); } }`, projectTypes(Tools))
      editor.feature.show(editor.view)
      await settle()
      expect(shown(editor)).toEqual(['int... values'])
    }
  })

  it('Escape closes pending help and ignores a late response', async () => {
    const { answers, inspect } = delayed()
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort(|); } }', inspect)
    editor.feature.show(editor.view)
    expect(runScopeHandlers(editor.view, ESCAPE, 'editor')).toBe(true)
    answers[0]()
    await settle()
    expect(editor.tooltip()).toBeUndefined()
  })

  it('closes outside the call, for an answer that comes later too', async () => {
    const { answers, inspect } = delayed()
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort(|); } }', inspect)
    editor.feature.show(editor.view)
    editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length } })
    answers[0]()
    await settle()
    expect(editor.tooltip()).toBeUndefined()
  })

  it('shows an answer that arrives after the arguments were edited', async () => {
    const { answers, requests, inspect } = delayed()
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort(|nums, comparator); } }', inspect)
    editor.feature.show(editor.view)
    editor.view.dispatch({ changes: { from: editor.view.state.selection.main.head, insert: 'other' } })
    expect(render(editor).text).toBe('Loading parameters…')
    cursorTo(editor, 'comparator')
    answers[0]()
    await settle()
    expect(requests).toHaveLength(1)
    expect(current(editor)).toEqual(['Comparator<Integer> c'])
  })

  it('supports a selected autocomplete argument without confusing surrounding calls', () => {
    const editor = harness('class A { void dfs(int number) {} void f() { dfs(|number); } }')
    const from = editor.view.state.selection.main.head
    editor.view.dispatch({ selection: { anchor: from, head: from + 'number'.length } })
    expect(editor.feature.show(editor.view)).toBe(true)
    expect(shown(editor)).toEqual(['int number'])
  })

  it('drops an answer that arrives after the editor is closed', async () => {
    const { answers, inspect } = delayed()
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort(|); } }', inspect)
    editor.feature.show(editor.view)
    editor.destroy()
    let dispatched = false
    editor.view.dispatch = () => { dispatched = true }
    answers[0]()
    await settle()
    expect(dispatched).toBe(false)
  })

  it('keeps a method of the class ahead of matching static imports', async () => {
    const editor = harness('import static java.util.Arrays.*;\nclass A { void sort(String value) {} void f() { sort(|); } }')
    editor.feature.show(editor.view)
    await settle()
    expect(shown(editor)).toEqual(['String value'])
  })

  it('resolves simple and fully qualified same-class receivers', async () => {
    for (const receiver of ['A', 'example.A']) {
      const editor = harness(`package example;\nclass A { static void dfs(int number) {} void f() { ${receiver}.dfs(|); } }`)
      editor.feature.show(editor.view)
      expect(shown(editor)).toEqual(['int number'])
    }
    for (const unrelated of ['void f() { Other.dfs(|); }', 'void f(Other A) { A.dfs(|); }']) {
      const editor = harness(`class A { static void dfs(int number) {} ${unrelated} }`)
      editor.feature.show(editor.view)
      await settle()
      expect(editor.tooltip()).toBeUndefined()
    }
  })

  it('shows instance methods inside an anonymous class without treating it as a class qualifier', () => {
    const editor = harness('class A { void f() { new Object() { void dfs(int x) {} void g() { dfs(|); } }; } }')
    editor.feature.show(editor.view)
    expect(shown(editor)).toEqual(['int x'])
  })

  it('does not fabricate signatures for a class that is not found', async () => {
    const editor = harness('class A { void f() { Unknown.method(|); } }')
    expect(editor.feature.show(editor.view)).toBe(true)
    await settle()
    expect(editor.tooltip()).toBeUndefined()
  })

  it('shows the new parameters after the library of the project changed', async () => {
    let version = Tools
    const editor = harness('import example.Tools;\nclass A { void f() { Tools.sum(|); } }', (names) => projectTypes(version)(names))
    editor.feature.show(editor.view)
    await settle()
    expect(shown(editor)).toEqual(['int... values'])
    version = projectType('example.Tools', { methods: ['static long sum(long first)'] })
    editor.view.dispatch({ effects: setPsLibraryMetadata.of({ fingerprint: 'new', methods: [] }) })
    await vi.advanceTimersByTimeAsync(400)
    editor.feature.show(editor.view)
    expect(shown(editor)).toEqual(['long first'])
  })

  describe('while a call is typed', () => {
    const local = (body: string) => `class A { int dfs(int x, int y) { return x; } int size() { return 0; } void f() { ${body} } }`

    async function type(editor: ReturnType<typeof harness>, text: string, close = '') {
      const { head } = editor.view.state.selection.main
      editor.view.dispatch({
        changes: { from: head, insert: text + close }, selection: { anchor: head + text.length }, userEvent: 'input.type',
      })
      await settle()
    }

    it('opens at a typed parenthesis or comma and at an accepted call', async () => {
      const typed = harness(local('dfs|;'))
      await type(typed, '(', ')')
      expect(shown(typed)).toEqual(['int x, int y'])

      const resumed = harness(local('dfs(1|);'))
      await type(resumed, ',')
      expect(shown(resumed)).toEqual(['int x, int y'])

      const accepted = harness(local('df|;'))
      const { head } = accepted.view.state.selection.main
      accepted.view.dispatch({
        changes: { from: head - 2, to: head, insert: 'dfs()' }, selection: { anchor: head + 2 },
        annotations: pickedCompletion.of({ label: 'dfs' }), userEvent: 'input.complete',
      })
      await settle()
      expect(shown(accepted)).toEqual(['int x, int y'])
    })

    it('stays closed for other edits, for a call without parameters, and for a parenthesis that starts no argument', async () => {
      const editor = harness(local('dfs(|);'))
      await type(editor, '1')
      expect(editor.tooltip()).toBeUndefined()
      const empty = harness(local('size|;'))
      await type(empty, '(', ')')
      expect(empty.tooltip()).toBeUndefined()
      const grouped = harness(local('dfs(1 + |);'))
      await type(grouped, '(', ')')
      expect(grouped.tooltip()).toBeUndefined()
    })

    it('stays closed for a call that a template writes', async () => {
      const editor = harness(local('sout|;'))
      const { head } = editor.view.state.selection.main
      editor.view.dispatch({
        changes: { from: head - 4, to: head, insert: 'System.out.println()' }, selection: { anchor: head - 4 + 'System.out.println('.length },
        annotations: pickedCompletion.of({ label: 'sout', type: 'snippet' }), userEvent: 'input.complete',
      })
      await settle()
      expect(editor.tooltip()).toBeUndefined()
    })

    it('shows nothing until the parameters are known, and leaves Escape to others meanwhile', async () => {
      const { answers, inspect } = delayed()
      const editor = harness('import example.Tools;\nclass A { void f() { Tools.sort|; } }', inspect)
      await type(editor, '(', ')')
      expect(editor.tooltip()).toBeUndefined()
      expect(runScopeHandlers(editor.view, ESCAPE, 'editor')).toBe(false)
      await type(editor, 'x')
      await type(editor, ',')
      answers[0]()
      await settle()
      expect(shown(editor)).toEqual(['Integer[] a, Comparator<Integer> c'])
      expect(runScopeHandlers(editor.view, ESCAPE, 'editor')).toBe(true)
      expect(editor.tooltip()).toBeUndefined()
    })

    it('opens for a constructor and for a call whose receiver is a chain of calls', async () => {
      const node = harness('class A { static class Node { Node(int val) {} } void f() { Node node = new Node|; } }')
      await type(node, '(', ')')
      expect(shown(node)).toEqual(['int val'])
      const chain = harness('class A { void f(StringBuilder sb) { sb.append(1).reverse().deleteCharAt|; } }')
      await type(chain, '(', ')')
      expect(shown(chain)).toEqual(['int index'])
    })

    it('stays with the outer call while the call of an unknown method is an argument', async () => {
      const editor = harness(local('dfs|;'))
      await type(editor, '(', ')')
      await type(editor, 'later')
      await type(editor, '(', ')')
      expect(shown(editor)).toEqual(['int x, int y'])
      expect(current(editor)).toEqual(['int x'])
    })

    it('returns to the outer call when an inner one is finished, and closes after the outer one', async () => {
      const editor = harness(local('dfs|;'))
      await type(editor, '(', ')')
      await type(editor, 'dfs')
      await type(editor, '(', ')')
      const { head } = editor.view.state.selection.main
      editor.view.dispatch({ selection: { anchor: head + 1 } })
      await settle()
      expect(shown(editor)).toEqual(['int x, int y'])
      editor.view.dispatch({ selection: { anchor: head + 2 } })
      await settle()
      expect(editor.tooltip()).toBeUndefined()
    })

    it('ends when another document is loaded', async () => {
      const editor = harness(local('dfs|;'))
      await type(editor, '(', ')')
      const doc = editor.view.state.doc.toString()
      editor.view.dispatch({ changes: { from: 0, to: doc.length, insert: doc }, annotations: documentLoad.of(true) })
      await settle()
      expect(editor.tooltip()).toBeUndefined()
    })
  })
})
