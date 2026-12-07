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
