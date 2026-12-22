import { history } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { findJavaDebugOutput, removeJavaDebugOutput } from '../../../src/editor/debug-output'
import { applyUndo, javaState, mutableEditorView } from './helpers'

const SOURCE = `class Solution {
    @Test
    public void test() {
        System.out.println("test");
    }

    public String resultingString(String s) {
        StringBuilder sb = new StringBuilder();
        for (char c : s.toCharArray()) {
            System.out.println("c=" + c);
            if (c == 'a') System.err.println(c);
            sb.append(c); java.lang.System.out.printf("%s%n", sb);
            Runnable r = () -> System.out.println(c);
            // System.out.println("commented");
            out.println(c);
        }
        return sb.toString();
    }

    public static void main(String[] args) {
        System.out.println(new Solution().resultingString("ab"));
    }
}
`

function texts(source: string): string[] {
  const state = javaState(source)
  return findJavaDebugOutput(state).map((output) => state.sliceDoc(output.from, output.to))
}

describe('debug output detection', () => {
  it('finds System.out and System.err statements in solution code only', () => {
    expect(texts(SOURCE)).toEqual([
      'System.out.println("c=" + c);',
      'System.err.println(c);',
      'java.lang.System.out.printf("%s%n", sb);',
    ])
  })

  it('finds output in constructors and switch groups', () => {
    expect(texts('class A { A() { System.out.println(); } void f(int x) { switch (x) { case 1: System.err.print(x); break; } } }'))
      .toEqual(['System.out.println();', 'System.err.print(x);'])
  })

  it.each([
    ['a stack trace', 'try { work(); } catch (Exception e) { e.printStackTrace(); }', ['e.printStackTrace();']],
    ['a method reference', 'list.forEach(System.out::println);', ['list.forEach(System.out::println);']],
    ['a printing lambda', 'map.forEach((k, v) -> System.out.println(k + v));', ['map.forEach((k, v) -> System.out.println(k + v));']],
    ['a printing lambda body', 'list.forEach(x -> { System.out.print(x); System.out.println(); });', ['list.forEach(x -> { System.out.print(x); System.out.println(); });']],
    ['a print beside other code in a lambda', 'list.forEach(x -> { sum += x; System.out.println(x); });', ['System.out.println(x);']],
    ['a print in an anonymous class', 'run(new Runnable() { public void run() { System.out.println(1); } });', ['System.out.println(1);']],
    ['a lambda that works', 'list.forEach(x -> visit(x));', []],
    ['a declaration beside the print', 'list.forEach(x -> { int y = visit(x); System.out.println(y); });', ['System.out.println(y);']],
    ['a method named like it', 'printStackTrace(); this.out.println(1); log.out::println;', []],
  ])('finds %s', (_name, statement, expected) => {
    expect(texts(`class A { void f() { ${statement} } }`)).toEqual(expected)
  })
})

function debugEditor(source: string): ReturnType<typeof mutableEditorView> {
  return mutableEditorView(javaState(source).update({ effects: StateEffect.appendConfig.of(history()) }).state)
}

describe('debug output deletion', () => {
  it('deletes only the chosen statement on a shared line and restores it with one undo', () => {
    const source = 'class A { void f() { System.out.println(1); System.err.println(2); work(); } }'
    const editor = debugEditor(source)
    const [, second] = findJavaDebugOutput(editor.state())
    removeJavaDebugOutput(editor.view, second)
    expect(editor.state().doc.toString()).toBe(source.replace('System.err.println(2); ', ''))
    const undone = applyUndo(editor.state())
    expect(undone.state.doc.toString()).toBe(source)
    expect(undone.state.selection.main.head).toBe(second.to)
  })

  it('removes whole standalone lines and retains comments and neighboring code', () => {
    const source = `class A {
    void f() {
        System.out.println(
            1); System.err.println(2);
        System.err.println(3); // keep this note
        work(); System.out.println(4);
    }
}`
    const editor = debugEditor(source)
    removeJavaDebugOutput(editor.view)
    expect(editor.state().doc.toString()).toBe(`class A {
    void f() {
        // keep this note
        work();
    }
}`)
    expect(applyUndo(editor.state()).state.doc.toString()).toBe(source)
  })

  it.each([
    ['two blank lines', ['a();', '', 'PRINT', '', 'b();'], ['a();', '', 'b();']],
    ['blank lines around neighbouring prints', ['a();', '', 'PRINT', '', 'PRINT', 'PRINT', '', 'b();'], ['a();', '', 'b();']],
    ['a blank line at the start', ['PRINT', '', 'a();'], ['a();']],
    ['a blank line at the end', ['a();', '', 'PRINT'], ['a();']],
    ['prints with a blank line between them at the end', ['a();', 'PRINT', '', 'PRINT'], ['a();']],
    ['no blank line that still separates', ['a();', 'PRINT', '', 'b();'], ['a();', '', 'b();']],
  ])('leaves %s neatly', (_name, lines, expected) => {
    const body = (statements: string[]) => `class A {\n    void f() {\n${statements
      .map((line) => line && `        ${line.replace('PRINT', 'System.out.println(1);')}`).join('\n')}\n    }\n}`
    const editor = debugEditor(body(lines))
    removeJavaDebugOutput(editor.view)
    expect(editor.state().doc.toString()).toBe(body(expected))
    expect(applyUndo(editor.state()).state.doc.toString()).toBe(body(lines))
  })

  it('removes all solution output in one undo step while preserving harnesses and required bodies', () => {
    const editor = debugEditor(SOURCE)
    editor.view.dispatch({ changes: { from: 0, insert: '// Earlier edit\n' }, userEvent: 'input.type' })
    const before = editor.state().doc.toString()
    const [, clicked] = findJavaDebugOutput(editor.state())

    removeJavaDebugOutput(editor.view, undefined, clicked.to)
    expect(editor.state().doc.toString()).toBe(before
      .replace('            System.out.println("c=" + c);\n', '')
      .replace('if (c == \'a\') System.err.println(c);', 'if (c == \'a\') {}')
      .replace(' java.lang.System.out.printf("%s%n", sb);', ''))

    const undone = applyUndo(editor.state())
    expect(undone.state.doc.toString()).toBe(before)
    expect(undone.state.selection.main.head).toBe(clicked.to)
    expect(applyUndo(undone.state).state.doc.toString()).toBe(SOURCE)
  })
})
