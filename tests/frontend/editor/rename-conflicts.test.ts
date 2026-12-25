import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { java } from '../../../src/java-language'
import { planJavaRename } from '../../../src/editor/rename'
import { checkJavaRename } from '../../../src/editor/rename-conflicts'

/** Rename the symbol at `|` and return the resulting source, or the problem. */
function rename(marked: string, name: string): { source: string, problem: string | null } {
  const position = marked.indexOf('|')
  const before = EditorState.create({ doc: marked.replace('|', ''), extensions: [java()] })
  const plan = planJavaRename(before, position)
  if ('reason' in plan) throw new Error(plan.reason)
  const { state, changes } = before.update({ changes: plan.ranges.map((range) => ({ ...range, insert: name })) })
  const { problem, qualifiers } = checkJavaRename(before, state, changes, plan.name, name)
  return { source: state.update({ changes: qualifiers }).state.doc.toString(), problem }
}

describe('fields hidden by the new name', () => {
  it.each([
    [
      'a parameter named like a field that is read',
      'class A { int y; int f(int |x) { return x * y; } }', 'y',
      'class A { int y; int f(int y) { return y * this.y; } }',
    ],
    [
      'a field named like a parameter',
      'class A { int |count; int f(int k) { count += k; return count; } }', 'k',
      'class A { int k; int f(int k) { this.k += k; return this.k; } }',
    ],
    [
      'a static field',
      'class A { static int |count; static int f(int k) { return count + k; } }', 'k',
      'class A { static int k; static int f(int k) { return A.k + k; } }',
    ],
    [
      'a field of an outer class',
      'class A { int |count; class B { int k; int f() { return count + k; } } }', 'k',
      'class A { int k; class B { int k; int f() { return A.this.k + k; } } }',
    ],
    [
      'a field read in an anonymous class',
      'class A { int |count; Runnable r = new Runnable() { int k; public void run() { k = count; } }; }', 'k',
      'class A { int k; Runnable r = new Runnable() { int k; public void run() { k = A.this.k; } }; }',
    ],
    [
      'an inherited field',
      'class P { int y; }\nclass A extends P { int f(int |x) { return x * y; } }', 'y',
      'class P { int y; }\nclass A extends P { int f(int y) { return y * this.y; } }',
    ],
    [
      'only the uses that are hidden',
      'class A { int y; int f(int |x) { return x * y; } int g() { return y; } }', 'y',
      'class A { int y; int f(int y) { return y * this.y; } int g() { return y; } }',
    ],
  ])('qualifies %s', (_label, marked, name, expected) => {
    expect(rename(marked, name)).toEqual({ source: expected, problem: null })
  })
})

describe('names that change the program', () => {
  it.each([
    ['a parameter of the same method', 'class A { int f(int n) {\nint |m = n + 1; return m * n; } }', 'n', "'n' is already declared in line 1."],
    ['a lambda parameter inside', 'class A { void f(int |n) {\nRunnable r = () -> {}; java.util.function.IntUnaryOperator u = v -> v + n; } }', 'v', "'v' is already declared in line 2."],
    ['an unused variable', 'class A { void f() { int |a = 1;\nint b = 2; } }', 'b', "'b' is already declared in line 2."],
    ['a field of the same class', 'class A { int |a;\nint b; }', 'b', "'b' is already declared in line 2."],
    ['a method with the same parameters', 'class A { void |run(int n) {}\nvoid go(int m) {} }', 'go', "'go' is already declared in line 2."],
    ['a class beside it', 'class A { static class |B {}\nstatic class C {} }', 'C', "'C' is already declared in line 2."],
    ['a word that names no type', 'class A { static class |B {} }', 'var', "A type cannot be named 'var'."],
    ['the class around it', 'class A {\nstatic class |B {} }', 'A', "'A' is already declared in line 1."],
    [
      'an overload that another call selects', 'class A { static int go(long n) { return 1; } static int |run(int n) { return 2; }\nint f() { return go(1); } }',
      'go', "'go' in line 2 would stand for something else.",
    ],
    [
      'a local variable read in a class that has such a field', 'class A { void f(int |n) { new Object() { int k;\nint g() { return n; } }; } }',
      'k', "'k' in line 2 would stand for something else.",
    ],
    [
      'a class that is used by its simple name', 'import java.util.*;\nclass A { static class |Node {}\nList<Node> nodes; }',
      'List', "'List' in line 3 would stand for something else.",
    ],
    [
      'a variable that hides a class', 'class A { int f(int |n) {\nreturn Math.max(n, 1); } }',
      'Math', "'Math' in line 2 would stand for something else.",
    ],
    ['a method of Object', 'class A { public String |name() { return ""; } }', 'toString', "'toString' in line 1 would override a method of Object."],
    [
      'a method of a class in the file', 'class P { void go() {} }\nclass A extends P { void |run() {} }',
      'go', "'go' in line 2 would override a method of P.",
    ],
    [
      'a method that a subclass declares', 'class P { void |run() {} }\nclass A extends P { void go() {} }',
      'go', "'go' in line 2 would override a method of P.",
    ],
  ])('reports %s', (_label, marked, name, problem) => {
    expect(rename(marked, name).problem).toBe(problem)
  })

  it.each([
    ['a variable of another method', 'class A { void f() { int |a = 1; } void g() { int b = 2; } }', 'b'],
    ['a variable of a sibling block', 'class A { void f() { for (int |i = 0; i < 1; i++) {} for (int j = 0; j < 1; j++) {} } }', 'j'],
    ['a field of another class', 'class A { int |a; static class B { int b; } }', 'b'],
    ['a parameter of a constructor', 'class A { int |a; A(int b) { this.a = b; } }', 'b'],
    ['an overload with other parameters', 'class A { void |run(String s) {} void go(int n) {} void f() { run(""); go(1); } }', 'go'],
    ['a method with the name of a variable', 'class A { int |sum() { return 1; } int f() { int total = sum(); return total; } }', 'total'],
    ['a name in a comment and a string', 'class A { int |a; /* b */ String s = "b"; }', 'b'],
    ['a variable inside a class body in the method', 'class A { void f(int |n) { new Object() { void g(int k) {} }; } }', 'k'],
  ])('accepts %s', (_label, marked, name) => {
    expect(rename(marked, name).problem).toBeNull()
  })
})
