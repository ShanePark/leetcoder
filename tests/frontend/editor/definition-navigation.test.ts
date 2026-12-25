import { ensureSyntaxTree } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import {
  definitionJumps,
  goBack,
  goForward,
  goToDefinition,
  isDefinitionTarget,
  javaDefinitionAt,
  javaDefinitionHoverRange,
} from '../../../src/editor/definition-navigation'
import { documentLoad } from '../../../src/editor/document-load'
import { java } from '../../../src/java-language'
import { javaState, mutableEditorView } from './helpers'

vi.mock('@codemirror/language', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/language')>()
  return { ...original, ensureSyntaxTree: vi.fn(original.ensureSyntaxTree) }
})

const SOURCE = `class A {
  int first() { return second(); }
  int second() { return third(); }
  int third() { return 1; }
}`
const definition = (name: string): number => SOURCE.indexOf(`${name}() {`)
const call = (name: string): number => SOURCE.indexOf(`return ${name}`) + 'return '.length + 2

function editorAt(position: number): ReturnType<typeof mutableEditorView> {
  return mutableEditorView(EditorState.create({
    doc: SOURCE,
    selection: { anchor: position },
    extensions: [java(), definitionJumps],
  }))
}

describe('going to a definition and back', () => {
  it('retraces the jumps in both directions', () => {
    const { view, state } = editorAt(call('second'))
    const visited = [state().selection.main.head]
    const step = (command: () => boolean): void => {
      expect(command()).toBe(true)
      visited.push(state().selection.main.head)
    }
    step(() => goToDefinition(view, state().selection.main.head))
    view.dispatch({ selection: { anchor: call('third') } })
    step(() => goToDefinition(view, state().selection.main.head))
    step(() => goBack(view))
    step(() => goBack(view))
    expect(goBack(view)).toBe(false)
    step(() => goForward(view))
    step(() => goForward(view))
    expect(goForward(view)).toBe(false)

    expect(visited).toEqual([
      call('second'), definition('second'), definition('third'),
      call('third'), call('second'), call('third'), definition('third'),
    ])
  })

  it('stays where it is on the definition itself', () => {
    const { view, state } = editorAt(definition('second') + 3)
    expect(goToDefinition(view, definition('second') + 3)).toBe(true)
    expect(state().selection.main.head).toBe(definition('second') + 3)
    expect(goBack(view)).toBe(false)
  })

  it('returns to a clicked name and not to where the cursor was before', () => {
    const { view, state } = editorAt(0)
    expect(goToDefinition(view, call('second'))).toBe(true)
    expect(state().selection.main.head).toBe(definition('second'))
    goBack(view)
    expect(state().selection.main.head).toBe(call('second'))
  })

  it('puts the cursor on a clicked name that leads nowhere else', () => {
    const { view, state } = editorAt(0)
    expect(goToDefinition(view, definition('second') + 1)).toBe(true)
    expect(state().selection.main.head).toBe(definition('second') + 1)
    expect(goBack(view)).toBe(false)
  })

  it('takes a modified click only on a name', () => {
    const state = javaState('class A { String text = "text"; /* text */ }')
    const at = (text: string): number => state.doc.toString().indexOf(text)
    expect(['String', 'text =', 'text"', 'text */', 'class'].map((text) => isDefinitionTarget(state, at(text) + 1)))
      .toEqual([true, true, false, false, false])
  })

  it('reports a position without a definition', () => {
    const { view, state } = editorAt(0)
    const errors: string[] = []
    expect(goToDefinition(view, 0, (message) => errors.push(message))).toBe(false)
    expect(state().selection.main.head).toBe(0)
    expect(errors).toEqual([])
  })

  it('follows edits made after the jump', () => {
    const { view, state } = editorAt(call('second'))
    goToDefinition(view, call('second'))
    view.dispatch({ changes: { from: 0, insert: '// note\n' } })
    goBack(view)
    expect(state().selection.main.head).toBe(call('second') + '// note\n'.length)
  })

  it('forgets the jumps of the previous document', () => {
    const { view } = editorAt(call('second'))
    goToDefinition(view, call('second'))
    view.dispatch({ changes: { from: 0, to: SOURCE.length, insert: 'class B { }' }, annotations: documentLoad.of(true) })
    expect(goBack(view)).toBe(false)
    expect(goForward(view)).toBe(false)
  })
})

