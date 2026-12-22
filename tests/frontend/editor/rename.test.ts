import { describe, expect, it } from 'vitest'
import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { EditorState, StateEffect } from '@codemirror/state'

import {
  planJavaMethodRename,
  renameJavaMethod,
} from '../../../src/editor'
import {
  canRenameJavaSymbol,
  finishJavaRename,
  isJavaRenameActive,
  javaRenameExtension,
  renameJavaSymbol,
} from '../../../src/editor/rename'
import { javaState, mutableEditorView } from './helpers'

describe('Java method rename', () => {
  it('selects the declaration and unqualified or this-qualified calls in its class', () => {
    const source = `class Solution {
    int solve(int value) {
        return helper(value) + this.helper(value);
    }
    int helper(int value) {
        return value;
    }
}`
    const declaration = source.indexOf('helper(int')
    const result = planJavaMethodRename(source, declaration + 2)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('helper(value)'), to: source.indexOf('helper(value)') + 'helper'.length },
        { from: source.indexOf('this.helper(value)') + 'this.'.length, to: source.indexOf('this.helper(value)') + 'this.'.length + 'helper'.length },
        { from: declaration, to: declaration + 'helper'.length },
      ].sort((left, right) => left.from - right.from),
    })
  })

  it('renames only the overload selected by an unambiguous argument count', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int helper(int value) { return value; }
    int solve() { return helper(); }
}`
    const call = source.lastIndexOf('helper()')
    const result = planJavaMethodRename(source, call + 2)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('helper()'), to: source.indexOf('helper()') + 'helper'.length },
        { from: call, to: call + 'helper'.length },
      ],
    })
  })

  it('rejects ambiguous overload calls instead of partially renaming them', () => {
    const source = `class Solution {
    int helper(int value) { return value; }
    int helper(String value) { return value.length(); }
    int solve() { return helper(value); }
}`
    const call = source.lastIndexOf('helper(value)')
    const result = planJavaMethodRename(source, call + 2)

    expect(result).toEqual({
      reason: 'The method call is ambiguous; rename was cancelled.',
    })
  })

  it('ignores comments and other classes, and rejects unknown receivers', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() {
        String text = "helper()";
        // helper()
        return helper() + this.helper() + other.helper();
    }
}
class Other {
    int helper() { return 2; }
    int use() { return helper(); }
}`
    const declaration = source.indexOf('helper()')
    const result = planJavaMethodRename(source, declaration + 2)

    expect(result).toEqual({
      reason: 'Could not resolve every method call safely.',
    })
    expect(planJavaMethodRename(source, source.indexOf('other.helper') + 'other.'.length + 2))
      .toEqual({ reason: 'Could not resolve every method call safely.' })
  })

  it('publishes the complete syntax tree before resolving calls after the initial viewport', () => {
    const filler = Array.from({ length: 220 }, (_, index) => `    int filler${index}() { return ${index}; }`).join('\n')
    const source = `class Solution {
    int helper() { return 1; }
${filler}
    int solve() { return helper(); }
}`
    const declaration = source.indexOf('helper()')
    const call = source.lastIndexOf('helper()')

    expect(source.length).toBeGreaterThan(3000)
    expect(planJavaMethodRename(source, declaration + 2)).toEqual({
      name: 'helper',
      ranges: [
        { from: declaration, to: declaration + 'helper'.length },
        { from: call, to: call + 'helper'.length },
      ],
    })
  })

  it('turns a successful rename into linked editor selections', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() { return helper(); }
}`
    const call = source.lastIndexOf('helper()')
    const harness = mutableEditorView(
      javaState(source, true).update({ selection: { anchor: call + 2 } }).state,
    )

    expect(renameJavaMethod(harness.view)).toBe(true)
    expect(harness.state().selection.ranges.map((range) => harness.state().sliceDoc(range.from, range.to)))
      .toEqual(['helper', 'helper'])
  })

  it('keeps the invocation as the main linked selection', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() { return helper(); }
}`
    const call = source.lastIndexOf('helper()')
    const harness = mutableEditorView(
      javaState(source, true).update({ selection: { anchor: call + 2 } }).state,
    )

    renameJavaMethod(harness.view)

    expect(harness.state().selection.main.from).toBe(call)
    expect(harness.state().selection.main.to).toBe(call + 'helper'.length)
  })

  it('renames dollar-sign method identifiers and method references', () => {
    const source = `class Solution {
    static int $helper() { return 1; }
    int solve() { return $helper() + Solution.$helper() + new Solution().$helper(); }
    java.util.function.IntSupplier ref() { return this::$helper; }
}`
    const declaration = source.indexOf('$helper()')
    const result = planJavaMethodRename(source, declaration + 2)

    expect(result).toEqual({
      name: '$helper',
      ranges: [
        { from: source.indexOf('$helper()'), to: source.indexOf('$helper()') + '$helper'.length },
        { from: source.indexOf('Solution.$helper') + 'Solution.'.length, to: source.indexOf('Solution.$helper') + 'Solution.'.length + '$helper'.length },
        { from: source.indexOf('new Solution().$helper') + 'new Solution().'.length, to: source.indexOf('new Solution().$helper') + 'new Solution().'.length + '$helper'.length },
        { from: source.indexOf('return $helper') + 'return '.length, to: source.indexOf('return $helper') + 'return '.length + '$helper'.length },
        { from: source.indexOf('this::$helper') + 'this::'.length, to: source.indexOf('this::$helper') + 'this::'.length + '$helper'.length },
      ].sort((left, right) => left.from - right.from),
    })
  })

  it('keeps anonymous-class methods separate from the enclosing class', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() {
        Runnable task = new Runnable() {
            public void helper() { }
            public void run() { helper(); }
        };
        return helper();
    }
}`
    const declaration = source.indexOf('int helper')
    const result = planJavaMethodRename(source, declaration + 4)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('int helper') + 'int '.length, to: source.indexOf('int helper') + 'int '.length + 'helper'.length },
        { from: source.lastIndexOf('return helper') + 'return '.length, to: source.lastIndexOf('return helper') + 'return '.length + 'helper'.length },
      ],
    })
  })

  it('rejects a nested unqualified call that could refer to the outer method', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() {
        Runnable task = new Runnable() {
            public void run() { helper(); }
        };
        return helper();
    }
}`
    const declaration = source.indexOf('int helper') + 'int '.length

    expect(planJavaMethodRename(source, declaration + 2)).toEqual({
      reason: 'Could not resolve every method call safely.',
    })
  })

  it('updates a known static call from a sibling class', () => {
    const source = `class Solution {
    static int helper() { return 1; }
}
class Other {
    int solve() { return Solution.helper(); }
}`
    const declaration = source.indexOf('helper()')
    const result = planJavaMethodRename(source, declaration + 2)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: declaration, to: declaration + 'helper'.length },
        { from: source.lastIndexOf('Solution.helper') + 'Solution.'.length, to: source.lastIndexOf('Solution.helper') + 'Solution.'.length + 'helper'.length },
      ],
    })
  })

  it('starts a static rename from a class-name call in a sibling class', () => {
    const source = `class Solution {
    static int helper() { return 1; }
}
class Other {
    int solve() { return Solution.helper(); }
}`
    const call = source.lastIndexOf('helper')

    expect(planJavaMethodRename(source, call + 2)).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('helper()'), to: source.indexOf('helper()') + 'helper'.length },
        { from: call, to: call + 'helper'.length },
      ],
    })
  })

  it('links calls through receivers typed as the same-file class', () => {
    const source = `class Cashier {
    int getBill() { return 1; }
    boolean same(Cashier o) { return o.getBill() == getBill(); }
}
class Main {
    Cashier field = new Cashier();
    int run() {
        Cashier cashier = new Cashier();
        var c = new Cashier();
        java.util.function.IntSupplier supplier = cashier::getBill;
        return cashier.getBill() + c.getBill() + new Cashier().getBill() + this.field.getBill() + supplier.getAsInt();
    }
}`
    const uses = [
      'getBill() {',
      'o.getBill',
      '== getBill',
      'cashier::getBill',
      'cashier.getBill',
      'c.getBill',
      'new Cashier().getBill',
      'this.field.getBill',
    ].map((marker) => {
      const from = source.indexOf(marker) + marker.indexOf('getBill')
      return { from, to: from + 'getBill'.length }
    }).sort((left, right) => left.from - right.from)

    for (const marker of ['getBill() {', 'cashier.getBill', 'c.getBill', 'new Cashier().getBill', 'o.getBill', 'cashier::getBill']) {
      const position = source.indexOf(marker) + marker.indexOf('getBill') + 2
      expect(planJavaMethodRename(source, position)).toEqual({ name: 'getBill', ranges: uses })
    }
  })

  it('leaves a same-named method of an unrelated same-file class alone', () => {
    const source = `class Cashier {
    int getBill() { return 1; }
}
class Other {
    int getBill() { return 2; }
}
class Main {
    int run(Cashier cashier, Other other) { return cashier.getBill() + other.getBill(); }
}`
    const declaration = source.indexOf('getBill')
    const call = source.indexOf('cashier.getBill') + 'cashier.'.length

    expect(planJavaMethodRename(source, declaration + 2)).toEqual({
      name: 'getBill',
      ranges: [
        { from: declaration, to: declaration + 'getBill'.length },
        { from: call, to: call + 'getBill'.length },
      ],
    })
    const other = source.indexOf('other.getBill') + 'other.'.length
    expect(planJavaMethodRename(source, other + 2)).toEqual({
      name: 'getBill',
      ranges: [
        { from: source.indexOf('getBill', declaration + 1), to: source.indexOf('getBill', declaration + 1) + 'getBill'.length },
        { from: other, to: other + 'getBill'.length },
      ],
    })
  })

  it('rejects receivers typed as library types, call results or same-file subclasses', () => {
    for (const receiver of ['object', 'list.get(0)', 'make()', 'child', '((Cashier) object)']) {
      const source = `class Cashier {
    int getBill() { return 1; }
}
class Child extends Cashier { }
class Main {
    Cashier make() { return new Cashier(); }
    int run(Object object, java.util.List<Cashier> list, Child child) { return ${receiver}.getBill(); }
}`
      expect(planJavaMethodRename(source, source.indexOf('getBill') + 2)).toEqual({
        reason: 'Could not resolve every method call safely.',
      })
      expect(planJavaMethodRename(source, source.lastIndexOf('getBill') + 2)).toEqual({
        reason: 'Could not resolve every method call safely.',
      })
    }
  })

  it('rejects a method rename that a record declaration could affect', () => {
    const source = `class Solution {
    record Point(int x, int y) {}
    int x() { return 1; }
    int f(Point p) { return p.x() + x(); }
}`
    for (const position of [source.indexOf('int x()') + 5, source.lastIndexOf('x()') + 1, source.indexOf('p.x') + 3]) {
      expect(planJavaMethodRename(source, position)).toEqual({
        reason: 'Could not resolve every method call safely.',
      })
    }
  })

  it('renames a method unrelated to a record declared in the same file', () => {
    const source = `record P(int x) {} class S { int g(){ return 1; } int f(){ return g(); } }`
    const declaration = source.indexOf('g()')
    const call = source.lastIndexOf('g()')

    expect(planJavaMethodRename(source, declaration)).toEqual({
      name: 'g',
      ranges: [
        { from: declaration, to: declaration + 1 },
        { from: call, to: call + 1 },
      ],
    })
  })

  it('rejects a method rename that same-file inheritance could leave behind', () => {
    const unsafe = { reason: 'Could not resolve every method call safely.' }
    const cases: [string, string[]][] = [
      [`class A { int m(){return 1;} } class B extends A { int f(){ return m(); } }`, ['m(){', 'm();']],
      [`class A { int m(){return 1;} } class B extends A { int f(){ return this.m(); } }`, ['m(){', 'm();']],
      [`class A { int m(){return 1;} } class B extends A { int f(){ return super.m(); } }`, ['m(){', 'm();']],
      [`class A { int m(){return 1;} } class B extends A { int m(){ return 2; } int f(){ return m(); } }`, ['m(){r', 'm(){ ', 'm();']],
      [`class A { int m(){return 1;} } class C extends A { } class B extends C { int m(){ return 2; } }`, ['m(){r', 'm(){ ']],
      [`interface I { int bill(); } class C implements I { public int bill(){ return 1; } }`, ['bill();', 'bill(){']],
      [`class A { int m(){ return 1; } A g(){ return new A(){ int m(){ return 2; } }; } }`, ['m(){ return 1', 'm(){ return 2']],
      [`enum E { X { int m(){ return 2; } }; int m(){ return 1; } }`, ['m(){ return 1', 'm(){ return 2']],
    ]
    for (const [source, markers] of cases) {
      for (const marker of markers) {
        expect(planJavaMethodRename(source, source.indexOf(marker))).toEqual(unsafe)
      }
    }
  })

  it('keeps an enum method apart from a same-named method of the enclosing class', () => {
    const source = `class S { enum E { A; int size(){ return 1; } int f(){ return size(); } } int size(){ return 2; } int g(){ return size(); } }`
    const outer = source.indexOf('size(){ return 2')
    const outerCall = source.lastIndexOf('size()')

    expect(planJavaMethodRename(source, outer)).toEqual({
      name: 'size',
      ranges: [
        { from: outer, to: outer + 'size'.length },
        { from: outerCall, to: outerCall + 'size'.length },
      ],
    })
  })

  it('rejects an unresolved receiver in another class instead of partially renaming', () => {
    const source = `class Solution {
    static int helper() { return 1; }
}
class Other {
    int solve() { return object.helper(); }
}`
    const declaration = source.indexOf('helper()')

    expect(planJavaMethodRename(source, declaration + 2)).toEqual({
      reason: 'Could not resolve every method call safely.',
    })
  })

  it('uses syntax-tree argument boundaries for varargs, generics, and comparisons', () => {
    const source = `class Solution {
    static int helper(int... values) { return values.length; }
    int solve() {
        return helper(foo(1, 2), new java.util.ArrayList<String>(), left < right ? left : right);
    }
}`
    const declaration = source.indexOf('helper(int')
    const result = planJavaMethodRename(source, declaration + 2)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('helper(int'), to: source.indexOf('helper(int') + 'helper'.length },
        { from: source.indexOf('return helper') + 'return '.length, to: source.indexOf('return helper') + 'return '.length + 'helper'.length },
      ],
    })
  })

  it('refuses a declaration rename when an overload call has the same arity', () => {
    const source = `class Solution {
    int helper(int value) { return value; }
    int helper(String value) { return value.length(); }
    int solve() { return helper(value); }
}`
    const declaration = source.indexOf('helper(int')

    expect(planJavaMethodRename(source, declaration + 2)).toEqual({
      reason: 'The method call is ambiguous; rename was cancelled.',
    })
  })

  it('replaces linked selections as one edit and lets undo restore the source', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() { return helper(); }
}`
    const call = source.lastIndexOf('helper()')
    const initial = EditorState.create({
      doc: source,
      extensions: [java(), history(), EditorState.allowMultipleSelections.of(true)],
    })
    const harness = mutableEditorView(initial.update({ selection: { anchor: call + 2 } }).state)

    renameJavaMethod(harness.view)
    const replacement = harness.state().replaceSelection('renamed')
    harness.view.dispatch(replacement)

    expect(harness.state().doc.toString()).toContain('renamed()')
    expect(harness.state().doc.toString()).not.toContain('helper()')
    expect(undo(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
  })
})

describe('rename availability', () => {
  const source = 'class Solution { int solve(int value) { return value + Math.abs(1); } }'

  it.each([
    ['a method', 'solve', true],
    ['a variable', 'value +', true],
    ['a library call', 'abs', false],
    ['a keyword', 'return', false],
  ])('reports whether %s can be renamed', (_label, text, expected) => {
    const state = EditorState.create({
      doc: source,
      selection: { anchor: source.indexOf(text) + 1 },
      extensions: [java()],
    })
    expect(canRenameJavaSymbol(state)).toBe(expected)
  })
})

describe('rename session', () => {
  const source = `class Solution {
    int[] fill(int y1, int j) {
        return new int[] { y1, j };
    }
}`

  function startRename(): ReturnType<typeof mutableEditorView> {
    const state = javaState(source, true).update({
      effects: StateEffect.appendConfig.of(javaRenameExtension),
      selection: { anchor: source.indexOf('int j') + 'int j'.length },
    }).state
    const harness = mutableEditorView(state)
    expect(renameJavaSymbol(harness.view)).toBe(true)
    return harness
  }

  it('stays active while the new name is typed into every linked name', () => {
    const harness = startRename()
    expect(isJavaRenameActive(harness.state())).toBe(true)

    harness.view.dispatch(harness.state().replaceSelection('x'))
    harness.view.dispatch(harness.state().replaceSelection('1'))

    expect(harness.state().doc.toString()).toContain('int x1) {')
    expect(harness.state().doc.toString()).toContain('{ y1, x1 }')
    expect(isJavaRenameActive(harness.state())).toBe(true)
  })

  it('accepts the new name and leaves one cursor', () => {
    const harness = startRename()
    harness.view.dispatch(harness.state().replaceSelection('x1'))

    expect(finishJavaRename(harness.view)).toBe(true)

    const renamed = harness.state().doc.toString()
    expect(renamed).toBe(source.replace('int j)', 'int x1)').replace('y1, j', 'y1, x1'))
    expect(harness.state().selection.ranges).toHaveLength(1)
    expect(harness.state().selection.main.head).toBe(renamed.indexOf('int x1') + 'int x1'.length)
    expect(isJavaRenameActive(harness.state())).toBe(false)
    expect(finishJavaRename(harness.view)).toBe(false)
  })

  it('ends when a cursor leaves the linked names', () => {
    const harness = startRename()
    harness.view.dispatch({ selection: { anchor: 0 } })

    expect(isJavaRenameActive(harness.state())).toBe(false)
  })
})
