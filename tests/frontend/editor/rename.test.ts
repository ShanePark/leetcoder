import { describe, expect, it } from 'vitest'
import { java } from '../../../src/java-language'
import { EditorState, StateEffect } from '@codemirror/state'

import {
  canRenameJavaSymbol,
  isJavaRenameActive,
  javaRenameExtension,
  planJavaRename,
  renameJavaSymbol,
  type JavaRenameFailure,
} from '../../../src/editor/rename'
import { javaRenameRanges } from '../../../src/editor/rename-session'
import { javaState, mutableEditorView } from './helpers'

function planned(source: string, position: number): { name: string, ranges: { from: number, to: number }[] } | JavaRenameFailure {
  const plan = planJavaRename(javaState(source), position)
  return 'reason' in plan ? plan : { name: plan.name, ranges: plan.ranges }
}

function renamed(source: string, position: number): string {
  const plan = planned(source, position)
  if ('reason' in plan) throw new Error(plan.reason)
  return plan.ranges.reduceRight((text, { from, to }) => `${text.slice(0, from)}renamed${text.slice(to)}`, source)
}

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
    const result = planned(source, declaration + 2)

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
    const result = planned(source, call + 2)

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
    const result = planned(source, call + 2)

    expect(result).toEqual({ reason: "Could not find out what 'helper' stands for." })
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
    const result = planned(source, declaration + 2)

    expect(result).toEqual({ reason: "Could not find out whether 'helper' in line 6 is the same." })
    expect(planned(source, source.indexOf('other.helper') + 'other.'.length + 2))
      .toEqual({ reason: "Could not find out what 'helper' stands for." })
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
    expect(planned(source, declaration + 2)).toEqual({
      name: 'helper',
      ranges: [
        { from: declaration, to: declaration + 'helper'.length },
        { from: call, to: call + 'helper'.length },
      ],
    })
  })

  it('starts typing over the call at the cursor and links the declaration', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() { return helper(); }
}`
    const call = source.lastIndexOf('helper()')
    const harness = mutableEditorView(
      javaState(source).update({
        effects: StateEffect.appendConfig.of(javaRenameExtension),
        selection: { anchor: call + 2 },
      }).state,
    )

    expect(renameJavaSymbol(harness.view)).toBe(true)

    const { ranges } = harness.state().selection
    expect(ranges.map(({ from, to }) => [from, to])).toEqual([[call, call + 'helper'.length]])
    expect(javaRenameRanges(harness.state())?.map(({ from }) => from)).toEqual([source.indexOf('helper()'), call])
  })

  it('renames dollar-sign method identifiers and method references', () => {
    const source = `class Solution {
    static int $helper() { return 1; }
    int solve() { return $helper() + Solution.$helper() + new Solution().$helper(); }
    java.util.function.IntSupplier ref() { return this::$helper; }
}`
    const declaration = source.indexOf('$helper()')
    const result = planned(source, declaration + 2)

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
    const result = planned(source, declaration + 4)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('int helper') + 'int '.length, to: source.indexOf('int helper') + 'int '.length + 'helper'.length },
        { from: source.lastIndexOf('return helper') + 'return '.length, to: source.lastIndexOf('return helper') + 'return '.length + 'helper'.length },
      ],
    })
  })

  it('links a call in an anonymous class to the method around it', () => {
    const source = `class Solution {
    int helper() { return 1; }
    int solve() {
        Runnable task = new Runnable() {
            public void run() { helper(); }
        };
        return helper();
    }
}`
    expect(renamed(source, source.indexOf('helper'))).toBe(source.replaceAll('helper', 'renamed'))
    expect(renamed(source, source.indexOf('{ helper') + 2)).toBe(source.replaceAll('helper', 'renamed'))
  })

  it('rejects a bare call that a superclass that is not known could declare', () => {
    const source = `class Solution {
    int helper() { return 1; }
    class Task extends Missing {
        int run() { return helper(); }
    }
}`
    expect(planned(source, source.indexOf('helper'))).toEqual({
      reason: "Could not find out whether 'helper' in line 4 is the same.",
    })
    const outside = source.replace('class Task', 'int f() { return helper(); }\n    class Task').replace('{ return helper(); }\n    }', '{ return 1; }\n    }')
    expect(renamed(outside, outside.indexOf('helper'))).toBe(outside.replaceAll('helper', 'renamed'))
  })

  it('updates a known static call from a sibling class', () => {
    const source = `class Solution {
    static int helper() { return 1; }
}
class Other {
    int solve() { return Solution.helper(); }
}`
    const declaration = source.indexOf('helper()')
    const result = planned(source, declaration + 2)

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

    expect(planned(source, call + 2)).toEqual({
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
      expect(planned(source, position)).toEqual({ name: 'getBill', ranges: uses })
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

    expect(planned(source, declaration + 2)).toEqual({
      name: 'getBill',
      ranges: [
        { from: declaration, to: declaration + 'getBill'.length },
        { from: call, to: call + 'getBill'.length },
      ],
    })
    const other = source.indexOf('other.getBill') + 'other.'.length
    expect(planned(source, other + 2)).toEqual({
      name: 'getBill',
      ranges: [
        { from: source.indexOf('getBill', declaration + 1), to: source.indexOf('getBill', declaration + 1) + 'getBill'.length },
        { from: other, to: other + 'getBill'.length },
      ],
    })
  })

  it('links calls on call results, type arguments, casts and subclasses', () => {
    for (const receiver of ['list.get(0)', 'make()', 'child', '((Cashier) object)', 'list.stream().findFirst().get()']) {
      const source = `class Cashier {
    int getBill() { return 1; }
}
class Child extends Cashier { }
class Main {
    Cashier make() { return new Cashier(); }
    int run(Object object, java.util.List<Cashier> list, Child child) { return ${receiver}.getBill(); }
}`
      for (const position of [source.indexOf('getBill'), source.lastIndexOf('getBill')]) {
        expect(renamed(source, position)).toBe(source.replaceAll('getBill', 'renamed'))
      }
    }
  })

  it('keeps a method apart from the accessor of a record component', () => {
    const source = `class Solution {
    record Point(int x, int y) {}
    int x() { return 1; }
    int f(Point p) { return p.x() + x(); }
}`
    const method = source.replace('int x()', 'int renamed()').replace('+ x()', '+ renamed()')
    expect(renamed(source, source.indexOf('int x()') + 4)).toBe(method)
    expect(renamed(source, source.lastIndexOf('x()'))).toBe(method)
    expect(renamed(source, source.indexOf('p.x') + 2)).toBe(
      source.replace('Point(int x', 'Point(int renamed').replace('p.x', 'p.renamed'),
    )
  })

  it('renames a method unrelated to a record declared in the same file', () => {
    const source = `record P(int x) {} class S { int g(){ return 1; } int f(){ return g(); } }`
    const declaration = source.indexOf('g()')
    const call = source.lastIndexOf('g()')

    expect(planned(source, declaration)).toEqual({
      name: 'g',
      ranges: [
        { from: declaration, to: declaration + 1 },
        { from: call, to: call + 1 },
      ],
    })
  })

  it('renames a method together with the ones that override it and their calls', () => {
    for (const source of [
      `class A { int m(){return 1;} } class B extends A { int f(){ return m(); } }`,
      `class A { int m(){return 1;} } class B extends A { int f(){ return this.m(); } }`,
      `class A { int m(){return 1;} } class B extends A { int f(){ return super.m(); } }`,
      `class A { int m(){return 1;} } class B extends A { int m(){ return 2; } int f(){ return m(); } }`,
      `class A { int m(){return 1;} } class C extends A { } class B extends C { int m(){ return 2; } }`,
      `interface I { int m(); } class C implements I { public int m(){ return 1; } }`,
      `interface I { int m(); } class C { I i = () -> 1; int f(I j){ return i.m() + j.m(); } }`,
      `interface I { int m(); } interface J { int m(); } class C implements I, J { public int m(){ return 1; } }`,
      `class A { int m(){ return 1; } A g(){ return new A(){ int m(){ return 2; } }; } }`,
      `enum E { X { int m(){ return 2; } }; int m(){ return 1; } }`,
    ]) {
      for (const { index } of source.matchAll(/\bm\b/g)) {
        expect(renamed(source, index)).toBe(source.replace(/\bm\b/g, 'renamed'))
      }
    }
  })

  it.each([
    ['a library interface', `class N implements Comparable<N> { public int compareTo(N o) { return 0; } }`, 'compareTo', 'Comparable'],
    ['Object', `class N { public String toString() { return ""; } }`, 'toString', 'Object'],
    [
      'a library interface through a class in the file',
      `class P { public int compare(int a, int b) { return 0; } } class Q extends P implements java.util.Comparator<Integer> { public int compare(Integer a, Integer b) { return compare((int) a, 1); } }`,
      'compare(Integer', 'Comparator',
    ],
  ])('refuses to rename a method that overrides one of %s', (_label, source, marker, owner) => {
    expect(planned(source, source.indexOf(marker))).toEqual({
      reason: `'${/^\w+/.exec(marker)![0]}' overrides a method of ${owner} outside this file.`,
    })
  })

  it('refuses to rename an overriding method of a superclass that is not known', () => {
    const source = `class N extends Missing { @Override public int size() { return 0; } }`
    expect(planned(source, source.indexOf('size'))).toEqual({
      reason: "'size' overrides a method of a class outside this file.",
    })
  })

  it('says that a library method is declared elsewhere', () => {
    const source = `class A { int add(int a) { return a; } void f(java.util.List<Integer> list) { list.add(1); add(2); } }`
    expect(planned(source, source.indexOf('list.add') + 5)).toEqual({ reason: "'add' is declared outside this file." })
    expect(renamed(source, source.indexOf('add(2'))).toBe(source.replace('int add', 'int renamed').replace(' add(2', ' renamed(2'))
  })

  it('keeps an enum method apart from a same-named method of the enclosing class', () => {
    const source = `class S { enum E { A; int size(){ return 1; } int f(){ return size(); } } int size(){ return 2; } int g(){ return size(); } }`
    const outer = source.indexOf('size(){ return 2')
    const outerCall = source.lastIndexOf('size()')

    expect(planned(source, outer)).toEqual({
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

    expect(planned(source, declaration + 2)).toEqual({
      reason: "Could not find out whether 'helper' in line 5 is the same.",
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
    const result = planned(source, declaration + 2)

    expect(result).toEqual({
      name: 'helper',
      ranges: [
        { from: source.indexOf('helper(int'), to: source.indexOf('helper(int') + 'helper'.length },
        { from: source.indexOf('return helper') + 'return '.length, to: source.indexOf('return helper') + 'return '.length + 'helper'.length },
      ],
    })
  })

  it('selects an overload with the same number of parameters by their types', () => {
    const source = `class Solution {
    int helper(int value) { return value; }
    int helper(String value) { return value.length(); }
    int solve(String text) { return helper(text) + helper(1); }
}`
    expect(renamed(source, source.indexOf('helper(text'))).toBe(
      source.replace('helper(String', 'renamed(String').replace('helper(text', 'renamed(text'),
    )
  })

  it('refuses a declaration rename when it is not clear which overload a call selects', () => {
    const source = `class Solution {
    int helper(int value) { return value; }
    int helper(String value) { return value.length(); }
    int solve() { return helper(value); }
}`
    const declaration = source.indexOf('helper(int')

    expect(planned(source, declaration + 2)).toEqual({
      reason: "Could not find out whether 'helper' in line 4 is the same.",
    })
  })
})

describe('renaming below an unfinished statement', () => {
  it.each(['if (x', 'if (x)', 'while (x', 'if (x) g(x); else'])('refuses a name whose declaration %j takes from the lines below', (head) => {
    const source = `class A {
    int total;
    void f(int x) {
        ${head}
        int total = 1;
        g(total);
    }
}`
    const reason = "The statement before 'total' in line 5 is not finished."
    for (const position of ['total;', 'total = ', 'total)'].map((use) => source.indexOf(use))) {
      expect(planned(source, position)).toEqual({ reason })
    }
    expect(renamed(source, source.indexOf('int x') + 'int '.length)).toContain('int renamed')
  })

  it('renames the variables that the head of a loop or a resource declares', () => {
    const source = `class A {
    void f(int[] values) throws Exception {
        for (int i = 0; i < 3; i++) g(i);
        for (int i : values) g(i);
        try (var i = open()) { g(i); }
        if (values == null) { int i = 1; g(i); }
        switch (values.length) { case 1: int i = 2; g(i); }
    }
}`
    for (const use of source.matchAll(/g\(i\)/g)) {
      expect(renamed(source, use.index + 2)).toContain('g(renamed)')
    }
  })
})

describe('rename availability', () => {
  const source = 'public class Solution { int solve(int value) { return value + Math.abs(1); } }'

  it.each([
    ['a method', 'solve', true],
    ['a variable', 'value +', true],
    ['a library call', 'abs', false],
    ['a keyword', 'return', false],
    ['the public class', 'Solution', true],
  ])('reports whether %s can be renamed', (_label, text, expected) => {
    const state = EditorState.create({
      doc: source,
      selection: { anchor: source.indexOf(text) + 1 },
      extensions: [java()],
    })
    expect(canRenameJavaSymbol(state)).toBe(expected)
  })
})

describe('renaming the file\'s public type', () => {
  const source = `public class Main {
    static Main shared;
    Main() { }
    class Inner { }
    void Main() { }
    Main copy(Main other) { return new Main(); }
}
class Helper { }`

  function rename(marker: string, withFileRename: boolean): { fileRenames: number, errors: string[], started: boolean } {
    const result = { fileRenames: 0, errors: [] as string[], started: false }
    const initial = javaState(source).update({
      effects: StateEffect.appendConfig.of(javaRenameExtension),
      selection: { anchor: source.indexOf(marker) + marker.length },
    }).state
    const harness = mutableEditorView(initial)
    expect(renameJavaSymbol(
      harness.view,
      (message) => result.errors.push(message),
      withFileRename ? () => { result.fileRenames += 1 } : undefined,
    )).toBe(true)
    result.started = isJavaRenameActive(harness.state())
    return result
  }

  it.each(['class Ma', 'static Ma', '    Main', 'Main copy(Main', 'new Ma'])(
    'asks for the file to be renamed at `%s`',
    (marker) => {
      expect(rename(marker, true)).toEqual({ fileRenames: 1, errors: [], started: false })
    },
  )

  it('explains why nothing happens where the file cannot be renamed', () => {
    expect(rename('class Ma', false)).toEqual({
      fileRenames: 0,
      errors: ['This class has the name of the file. Rename the file instead.'],
      started: false,
    })
  })

  it('leaves a method that shares the name, and other types, to the ordinary rename', () => {
    expect(rename('void Ma', true)).toEqual({ fileRenames: 0, errors: [], started: true })
    expect(rename('class Inn', true).fileRenames).toBe(0)
    expect(rename('class Help', true).fileRenames).toBe(0)
  })
})
