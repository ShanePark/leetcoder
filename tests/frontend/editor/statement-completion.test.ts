import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { completeJavaStatement } from '../../../src/editor/statement-completion'
import { mutableEditorView } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

function complete(marked: string, times = 1): string {
  const { view, state } = mutableEditorView(markedState(marked))
  for (let time = 0; time < times; time += 1) completeJavaStatement(view)
  return markedSource(state())
}

describe('complete statement: headers', () => {
  it.each([
    ['if|', 'if (|) {\n}'],
    ['if (n > 0|)', 'if (n > 0) {\n    |\n}'],
    ['if (n > 0) {\n    a();\n} else |', 'if (n > 0) {\n    a();\n} else {\n    |\n}'],
    ['if (n > 0) {\n    a();\n} else if (n < 0|)\nb();', 'if (n > 0) {\n    a();\n} else if (n < 0) {\n    |\n}\nb();'],
    ['if (n > 0)\n    a();\nelse|', 'if (n > 0)\n    a();\nelse {\n    |\n}'],
    ['if (n > 0) a();\nelse if (n < 0|)', 'if (n > 0) a();\nelse if (n < 0) {\n    |\n}'],
    ['for (int i = 0; i < n; i++|)', 'for (int i = 0; i < n; i++) {\n    |\n}'],
    ['for (int x : xs|', 'for (int x : xs) {\n    |\n}'],
    ['while (!queue.isEmpty(|', 'while (!queue.isEmpty()) {\n    |\n}'],
    ['outer: for (int x : xs|)', 'outer: for (int x : xs) {\n    |\n}'],
    ['for (int x : xs)\n    if (x > 0|)', 'for (int x : xs)\n    if (x > 0) {\n        |\n    }'],
    ['do|', 'do {\n    |\n} while ();'],
    ['try|', 'try {\n    |\n}'],
    ['try {\n    a();\n} catch (Exception e|)', 'try {\n    a();\n} catch (Exception e) {\n    |\n}'],
    ['switch (n|)', 'switch (n) {\n    |\n}'],
    ['int r = switch (n)|', 'int r = switch (n) {\n    |\n};'],
    ['switch (n) {\n    case 1|\n}', 'switch (n) {\n    case 1:|\n}'],
    ['switch (n) {\n    case 1 -> a();\n    case 2|\n}', 'switch (n) {\n    case 1 -> a();\n    case 2 ->|\n}'],
    ['xs.forEach(x -> |)', 'xs.forEach(x -> {\n    |\n});'],
  ])('opens the body of %j', (before, after) => {
    expect(complete(inMethod(before))).toBe(inMethod(after))
  })

  it.each([
    ['int f(int x|)', 'int f(int x) {\n        |\n    }'],
    ['A(int x)|', 'A(int x) {\n        |\n    }'],
    ['static class Node|', 'static class Node {\n        |\n    }'],
    ['record P(int x, int y|)', 'record P(int x, int y) {\n        |\n    }'],
    ['abstract int f(int x|)', 'abstract int f(int x);|'],
    ['private final int[] dp = new int[10|]', 'private final int[] dp = new int[10];|'],
  ])('completes the member %j', (before, after) => {
    expect(complete(`class A {\n    ${before}\n}\n`)).toBe(`class A {\n    ${after}\n}\n`)
  })

  it('goes into an existing empty body', () => {
    expect(complete(inMethod('if (n > 0|) {\n\n}'))).toBe(inMethod('if (n > 0) {\n    |\n}'))
  })
})

describe('complete statement: simple statements', () => {
  it.each([
    ['foo("abc|', 'foo("abc");|'],
    ['foo(bar(a[0|', 'foo(bar(a[0]));|'],
    ['int[] b = {1, 2|', 'int[] b = {1, 2};|'],
    ['xs.stream()|\n        .map(x -> x)\n        .toList()', 'xs.stream()\n        .map(x -> x)\n        .toList();|'],
    ['if (n > 0) a();\nelse b(1|)\nc();', 'if (n > 0) a();\nelse b(1);|\nc();'],
    ['foo(a,|\n        b)', 'foo(a,\n        b);|'],
    ['xs.forEach(x -> {\n    foo(x)|\n})', 'xs.forEach(x -> {\n    foo(x);|\n})'],
    ['switch (n) {\n    case 1 -> foo()|\n}', 'switch (n) {\n    case 1 -> foo();|\n}'],
    ['do {\n    a();\n} while (n > 0|)', 'do {\n    a();\n} while (n > 0);|'],
  ])('completes %j', (before, after) => {
    expect(complete(inMethod(before))).toBe(inMethod(after))
  })

  it('completes an import', () => {
    expect(complete('import java.util.List|\n\nclass A {}\n')).toBe('import java.util.List;|\n\nclass A {}\n')
  })

  it('completes an import of a whole package before another one', () => {
    expect(complete('import java.util.*|\n\nimport static java.lang.Math.max;\n\nclass A {}\n'))
      .toBe('import java.util.*;|\n\nimport static java.lang.Math.max;\n\nclass A {}\n')
  })

  it('opens a line below on the second press', () => {
    expect(complete(inMethod('foo(1|)\nbar();'), 2)).toBe(inMethod('foo(1);\n|\nbar();'))
    expect(complete(inMethod('foo(1);| // note'))).toBe(inMethod('foo(1); // note\n|'))
  })

  it('is one undo step apart from what is typed after it', () => {
    const { view, state } = mutableEditorView(markedState(inMethod('if (n > 0|)')))
    completeJavaStatement(view)
    view.dispatch({ ...view.state.replaceSelection('x'), userEvent: 'input.type' })
    undo(view)
    expect(markedSource(state())).toBe(inMethod('if (n > 0) {\n    |\n}'))
    undo(view)
    expect(markedSource(state())).toBe(inMethod('if (n > 0|)'))
  })
})
