import { undo } from '@codemirror/commands'
import { indentOnInput } from '@codemirror/language'
import { describe, expect, it } from 'vitest'
import {
  insertJavaNewline,
  javaReindentOnInput,
  startNewJavaLine,
  startNewJavaLineAbove,
} from '../../../src/editor/editing'
import { mutableEditorView, runEditorCommand } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

const enter = (marked: string): string => markedSource(runEditorCommand(markedState(marked), insertJavaNewline))

describe('Enter in code', () => {
  it.each([
    ['if (n > 0) {|}', 'if (n > 0) {\n    |\n}'],
    ['if (n > 0) {\n    foo();|\n}', 'if (n > 0) {\n    foo();\n    |\n}'],
    ['if (n > 0)|', 'if (n > 0)\n    |'],
    ['foo(|);', 'foo(\n        |\n);'],
    ['foo(a,|)', 'foo(a,\n        |)'],
    ['foo(g("a" + |));', 'foo(g("a" +\n        |));'],
    ['foo(a|);', 'foo(a\n|);'],
    ['foo(a, |b);', 'foo(a,\n        |b);'],
    ['xs.stream()|.toList();', 'xs.stream()\n        |.toList();'],
    ['xs.forEach(x -> {|});', 'xs.forEach(x -> {\n    |\n});'],
    ['int[] b = {|};', 'int[] b = {\n        |\n};'],
    ['int x = 1;|   int y = 2;', 'int x = 1;\n|int y = 2;'],
    ['foo();|\nbar();|', 'foo();\n|\nbar();\n|'],
    ['{|}', '{\n    |\n}'],
    ['foo(a,\n        b);\n{|}', 'foo(a,\n        b);\n{\n    |\n}'],
    ['int[][] a = {\n        {|}\n};', 'int[][] a = {\n        {\n                |\n        }\n};'],
    ['foo(new int[][]{\n        {|}\n});', 'foo(new int[][]{\n        {\n                |\n        }\n});'],
    ['if (n > 0)\n{|}', 'if (n > 0)\n{\n    |\n}'],
    ['if (n > 0) {\n} else\n{|}', 'if (n > 0) {\n} else\n{\n    |\n}'],
  ])('breaks %j', (before, after) => {
    expect(enter(inMethod(before))).toBe(inMethod(after))
  })

  it('leaves the indentation in front of the code that goes down, to type there', () => {
    const lines = (above: string): string => `class A {\n    void m() {\n${above}        |foo();\n    }\n}\n`
    expect(enter(lines(''))).toBe(lines('        \n'))
  })

  it('adds the missing closing brace of a block, and only then', () => {
    expect(enter('class A {\n    void m() {|\n}\n')).toBe('class A {\n    void m() {\n        |\n    }\n}\n')
    expect(enter('class A {\n    void m() {\n        run(() -> {|);\n    }\n}\n'))
      .toBe('class A {\n    void m() {\n        run(() -> {\n            |\n        });\n    }\n}\n')
    expect(enter('class A {\n    void m() {|\n    }\n}\n')).toBe('class A {\n    void m() {\n        |\n    }\n}\n')
  })
})

describe('Enter in strings and comments', () => {
  it.each([
    ['String s = "abc|def";', 'String s = "abc" +\n        "|def";'],
    ['foo("a\\|nb", n);', 'foo("a\\n" +\n        "|b", n);'],
    ['foo("abc|def".length());', 'foo(("abc" +\n        "|def").length());'],
    ['if (n > 0) { // note|}', 'if (n > 0) { // note\n    |\n}'],
    ['run(() -> { // note|});', 'run(() -> { // note\n    |\n});'],
    ['// hello |world', '// hello\n// |world'],
    ['// hello|', '// hello\n|'],
    ['foo(); // hello |world', 'foo(); // hello\n// |world'],
    ['/*\n * abc|\n */', '/*\n * abc\n * |\n */'],
  ])('breaks %j', (before, after) => {
    expect(enter(inMethod(before))).toBe(inMethod(after))
  })

  it('opens a JavaDoc with the tags of its method', () => {
    const method = '    int f(int x, String... names) throws IOException {\n        return 1;\n    }\n}\n'
    expect(enter(`class A {\n    /**|\n${method}`)).toBe([
      'class A {',
      '    /**',
      '     * |',
      '     * @param x',
      '     * @param names',
      '     * @return',
      '     * @throws IOException',
      '     */',
      method,
    ].join('\n'))
  })

  it('continues a JavaDoc', () => {
    expect(enter('/**\n * abc |def */\nclass A {}\n')).toBe('/**\n * abc\n * |def */\nclass A {}\n')
    expect(enter('/** abc| */\nclass A {}\n')).toBe('/** abc\n * |\n */\nclass A {}\n')
  })
})

describe('new line commands', () => {
  it('opens a line below without splitting the current one', () => {
    const state = runEditorCommand(markedState(inMethod('fo|o();\nbar();')), startNewJavaLine)
    expect(markedSource(state)).toBe(inMethod('foo();\n|\nbar();'))
  })

  it('opens a line above', () => {
    expect(markedSource(runEditorCommand(markedState(inMethod('foo();\nba|r();')), startNewJavaLineAbove)))
      .toBe(inMethod('foo();\n|\nbar();'))
    expect(markedSource(runEditorCommand(markedState('class| A {}\n'), startNewJavaLineAbove)))
      .toBe('|\nclass A {}\n')
  })

  it('undoes separately from the typing around it', () => {
    const { view, state } = mutableEditorView(markedState(inMethod('foo|')))
    view.dispatch({ ...view.state.replaceSelection('();'), userEvent: 'input.type' })
    startNewJavaLine(view)
    undo(view)
    expect(markedSource(state())).toBe(inMethod('foo();|'))
  })
})

describe('re-indentation while typing', () => {
  it.each([
    ['if (n > 0)\n    foo();\n    else|', ' ', 'if (n > 0)\n    foo();\nelse |'],
    ['xs.stream()\n|', '.', 'xs.stream()\n        .|'],
  ])('moves the line of %j', (before, typed, after) => {
    const state = markedState(inMethod(before), [indentOnInput(), javaReindentOnInput])
    const next = state.update({ ...state.replaceSelection(typed), userEvent: 'input.type' }).state
    expect(markedSource(next)).toBe(inMethod(after))
  })
})
