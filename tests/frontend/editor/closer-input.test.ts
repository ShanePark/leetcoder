import { describe, expect, it } from 'vitest'
import { deleteJavaBracketPair, handleJavaCloserInput } from '../../../src/editor/closer-input'
import { mutableEditorView } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

/** Type one character, inserting it alone when the handler leaves it to other handlers. */
function type(marked: string, text: string): { handled: boolean; source: string } {
  const { view, state } = mutableEditorView(markedState(marked))
  const { from, to } = view.state.selection.main
  const handled = handleJavaCloserInput(view, from, to, text)
  return { handled, source: markedSource(state()) }
}

function backspace(marked: string): { handled: boolean; source: string } {
  const { view, state } = mutableEditorView(markedState(marked))
  const handled = deleteJavaBracketPair(view)
  return { handled, source: markedSource(state()) }
}

describe('typing closers', () => {
  it.each([
    ['foo(bar(n|));', ')', 'foo(bar(n)|);'],
    ['int x = a[0|];', ']', 'int x = a[0]|;'],
    ['foo("abc|");', '"', 'foo("abc"|);'],
    ["char c = 'a|';", "'", "char c = 'a'|;"],
    ['Map<Integer, List<String|>> m;', '>', 'Map<Integer, List<String>|> m;'],
    ['map.computeIfAbsent(a, k -> new ArrayList<|>);', '>', 'map.computeIfAbsent(a, k -> new ArrayList<>|);'],
    ['List<int[]> l = a > b ? new ArrayList<|> : c;', '>', 'List<int[]> l = a > b ? new ArrayList<>| : c;'],
    ['foo()|;', ';', 'foo();|'],
    ['if (n > 0) { foo(); |}', '}', 'if (n > 0) { foo(); }|'],
  ])('steps over the closer in %j', (before, typed, after) => {
    expect(type(inMethod(before), typed)).toEqual({ handled: true, source: inMethod(after) })
  })

  it.each([
    ['foo(bar(n|);', ')'],
    ['int x = a[b[0|];', ']'],
    ['boolean b = x |> y;', '>'],
    ['boolean b = i < N |> y;', '>'],
    ['Map<Integer, List<String|> m;', '>'],
    ['if (n |) {\n}', '<'],
  ])('leaves %j to plain input', (before, typed) => {
    expect(type(inMethod(before), typed)).toEqual({ handled: false, source: inMethod(before) })
  })

  it.each([
    ['foo("say |");', '(', 'foo("say (|");'],
    ['foo("say |");', "'", 'foo("say \'|");'],
    ['// don|', "'", "// don'|"],
    ['foo("a\\|");', '"', 'foo("a\\"|");'],
  ])('adds no pair inside %j', (before, typed, after) => {
    expect(type(inMethod(before), typed)).toEqual({ handled: true, source: inMethod(after) })
  })

  it('pairs a brace only when its closer is missing', () => {
    expect(type('class A {\n    void m() |\n    }\n}\n', '{'))
      .toEqual({ handled: true, source: 'class A {\n    void m() {|\n    }\n}\n' })
    expect(type(inMethod('if (n > 0) |'), '{').handled).toBe(false)
  })

  it('pairs type arguments and opens a text block', () => {
    expect(type(inMethod('List|'), '<')).toEqual({ handled: true, source: inMethod('List<|>') })
    expect(type(inMethod('if (MAX|)'), '<').handled).toBe(false)
    expect(type(inMethod('String s = ""|;'), '"')).toEqual({ handled: true, source: inMethod('String s = """|""";') })
  })

  it('leaves selections, several characters, and compositions alone', () => {
    const { view } = mutableEditorView(markedState(inMethod('foo(«a»)')))
    const { from, to } = view.state.selection.main
    expect(handleJavaCloserInput(view, from, to, ')')).toBe(false)
    expect(type(inMethod('foo(a|)'), '))').handled).toBe(false)
  })
})

describe('Backspace in an empty pair', () => {
  it.each([
    ['foo(|);', 'foo|;'],
    ['int x = a[|];', 'int x = a|;'],
    ['if (n > 0) {|}', 'if (n > 0) |'],
    ['List<|> xs;', 'List| xs;'],
    ['map.computeIfAbsent(a, k -> new ArrayList<|>);', 'map.computeIfAbsent(a, k -> new ArrayList|);'],
    ['foo((|);', 'foo(|);'],
    ['foo("(|)");', 'foo("|)");'],
  ])('deletes in %j', (before, after) => {
    expect(backspace(inMethod(before))).toEqual({ handled: true, source: inMethod(after) })
  })

  it('leaves other places to plain Backspace', () => {
    expect(backspace(inMethod('foo(a|)')).handled).toBe(false)
  })
})