describe('finding a definition', () => {
  /** `|` is the cursor and `«»` surround the name it leads to. */
  function find(marked: string): { found: unknown, hover: unknown, expected: unknown, errors: string[] } {
    const source = marked.replace(/[|«»]/g, '')
    const offset = (mark: string): number => marked.slice(0, marked.indexOf(mark)).replace(/[|«»]/g, '').length
    const state = javaState(source)
    const errors: string[] = []
    const position = offset('|')
    const harness = mutableEditorView(EditorState.create({ doc: source, extensions: [java(), definitionJumps] }))
    goToDefinition(harness.view, position, (message) => errors.push(message))
    return {
      found: javaDefinitionAt(state, position),
      hover: javaDefinitionHoverRange(state, position),
      expected: marked.includes('«') ? { from: offset('«'), to: offset('»') } : null,
      errors,
    }
  }

  it.each([
    ['a method', 'class A { int «helper»(int n) { return n; } int f() { return hel|per(3); } }'],
    ['a method through this', 'class A { int «helper»() { return 1; } int f() { return this.hel|per(); } }'],
    ['a nested call', 'class A { int «in»() { return 1; } int out(int n) { return n; } int f() { return out(i|n()); } }'],
    ['a method of another class', 'class A { B b; int f() { return b.make().he|lp(); } } class B { B make() { return this; } int «help»() { return 1; } }'],
    ['a method reference', 'class A { int «one»() { return 1; } java.util.function.IntSupplier s = this::o|ne; }'],
    ['a method after an astral character', 'class A { String s = "😀"; int «helper»() { return 1; } int f() { return help|er(); } }'],
    ['the overload with this number of parameters', 'class A { int g(int a) { return a; } int «g»(int a, int b) { return a; } int f() { return |g(1, 2); } }'],
    ['the overload with these types', 'class A { int g(int a) { return a; } int «g»(String a) { return 1; } int f() { return |g("a,b"); } }'],
    ['the overload for a generic argument', 'class A { int «g»(Object a) { return 1; } int g(int a, int b) { return a; } int f() { return |g(new java.util.HashMap<String, Integer>()); } }'],
    ['the overload for two comparisons', 'class A { int g(boolean a) { return 1; } int «g»(boolean a, boolean b) { return 1; } int f(int a, int b, int c, int d) { return |g(a < b, c > d); } }'],
    ['the only method for a call that is being typed', 'class A { int «g»(int a, int b) { return a; } void f() { |g(1 } }'],
    ['a local variable', 'class A { int f() { int «total» = 1; return tot|al; } }'],
    ['a parameter', 'class A { int f(int «n») { return |n; } }'],
    ['a field behind a parameter', 'class A { int «n»; A(int n) { this.|n = n; } }'],
    ['a field through a chain', 'class A { int f(Node n) { return n.next.next.va|l; } } class Node { int «val»; Node next; }'],
    ['a class', 'class A { Nod|e n; } class «Node» { }'],
    ['the constructor of a class', 'class A { Object o = new Nod|e(1); } class Node { Node() { } «Node»(int n) { } }'],
    ['a class without a constructor', 'class A { Object o = new Nod|e(); } class «Node» { }'],
    ['another constructor', 'class A { A() { th|is(1); } «A»(int n) { } }'],
    ['an enum constant in a switch', 'class A { enum E { «X», Y } int f(E e) { switch (e) { case |X: return 1; default: return 0; } } }'],
    ['a type parameter', 'class A<«T»> { |T value; }'],
    ['a label', 'class A { void f() { «out»: for (;;) { break o|ut; } } }'],
    ['a reference in JavaDoc', 'class A { /** {@link #hel|p} */ int n; int «help»() { return 1; } }'],
  ])('leads to %s', (_label, marked) => {
    const { found, hover, expected, errors } = find(marked)
    expect(found).toEqual(expected)
    expect(hover).not.toBeNull()
    expect(errors).toEqual([])
  })

  it('says so when the file is not parsed in time', () => {
    const { view, state } = editorAt(0)
    const errors: string[] = []
    vi.mocked(ensureSyntaxTree).mockReturnValueOnce(null)
    expect(goToDefinition(view, call('second'), (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual(['Could not parse the Java source safely.'])
    expect(state().selection.main.head).toBe(call('second'))
  })

  it('takes every position in and next to a name', () => {
    const source = 'class A { int dp2x3(int n) { return 1; } int f() { return dp2x3(1); } }'
    const call = source.lastIndexOf('dp2x3')
    for (let offset = 0; offset <= 'dp2x3'.length; offset += 1) {
      expect(javaDefinitionAt(javaState(source), call + offset)?.from).toBe(source.indexOf('dp2x3'))
    }
  })

  it.each([
    ['a library method', 'class A { int add(int a) { return a; } void f(java.util.List<Integer> l) { l.a|dd(1); } }', "'add' is declared outside this file."],
    ['a library class', 'class A { Stri|ng s; }', "'String' is declared outside this file."],
    ['a library constructor', 'class A { Object o = new Obj|ect(); }', "'Object' is declared outside this file."],
    ['an undeclared name', 'class A { int f() { return unkn|own; } }', "Could not find the declaration of 'unknown'."],
    ['a member of an unknown class', 'class A { int help() { return 1; } void f() { other.he|lp(); } }', "Could not find the declaration of 'help'."],
  ])('says that there is nowhere to go for %s', (_label, marked, reason) => {
    expect(find(marked)).toEqual({ found: null, hover: null, expected: null, errors: [reason] })
  })

  it.each([
    ['a comment', 'class A { int n; // |n\n }'],
    ['a string', 'class A { int n; String s = "|n"; }'],
    ['a keyword', 'class A { int f() { ret|urn 1; } }'],
    ['a number', 'class A { int f() { return 1|; } }'],
  ])('keeps quiet in %s', (_label, marked) => {
    expect(find(marked)).toEqual({ found: null, hover: null, expected: null, errors: [] })
  })
})
