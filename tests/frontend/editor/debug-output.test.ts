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

  it.each([
    ['System.out.println(++x);'],
    ['System.out.println(x = 1);'],
    ['System.out.println("next " + q.poll());'],
    ['System.out.println(it.next());'],
    ['System.out.println(count());'],
    ['System.out.println(Unknown.call(x));'],
    ['q.forEach(y -> System.out.println(it.next() + y));'],
  ])('keeps %s, which changes something', (print) => {
    const source = `import java.util.*;\nclass A {\n    int n;\n    int count() { return n++; }\n    void f(int x, Queue<Integer> q, Iterator<Integer> it) {\n        ${print}\n        System.out.println(x);\n    }\n}`
    const editor = debugEditor(source)
    removeJavaDebugOutput(editor.view, findJavaDebugOutput(editor.state())[0])
    expect(editor.state().doc.toString()).toBe(source)
    removeJavaDebugOutput(editor.view)
    expect(editor.state().doc.toString()).toBe(source.replace('        System.out.println(x);\n', ''))
  })

  it.each([
    ['System.out.println(Arrays.toString(a) + q.peek() + q.size() + String.format("%d", a[0]));'],
    ['System.out.println(q.stream().map(y -> y + 1).toList());'],
    ['System.out.println(q.iterator().next());'],
    ['System.out.println(new StringBuilder("ab").reverse());'],
    ['System.out.println(System.nanoTime() + Math.random());'],
    ['System.out.println(twice(1));'],
    ['q.stream().sorted().forEach(System.out::println);'],
    ['try { f(a, q); } catch (Exception e) { e.printStackTrace(); }'],
  ])('deletes %s, which only looks', (print) => {
    const source = `import java.util.*;\nclass A {\n    int twice(int n) { return 2 * n; }\n    void f(int[] a, Queue<Integer> q) {\n        ${print}\n    }\n}`
    const editor = debugEditor(source)
    removeJavaDebugOutput(editor.view)
    expect(findJavaDebugOutput(editor.state())).toEqual([])
  })

  it.each([
    ['some stay', ['1', 'q.poll()', 'n++'], ['2 debug statements were kept because they may also change something.']],
    ['one stays', ['1', 'q.poll()'], ['1 debug statement was kept because it may also change something.']],
    ['nothing can go', ['q.poll()'], ['1 debug statement was kept because it may also change something.']],
    ['everything goes', ['1', 'q.peek()'], []],
    ['there is nothing to delete', [], []],
  ])('says why statements are kept when %s', (_name, printed, expected) => {
    const editor = debugEditor(`import java.util.*;\nclass A {\n    void f(int n, Queue<Integer> q) {\n${printed
      .map((value) => `        System.out.println(${value});\n`).join('')}    }\n}`)
    const messages: string[] = []
    removeJavaDebugOutput(editor.view, undefined, undefined, (message) => messages.push(message))
    expect(messages).toEqual(expected)
  })

  it('says why the chosen statement is kept', () => {
    const editor = debugEditor('class A { void f(int n) { System.out.println(n++); System.out.println(n--); System.out.println(n); } }')
    const [first, , last] = findJavaDebugOutput(editor.state())
    const messages: string[] = []
    const onError = (message: string): void => { messages.push(message) }
    removeJavaDebugOutput(editor.view, last, last.to, onError)
    expect(messages).toEqual([])
    removeJavaDebugOutput(editor.view, first, first.to, onError)
    expect(messages).toEqual(['1 debug statement was kept because it may also change something.'])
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
