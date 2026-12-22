import { insertNewlineAndIndent } from '@codemirror/commands'
import { ensureSyntaxTree, indentRange, indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { javaIndentation } from '../../../src/editor/java-indent'
import { java } from '../../../src/java-language'
import { runEditorCommand } from './helpers'

function indentState(source: string): EditorState {
  const cursor = source.indexOf('|')
  const state = EditorState.create({
    doc: source.replace('|', ''),
    selection: EditorSelection.cursor(Math.max(0, cursor)),
    extensions: [java(), indentUnit.of('    '), EditorState.tabSize.of(4), javaIndentation],
  })
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull()
  return state.update({}).state
}

/** Press Enter at `|` and mark the cursor again. */
function enter(source: string): string {
  const state = runEditorCommand(indentState(source), insertNewlineAndIndent)
  const cursor = state.selection.main.head
  return `${state.sliceDoc(0, cursor)}|${state.sliceDoc(cursor)}`
}

function inMethod(...lines: string[]): string {
  return ['class A {', '    void f() {', ...lines.map((line) => line && `        ${line}`), '    }', '}'].join('\n')
}

function reindent(source: string): string {
  const state = indentState(source)
  return state.update({ changes: indentRange(state, 0, state.doc.length) }).state.doc.toString()
}

describe('Java indentation on Enter', () => {
  it.each([
    ['a class body', 'class A {|}', 'class A {\n    |\n}'],
    ['a finished statement', inMethod('int a = 1;|'), inMethod('int a = 1;', '|')],
    ['a block', inMethod('if (a) {|}'), inMethod('if (a) {', '    |', '}')],
    ['a condition without a block', inMethod('if (a)|'), inMethod('if (a)', '    |')],
    ['a loop header', inMethod('for (int i = 0; i < 3; i++)|'), inMethod('for (int i = 0; i < 3; i++)', '    |')],
    ['else', inMethod('if (a) b();', 'else|'), inMethod('if (a) b();', 'else', '    |')],
    ['the statement of a condition', inMethod('if (a)', '    b();|'), inMethod('if (a)', '    b();', '|')],
    ['the end of a do loop', inMethod('do {', '    a();', '} while (b);|'), inMethod('do {', '    a();', '} while (b);', '|')],
    ['an annotation', 'class A {\n    @Test|\n    void f() {\n    }\n}', 'class A {\n    @Test\n    |\n    void f() {\n    }\n}'],
    ['a comment above a statement', inMethod('a(); // note|', 'b();'), inMethod('a(); // note', '|', 'b();')],
  ])('indents after %s', (_name, source, expected) => {
    expect(enter(source)).toBe(expected)
  })

  it.each([
    ['an assignment', inMethod('int a =|'), inMethod('int a =', '        |')],
    ['an operator', inMethod('int a = b +|;'), inMethod('int a = b +', '        |;')],
    ['a call before its dot', inMethod('list.stream()|.map(a);'), inMethod('list.stream()', '        |.map(a);')],
    ['a call that has no semicolon yet', inMethod('list.stream()|'), inMethod('list.stream()', '        |')],
    ['an argument', inMethod('foo(1,| 2);'), inMethod('foo(1,', '        |2);')],
    ['an array brace', inMethod('int[][] a = {|};'), inMethod('int[][] a = {', '        |', '};')],
    ['a return keyword', inMethod('return a|'), inMethod('return a', '        |')],
  ])('uses the continuation indent after %s', (_name, source, expected) => {
    expect(enter(source)).toBe(expected)
  })

  it('continues at the indentation of the previous continuation line', () => {
    expect(enter(inMethod('list.stream()', '    .map(a)|', '    .toList();')))
      .toBe(inMethod('list.stream()', '    .map(a)', '    |', '    .toList();'))
    expect(enter(inMethod('foo(1,', '  2,| 3);'))).toBe(inMethod('foo(1,', '  2,', '  |3);'))
    expect(enter(inMethod('int a = b', '  + c|', '  + d;'))).toBe(inMethod('int a = b', '  + c', '  |', '  + d;'))
  })

  it('indents a lambda body from the line that opens it', () => {
    expect(enter(inMethod('list.stream()', '        .map(a -> {|});')))
      .toBe(inMethod('list.stream()', '        .map(a -> {', '            |', '        });'))
  })

  it('aligns parameters, loop parts, and resources with the first one', () => {
    expect(enter('class A {\n    void f(int a,| int b) {\n    }\n}'))
      .toBe('class A {\n    void f(int a,\n           |int b) {\n    }\n}')
    expect(enter(inMethod('for (int i = 0;| i < 3; i++) {', '}')))
      .toBe(inMethod('for (int i = 0;', '     |i < 3; i++) {', '}'))
  })

  it('separates case labels from their statements', () => {
    expect(enter(inMethod('switch (a) {|}'))).toBe(inMethod('switch (a) {', '    |', '}'))
    expect(enter(inMethod('switch (a) {', '    case 1:|', '}')))
      .toBe(inMethod('switch (a) {', '    case 1:', '        |', '}'))
    expect(enter(inMethod('switch (a) {', '    case 1:', '        b();|', '}')))
      .toBe(inMethod('switch (a) {', '    case 1:', '        b();', '        |', '}'))
  })

  it('indents enum constants and the members after them', () => {
    expect(enter('enum A {|}')).toBe('enum A {\n    |\n}')
    expect(enter('enum A {\n    B, C;|\n}')).toBe('enum A {\n    B, C;\n    |\n}')
    expect(enter('enum A {\n    B, C;\n\n    int d;|\n}')).toBe('enum A {\n    B, C;\n\n    int d;\n    |\n}')
  })

  it('keeps the indentation of the line inside comments and text blocks', () => {
    expect(enter(inMethod('/*', '      note|', ' */'))).toBe(inMethod('/*', '      note', '      |', ' */'))
    expect(enter(inMethod('String a = """', '    one|', '    """;')))
      .toBe(inMethod('String a = """', '    one', '    |', '    """;'))
  })
})

describe('Java indentation of existing lines', () => {
  it('leaves code in the standard layout alone', () => {
    const source = [
      '@Deprecated',
      'class A {',
      '    int[][] rows = {',
      '            {1, 2},',
      '            {3, 4}',
      '    };',
      '',
      '    @Override',
      '    int f(int a,',
      '          int b) {',
      '        switch (a) {',
      '            case 1: {',
      '                b();',
      '            }',
      '            default:',
      '                break;',
      '        }',
      '        if (a > 0',
      '                && b > 0) {',
      '            return a;',
      '        } else if (b > 0)',
      '            return b;',
      '        return list.stream()',
      '                .map(x -> {',
      '                    return x;',
      '                })',
      '                .collect(joining(',
      '                        ","));',
      '    }',
      '}',
    ].join('\n')
    expect(reindent(source)).toBe(source)
  })

  it('moves the lines of a construct together with the line that opens it', () => {
    expect(reindent('class A {\n  void f() {\n      a(b,\n          c);\n  }\n}'))
      .toBe('class A {\n    void f() {\n        a(b,\n                c);\n    }\n}')
  })

  it('returns a closing brace to its block after an unfinished statement', () => {
    expect(reindent('class A {\n    void f() {\n        a()\n            }\n}'))
      .toBe('class A {\n    void f() {\n        a()\n    }\n}')
  })
})
