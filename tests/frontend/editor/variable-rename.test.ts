import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { planJavaVariableRename, renameJavaSymbol } from '../../../src/editor/rename'
import { mutableEditorView } from './helpers'

function renamed(source: string, position: number): string {
  const result = planJavaVariableRename(source, position)
  expect(result).not.toHaveProperty('reason')
  if ('reason' in result) throw new Error(result.reason)
  let output = source
  for (const range of [...result.ranges].reverse()) {
    expect(source.slice(range.from, range.to)).toBe(result.name)
    output = output.slice(0, range.from) + 'renamed' + output.slice(range.to)
  }
  return output
}

describe('Java variable rename', () => {
  it('handles constructor parameters and locals', () => {
    const source = `class A { A(int value) { int local = value; value = local; } }`
    expect(renamed(source, source.indexOf('local =') + 2)).toBe(
      `class A { A(int value) { int renamed = value; value = renamed; } }`,
    )
    expect(renamed(source, source.indexOf('int value') + 5)).toBe(
      `class A { A(int renamed) { int local = renamed; renamed = local; } }`,
    )
  })

  it('links local declarations and references while excluding comments, strings and member names', () => {
    const source = `class A { void f() { int value = 1; value++; obj.value = value; value.toString(); String text = "value"; /* value */ } }`
    expect(renamed(source, source.indexOf('value =') + 2)).toBe(
      `class A { void f() { int renamed = 1; renamed++; obj.value = renamed; renamed.toString(); String text = "value"; /* value */ } }`,
    )
  })

  it('starts from a parameter reference and preserves fields and other methods', () => {
    const source = `class A { int value; int f(int value) { this.value = value; return value; } int g(int value) { return value; } }`
    expect(renamed(source, source.indexOf('return value') + 9)).toBe(
      `class A { int value; int f(int renamed) { this.value = renamed; return renamed; } int g(int value) { return value; } }`,
    )
  })

  it('keeps sibling blocks and loop body declarations in their own scopes', () => {
    const source = `class A { void f() { { int value = 1; value++; } for(int i=0;i<2;i++) { int value = i; value++; } { int value = 2; value++; } } }`
    expect(renamed(source, source.indexOf('value = i') + 2)).toBe(
      `class A { void f() { { int value = 1; value++; } for(int i=0;i<2;i++) { int renamed = i; renamed++; } { int value = 2; value++; } } }`,
    )
  })

  it('keeps an enhanced-for iterable outside the loop variable scope', () => {
    const source = `class A { void f(int[] value) { for(int value: value) { value++; } value.clone(); } }`
    expect(renamed(source, source.indexOf('value:') + 2)).toBe(
      `class A { void f(int[] value) { for(int renamed: value) { renamed++; } value.clone(); } }`,
    )
    expect(renamed(source, source.indexOf('value)') + 2)).toBe(
      `class A { void f(int[] renamed) { for(int value: renamed) { value++; } renamed.clone(); } }`,
    )
  })

  it('separates captured variables from lambda parameters and nested-class fields', () => {
    const source = `class A { void f(int value) { var capture = () -> value; var shadow = (value) -> value; Runnable r = new Runnable() { int value; public void run() { value++; } }; value++; } }`
    expect(renamed(source, source.indexOf('int value') + 5)).toBe(
      `class A { void f(int renamed) { var capture = () -> renamed; var shadow = (value) -> value; Runnable r = new Runnable() { int value; public void run() { value++; } }; renamed++; } }`,
    )
  })

  it('recognizes multiple declarations, array and dollar-sign identifiers', () => {
    const source = `class A { void f() { int first = 1, $value[] = {first}; $value[0]++; } }`
    expect(renamed(source, source.lastIndexOf('$value') + 2)).toBe(
      `class A { void f() { int first = 1, renamed[] = {first}; renamed[0]++; } }`,
    )
  })

  it('renames receiver variables without renaming members, labels or other classes', () => {
    const source = `class A { void f(A item) { item.field++; item.method(); var ref = item::method; item: while(true) { break item; } } } class B { void f(A item) { item.method(); } }`
    expect(renamed(source, source.indexOf('item)') + 2)).toBe(
      `class A { void f(A renamed) { renamed.field++; renamed.method(); var ref = renamed::method; item: while(true) { break item; } } } class B { void f(A item) { item.method(); } }`,
    )
  })

  it('limits resources to the try body and catches to their own block', () => {
    const source = `class A { void f() { try(var value = open(); var second = value.copy()) { value.close(); } catch(Exception value) { value.printStackTrace(); } } }`
    expect(renamed(source, source.indexOf('value =') + 2)).toBe(
      `class A { void f() { try(var renamed = open(); var second = renamed.copy()) { renamed.close(); } catch(Exception value) { value.printStackTrace(); } } }`,
    )
  })

  it('does not treat method names, types, literals or comments as variables', () => {
    const source = `class A { void f(int value) { value(); String text = "value"; /* value */ } }`
    for (const position of [source.indexOf('value()') + 2, source.indexOf('String') + 2, source.indexOf('"value"') + 3, source.indexOf('/* value') + 5]) {
      expect(planJavaVariableRename(source, position)).toHaveProperty('reason')
    }
  })

  it('renames a field and its this-qualified use apart from a shadowing parameter', () => {
    const source = `class Cashier {
    int index = 1;
    final int n;
    final double discount;
    public Cashier(int n, int discount, int[] products, int[] prices) {
        this.n = n;
        this.discount = (100 - discount) / 100;
    }
}`
    const field = `class Cashier {
    int index = 1;
    final int n;
    final double renamed;
    public Cashier(int n, int discount, int[] products, int[] prices) {
        this.n = n;
        this.renamed = (100 - discount) / 100;
    }
}`
    expect(renamed(source, source.indexOf('discount;') + 2)).toBe(field)
    expect(renamed(source, source.indexOf('this.discount') + 7)).toBe(field)
    const position = source.indexOf('this.discount') + 7
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), EditorState.allowMultipleSelections.of(true)],
    }))
    expect(renameJavaSymbol(harness.view)).toBe(true)
    expect(harness.state().selection.ranges.map((range) => range.from)).toEqual([
      source.indexOf('discount;'),
      source.indexOf('this.discount') + 5,
    ])
    expect(renamed(source, source.indexOf('int discount') + 6)).toBe(`class Cashier {
    int index = 1;
    final int n;
    final double discount;
    public Cashier(int n, int renamed, int[] products, int[] prices) {
        this.n = n;
        this.discount = (100 - renamed) / 100;
    }
}`)
  })

  it('renames bare field uses in the owning class and leaves another class field alone', () => {
    const source = `class A { int value; int f() { return value + this.value; } void g(int value) { value++; } } class B { int value; void f() { value++; this.value++; } }`
    const expected = `class A { int renamed; int f() { return renamed + this.renamed; } void g(int value) { value++; } } class B { int value; void f() { value++; this.value++; } }`
    expect(renamed(source, source.indexOf('value;') + 2)).toBe(expected)
    expect(renamed(source, source.indexOf('return value') + 9)).toBe(expected)
  })

  it('links a field accessed through a parameter typed as its own class', () => {
    const source = `class Cashier { double discount; boolean same(Cashier o) { return o.discount == discount; } }`
    const expected = `class Cashier { double renamed; boolean same(Cashier o) { return o.renamed == renamed; } }`
    for (const position of [source.indexOf('discount;') + 2, source.indexOf('o.discount') + 4, source.indexOf('== discount') + 5]) {
      expect(renamed(source, position)).toBe(expected)
    }
  })

  it('rejects a field rename when a receiver class cannot be resolved exactly', () => {
    for (const use of [
      'other.discount',
      'any.discount',
      '((Cashier) any).discount',
      'make().discount',
      'list.get(0).discount',
      'boxed.discount',
    ]) {
      const source = `class Cashier { double discount; Cashier make() { return this; } double f(Object any, java.util.List<Cashier> list, Box<Cashier> boxed) { return ${use} + discount; } }`
      for (const position of [source.indexOf('discount;') + 2, source.indexOf(use) + use.length - 1]) {
        expect(planJavaVariableRename(source, position)).toEqual({ reason: 'Could not resolve every variable reference safely.' })
      }
    }
  })

  it('links field chains through locals, parameters, fields, var, new and array elements of a same-file class', () => {
    const source = `class ListNode {
    int val;
    ListNode next;
    ListNode(int val) { this.val = val; }
}
class Solution {
    ListNode head;
    int sum(ListNode node, ListNode[] lists) {
        var made = new ListNode(1);
        ListNode copy = node;
        return node.val + node.next.val + node.next.next.val + head.val + this.head.next.val
            + lists[0].next.val + made.val + copy.val + new ListNode(2).val;
    }
}`
    const expected = `class ListNode {
    int renamed;
    ListNode next;
    ListNode(int val) { this.renamed = val; }
}
class Solution {
    ListNode head;
    int sum(ListNode node, ListNode[] lists) {
        var made = new ListNode(1);
        ListNode copy = node;
        return node.renamed + node.next.renamed + node.next.next.renamed + head.renamed + this.head.next.renamed
            + lists[0].next.renamed + made.renamed + copy.renamed + new ListNode(2).renamed;
    }
}`
    expect(renamed(source, source.indexOf('val;') + 1)).toBe(expected)
    expect(renamed(source, source.indexOf('node.next.next.val') + 'node.next.next.'.length + 1)).toBe(expected)
    expect(renamed(source, source.indexOf('node.next.val') + 'node.'.length + 1)).toBe(source
      .replace('ListNode next;', 'ListNode renamed;')
      .replace('node.next.val', 'node.renamed.val')
      .replace('node.next.next.val', 'node.renamed.renamed.val')
      .replace('this.head.next.val', 'this.head.renamed.val')
      .replace('lists[0].next.val', 'lists[0].renamed.val'))
  })

  it('links typed enhanced-for and lambda parameters but rejects inferred lambda parameters', () => {
    const typed = `class ListNode { int val; } class Solution { int f(ListNode[] lists) { int sum = 0; for (ListNode n : lists) sum += n.val; java.util.Comparator<ListNode> c = (ListNode a, ListNode b) -> a.val - b.val; return sum; } }`
    expect(renamed(typed, typed.indexOf('val;') + 1)).toBe(typed.replaceAll('val', 'renamed'))
    const inferred = `class ListNode { int val; } class Solution { java.util.Comparator<ListNode> c = (a, b) -> a.val - b.val; }`
    expect(planJavaVariableRename(inferred, inferred.indexOf('val;') + 1))
      .toEqual({ reason: 'Could not resolve every variable reference safely.' })
  })

  it('links a static field through its class name from another class', () => {
    const source = `class Solution { static int count; void f() { count++; } } class Main { int g() { return Solution.count; } }`
    const expected = `class Solution { static int renamed; void f() { renamed++; } } class Main { int g() { return Solution.renamed; } }`
    expect(renamed(source, source.indexOf('count;') + 1)).toBe(expected)
    expect(renamed(source, source.indexOf('Solution.count') + 'Solution.'.length + 1)).toBe(expected)
  })

  it('leaves a same-named field of an unrelated same-file class alone', () => {
    const source = `class A { int value; } class B { int value; int f(A a, B b) { return a.value + b.value + value; } }`
    expect(renamed(source, source.indexOf('value;') + 1)).toBe(
      `class A { int renamed; } class B { int value; int f(A a, B b) { return a.renamed + b.value + value; } }`,
    )
    expect(renamed(source, source.indexOf('b.value') + 3)).toBe(
      `class A { int value; } class B { int renamed; int f(A a, B b) { return a.value + b.renamed + renamed; } }`,
    )
  })

  it('rejects a field rename when same-file inheritance is involved', () => {
    for (const source of [
      `class Base { int value; } class Child extends Base { } class Main { int f(Child c) { return c.value; } }`,
      `class Base { int value; } class Other { int value; } class Child extends Other { } class Main { int f(Other o) { return o.value; } }`,
    ]) {
      expect(planJavaVariableRename(source, source.indexOf('value;') + 1))
        .toEqual({ reason: 'Could not resolve every variable reference safely.' })
    }
  })

  it('rejects a receiver whose class name is shared by two same-file types', () => {
    const source = `class A { class Node { int val; } } class B { class Node { int val; } } class Main { int f(Node n) { return n.val; } }`
    expect(planJavaVariableRename(source, source.indexOf('val;') + 1))
      .toEqual({ reason: 'Could not resolve every variable reference safely.' })
  })

  it('rejects record component and record body renames instead of returning a partial plan', () => {
    const unsafe = { reason: 'Could not resolve every variable reference safely.' }
    const body = `record Point(int x, int y) { int sum() { return x + y; } int scaled(int x) { return x * 2; } }`
    for (const position of [body.indexOf('int x') + 4, body.indexOf('return x') + 7, body.indexOf('scaled(int x') + 11, body.lastIndexOf('x * 2')]) {
      expect(planJavaVariableRename(body, position)).toHaveProperty('reason')
      expect(planJavaVariableRename(body, position)).not.toHaveProperty('ranges')
    }
    expect(planJavaVariableRename(body, body.indexOf('int x') + 4)).toEqual(unsafe)
    expect(planJavaVariableRename(body, body.indexOf('scaled(int x') + 11)).toEqual(unsafe)

    const accessor = `class Solution { record Point(int x, int y) {} int x; int f(Point p) { int count = p.x(); return count + x; } }`
    expect(planJavaVariableRename(accessor, accessor.indexOf('int x') + 4)).toEqual(unsafe)
    expect(planJavaVariableRename(accessor, accessor.indexOf('int x;') + 4)).toEqual(unsafe)
    expect(renamed(accessor, accessor.indexOf('count =') + 1)).toBe(
      `class Solution { record Point(int x, int y) {} int x; int f(Point p) { int renamed = p.x(); return renamed + x; } }`,
    )
  })

  it('keeps record checks from rejecting unrelated local and field renames', () => {
    const local = `record P(int x) {} class S { void f(){ int a = 1; a++; } }`
    expect(renamed(local, local.indexOf('a =') + 1)).toBe(`record P(int x) {} class S { void f(){ int renamed = 1; renamed++; } }`)
    const field = `record P(int x) {} class S { int count; void f(){ count++; } }`
    expect(renamed(field, field.indexOf('count;') + 1)).toBe(`record P(int x) {} class S { int renamed; void f(){ renamed++; } }`)
  })

  it('rejects a field whose name occurs in a record body after braces in literals and comments', () => {
    const unsafe = { reason: 'Could not resolve every variable reference safely.' }
    for (const body of [`String s() { return "}}" + x; }`, `int s() { /* }} */ return x; }`, `char s() { return '}'; } int t() { return x; }`]) {
      const source = `record P(int a) { ${body} } class S { int x; void g(){ x++; } }`
      expect(planJavaVariableRename(source, source.indexOf('int x') + 4)).toEqual(unsafe)
    }
    const unbalanced = `class S { int x; int y; void g(){ x++; y++; } } record P(int a) { int f() { return x; }`
    expect(planJavaVariableRename(unbalanced, unbalanced.indexOf('int x') + 4)).toEqual(unsafe)
    expect(renamed(unbalanced, unbalanced.indexOf('int y') + 4)).toBe(
      `class S { int x; int renamed; void g(){ x++; renamed++; } } record P(int a) { int f() { return x; }`,
    )
  })

  it('keeps an enum field apart from a same-named field of the enclosing class', () => {
    const outer = `class S { enum E { A; int count; void f(){ count++; } } int count; void g(){ count++; } }`
    expect(renamed(outer, outer.lastIndexOf('int count') + 5)).toBe(
      `class S { enum E { A; int count; void f(){ count++; } } int renamed; void g(){ renamed++; } }`,
    )
    expect(renamed(outer, outer.indexOf('int count') + 5)).toBe(
      `class S { enum E { A; int renamed; void f(){ renamed++; } } int count; void g(){ count++; } }`,
    )
    const inner = `class S { int count; void g(){ count++; } enum E { A; int count; void f(){ count++; } } }`
    expect(renamed(inner, inner.lastIndexOf('int count') + 5)).toBe(
      `class S { int count; void g(){ count++; } enum E { A; int renamed; void f(){ renamed++; } } }`,
    )
    expect(renamed(inner, inner.indexOf('int count') + 5)).toBe(
      `class S { int renamed; void g(){ renamed++; } enum E { A; int count; void f(){ count++; } } }`,
    )
  })

  it('rejects a field rename when a subclass uses the inherited field', () => {
    for (const use of ['v', 'this.v', 'super.v']) {
      const source = `class A { int v; } class B extends A { int f(){ return ${use}; } }`
      expect(planJavaVariableRename(source, source.indexOf('v;')))
        .toEqual({ reason: 'Could not resolve every variable reference safely.' })
    }
  })

  it('rejects a field rename when a nested class refers to the field by bare name', () => {
    const source = `class A { int value; void f() { value++; } class Inner { void g() { value++; } } }`
    for (const position of [source.indexOf('value;') + 2, source.indexOf('value++') + 2, source.lastIndexOf('value++') + 2]) {
      expect(planJavaVariableRename(source, position)).toEqual({ reason: 'Could not resolve every variable reference safely.' })
    }
  })

  it('linked selection does not change source, keeps the initiating reference primary and supports undo', () => {
    const source = `class A { int f(int value) { return value + value; } }`
    const position = source.lastIndexOf('value') + 2
    const state = EditorState.create({ doc: source, extensions: [java(), history(), EditorState.allowMultipleSelections.of(true)] })
    const harness = mutableEditorView(state.update({ selection: { anchor: position } }).state)
    expect(renameJavaSymbol(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
    expect(harness.state().selection.main.from).toBe(source.lastIndexOf('value'))
    expect(harness.state().selection.ranges).toHaveLength(3)
    harness.view.dispatch(harness.state().replaceSelection('renamed'))
    expect(harness.state().doc.toString()).toBe(`class A { int f(int renamed) { return renamed + renamed; } }`)
    expect(undo(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
  })
})
