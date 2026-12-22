import { java } from '../../../src/java-language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { javaRenameExtension, planJavaRename, renameJavaSymbol, type JavaRenameFailure } from '../../../src/editor/rename'
import { javaRenameRanges } from '../../../src/editor/rename-session'
import { javaState, mutableEditorView } from './helpers'

function planned(source: string, position: number): { name: string, ranges: { from: number, to: number }[] } | JavaRenameFailure {
  const plan = planJavaRename(javaState(source), position)
  return 'reason' in plan ? plan : { name: plan.name, ranges: plan.ranges }
}

function renamed(source: string, position: number): string {
  const result = planned(source, position)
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
      expect(planned(source, position)).toHaveProperty('reason')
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
      extensions: [java(), javaRenameExtension],
    }))
    expect(renameJavaSymbol(harness.view)).toBe(true)
    expect(javaRenameRanges(harness.state())?.map((range) => range.from)).toEqual([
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

  it('links a field accessed through casts, call results and type arguments', () => {
    for (const use of ['((Cashier) any).discount', 'make().discount', 'list.get(0).discount', 'boxed.value.discount']) {
      const source = `class Box<T> { T value; } class Cashier { double discount; Cashier make() { return this; } double f(Object any, java.util.List<Cashier> list, Box<Cashier> boxed) { return ${use} + discount; } }`
      for (const position of [source.indexOf('discount;') + 2, source.indexOf(use) + use.length - 1]) {
        expect(renamed(source, position)).toBe(source.replaceAll('discount', 'renamed'))
      }
    }
  })

  it('rejects a field rename when the class of a receiver is not known', () => {
    const source = `class Cashier { double discount; double f() { return other.discount + discount; } }`
    expect(planned(source, source.indexOf('discount;') + 2)).toEqual({
      reason: "Could not find out whether 'discount' in line 1 is the same.",
    })
    expect(planned(source, source.indexOf('other.discount') + 8)).toEqual({
      reason: "Could not find out what 'discount' stands for.",
    })
  })

  it('leaves a member alone that a known class does not have', () => {
    const source = `class Cashier { double discount; double f(Object any) { return any.discount + discount; } }`
    expect(renamed(source, source.indexOf('discount;'))).toBe(
      `class Cashier { double renamed; double f(Object any) { return any.discount + renamed; } }`,
    )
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

  it('links typed enhanced-for, typed lambda and inferred lambda parameters', () => {
    const typed = `class ListNode { int val; } class Solution { int f(ListNode[] lists) { int sum = 0; for (ListNode n : lists) sum += n.val; java.util.Comparator<ListNode> c = (ListNode a, ListNode b) -> a.val - b.val; return sum; } }`
    expect(renamed(typed, typed.indexOf('val;') + 1)).toBe(typed.replaceAll('val', 'renamed'))
    const inferred = `class ListNode { int val; } class Solution { java.util.Comparator<ListNode> c = (a, b) -> a.val - b.val; }`
    expect(renamed(inferred, inferred.indexOf('val;') + 1)).toBe(inferred.replaceAll('val', 'renamed'))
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

  it('links an inherited field and leaves a class of another hierarchy alone', () => {
    const inherited = `class Base { int value; } class Child extends Base { } class Main { int f(Child c) { return c.value; } }`
    expect(renamed(inherited, inherited.indexOf('value;') + 1)).toBe(inherited.replaceAll('value', 'renamed'))
    const other = `class Base { int value; } class Other { int value; } class Child extends Other { } class Main { int f(Child o) { return o.value; } }`
    expect(renamed(other, other.indexOf('value;') + 1)).toBe(other.replace('value', 'renamed'))
  })

  it('tells nested classes with the same name apart', () => {
    const source = `class A { class Node { int val; } int f(Node n) { return n.val; } } class B { class Node { int val; } int f(Node n, A.Node m) { return n.val + m.val; } }`
    expect(renamed(source, source.indexOf('val;') + 1)).toBe(
      `class A { class Node { int renamed; } int f(Node n) { return n.renamed; } } class B { class Node { int val; } int f(Node n, A.Node m) { return n.val + m.renamed; } }`,
    )
  })

  it('links a record component with its uses and its accessor', () => {
    const body = `record Point(int x, int y) { int sum() { return x + y; } int scaled(int x) { return x * 2; } }`
    const component = `record Point(int renamed, int y) { int sum() { return renamed + y; } int scaled(int x) { return x * 2; } }`
    expect(renamed(body, body.indexOf('int x') + 4)).toBe(component)
    expect(renamed(body, body.indexOf('return x') + 7)).toBe(component)
    expect(renamed(body, body.indexOf('scaled(int x') + 11)).toBe(
      `record Point(int x, int y) { int sum() { return x + y; } int scaled(int renamed) { return renamed * 2; } }`,
    )

    const accessor = `class Solution { record Point(int x, int y) {} int x; int f(Point p) { int count = p.x(); return count + x; } }`
    expect(renamed(accessor, accessor.indexOf('int x') + 4)).toBe(
      `class Solution { record Point(int renamed, int y) {} int x; int f(Point p) { int count = p.renamed(); return count + x; } }`,
    )
    expect(renamed(accessor, accessor.indexOf('int x;') + 4)).toBe(
      `class Solution { record Point(int x, int y) {} int renamed; int f(Point p) { int count = p.x(); return count + renamed; } }`,
    )
    expect(renamed(accessor, accessor.indexOf('count =') + 1)).toBe(
      `class Solution { record Point(int x, int y) {} int x; int f(Point p) { int renamed = p.x(); return renamed + x; } }`,
    )
  })

  it('links a record component with the constructor and the accessor that the record declares', () => {
    const source = `record P(int x) { P { x = Math.abs(x); } public int x() { return this.x; } }`
    for (const { index } of source.matchAll(/\bx\b/g)) {
      expect(renamed(source, index)).toBe(source.replace(/\bx\b/g, 'renamed'))
    }
  })

  it('renames locals and fields beside a record', () => {
    const local = `record P(int x) {} class S { void f(){ int a = 1; a++; } }`
    expect(renamed(local, local.indexOf('a =') + 1)).toBe(`record P(int x) {} class S { void f(){ int renamed = 1; renamed++; } }`)
    const field = `record P(int x) {} class S { int count; void f(){ count++; } }`
    expect(renamed(field, field.indexOf('count;') + 1)).toBe(`record P(int x) {} class S { int renamed; void f(){ renamed++; } }`)
  })

  it('reads a record body with braces in literals and comments', () => {
    for (const body of [`String s() { return "}}" + x; }`, `int s() { /* }} */ return x; }`, `char s() { return '}'; } int t() { return x; }`]) {
      const source = `record P(int x) { ${body} } class S { int x; void g(){ x++; } }`
      expect(renamed(source, source.indexOf('int x;') + 4)).toBe(source.replace('int x;', 'int renamed;').replace('x++', 'renamed++'))
      expect(renamed(source, source.indexOf('P(int x') + 6)).toBe(source.replace('(int x', '(int renamed').replace(/x(?=; })/, 'renamed'))
    }
    const unbalanced = `class S { int x; int y; void g(){ x++; y++; } } record P(int a) { int f() { return x; }`
    for (const name of ['x', 'y']) {
      expect(renamed(unbalanced, unbalanced.indexOf(`int ${name}`) + 4)).toBe(
        unbalanced.replace(`int ${name}`, 'int renamed').replace(`${name}++`, 'renamed++'),
      )
    }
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

  it('links a field that a subclass inherits', () => {
    for (const use of ['v', 'this.v', 'super.v']) {
      const source = `class A { int v; } class B extends A { int f(){ return ${use}; } }`
      expect(renamed(source, source.indexOf('v;'))).toBe(source.replace(/\bv\b/g, 'renamed'))
    }
  })

  it('links a field that a nested class uses by its bare name', () => {
    const source = `class A { int value; void f() { value++; } class Inner { void g() { value++; A.this.value++; } } }`
    for (const { index } of source.matchAll(/value/g)) {
      expect(renamed(source, index)).toBe(source.replaceAll('value', 'renamed'))
    }
  })

  it('renames pattern variables, switch bindings and enum constants', () => {
    const pattern = `class A { int f(Object o) { if (!(o instanceof String text)) { return 0; } return text.length(); } }`
    expect(renamed(pattern, pattern.indexOf('text)'))).toBe(pattern.replaceAll('text', 'renamed'))
    const enumeration = `class A { enum Color { RED, BLUE } int f(Color c) { return switch (c) { case RED -> 1; case BLUE -> Color.RED.ordinal(); }; } }`
    expect(renamed(enumeration, enumeration.indexOf('RED'))).toBe(enumeration.replaceAll('RED', 'renamed'))
  })

  it('starts on the reference at the cursor without changing the source', () => {
    const source = `class A { int f(int value) { return value + value; } }`
    const position = source.lastIndexOf('value')
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      selection: { anchor: position + 2 },
      extensions: [java(), javaRenameExtension],
    }))
    expect(renameJavaSymbol(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
    expect(harness.state().selection.main).toMatchObject({ from: position, to: position + 'value'.length })
    expect(javaRenameRanges(harness.state())).toHaveLength(3)
  })
})

describe('Java type and label rename', () => {
  it('links a class with its constructors, creations, type arguments and qualified members', () => {
    const source = `class A {
    static class Node<T> { static int count; Node() { } Node(int n) { this(); } Node<T> next; }
    java.util.Map<String, Node<Integer>> nodes = new java.util.HashMap<>();
    Node<Integer>[] f(Object o) { Node.count++; A.Node<?> n = (Node<?>) o; return o instanceof Node ? new Node[1] : null; }
    java.util.function.Supplier<Node<String>> make = Node::new;
}`
    for (const { index } of source.matchAll(/\bNode\b/g)) {
      expect(renamed(source, index)).toBe(source.replace(/\bNode\b/g, 'renamed'))
    }
  })

  it('keeps variables and methods with the name of a class', () => {
    const source = `class A { static class B { } B B() { B B = new B(); return B; } }`
    expect(renamed(source, source.indexOf('class B') + 6)).toBe(
      `class A { static class renamed { } renamed B() { renamed B = new renamed(); return B; } }`,
    )
  })

  it('keeps the type parameters of a class and of its methods apart', () => {
    const source = `class A<T> { T value; <T> T f(T t) { return t; } T g() { return value; } }`
    expect(renamed(source, source.indexOf('T value'))).toBe(
      `class A<renamed> { renamed value; <T> T f(T t) { return t; } renamed g() { return value; } }`,
    )
    expect(renamed(source, source.indexOf('(T t') + 1)).toBe(
      `class A<T> { T value; <renamed> renamed f(renamed t) { return t; } T g() { return value; } }`,
    )
  })

  it('links an annotation with its uses and the elements they set', () => {
    const source = `@interface Case { int value(); String name() default ""; } class A { String name; @Case(value = 1, name = "a") void f() { name = null; } }`
    expect(renamed(source, source.indexOf('Case'))).toBe(source.replaceAll('Case', 'renamed'))
    expect(renamed(source, source.indexOf('name()'))).toBe(source.replace('name()', 'renamed()').replace('name = "a"', 'renamed = "a"'))
    expect(renamed(source, source.indexOf('String name;') + 7)).toBe(source.replace('String name;', 'String renamed;').replace('name = null', 'renamed = null'))
  })

  it('links a label with the jumps to it', () => {
    const source = `class A { void f(int outer) { outer: for (;;) { inner: for (;;) { break outer; } } outer: while (true) { continue outer; } } }`
    const first = `class A { void f(int outer) { renamed: for (;;) { inner: for (;;) { break renamed; } } outer: while (true) { continue outer; } } }`
    expect(renamed(source, source.indexOf('outer:'))).toBe(first)
    expect(renamed(source, source.indexOf('break outer') + 6)).toBe(first)
  })

  it('links imports of members that the file declares itself', () => {
    const source = `package a.b;
import static a.b.A.Color.RED;
import a.b.A.Color;
class A { enum Color { RED } Color c = RED; }`
    expect(renamed(source, source.indexOf('enum Color') + 5)).toBe(source.replaceAll('Color', 'renamed'))
    expect(renamed(source, source.indexOf('RED }'))).toBe(source.replaceAll('RED', 'renamed'))
    expect(renamed(source, source.indexOf('Color;'))).toBe(source.replaceAll('Color', 'renamed'))
  })
})

describe('names in JavaDoc', () => {
  const source = `/** Sums up with {@link #add(int, String)} and {@link A#total}. */
class A {
    /** The total, not total. */
    int total;

    /**
     * Adds n to total.
     * @param n what to add to n
     * @param <T> any type
     * @see #total
     * @see B#add
     * @throws Failure never
     */
    @SuppressWarnings({"a"})
    <T> void add(int n, String text) throws Failure { total += n; }

    /** Not {@link #add(int, String)}, but {@linkplain #add(long)}. */
    void add(long n) { }
}
class B { void add() { } }
class Failure extends Exception { }`

  it.each([
    ['a parameter', 'int n', 4, [['int n,', 'int renamed,'], ['@param n', '@param renamed'], ['+= n', '+= renamed']]],
    ['a type parameter', '<T> void', 1, [['<T> void', '<renamed> void'], ['@param <T>', '@param <renamed>']]],
    ['a field', 'int total', 4, [['A#total', 'A#renamed'], ['int total', 'int renamed'], ['see #total', 'see #renamed'], ['{ total', '{ renamed']]],
    ['the overload with these parameters', 'add(int n', 0, [['with {@link #add', 'with {@link #renamed'], ['void add(int', 'void renamed(int'], ['Not {@link #add', 'Not {@link #renamed']]],
    ['another overload', 'add(long n', 0, [['plain #add', 'plain #renamed'], ['add(long n', 'renamed(long n']]],
    ['a method of another class', 'add() { }', 0, [['B#add', 'B#renamed'], ['add() { }', 'renamed() { }']]],
    ['an exception', 'Failure extends', 0, [['@throws Failure', '@throws renamed'], ['throws Failure {', 'throws renamed {'], ['Failure extends', 'renamed extends']]],
  ])('follows %s', (_label, marker, offset, edits) => {
    const expected = edits.reduce((text, [from, to]) => {
      expect(text.split(from)).toHaveLength(2)
      return text.replace(from, to)
    }, source)
    expect(renamed(source, source.indexOf(marker) + offset)).toBe(expected)
  })

  it('starts from a reference in a comment, but not from its prose', () => {
    expect(renamed(source, source.indexOf('A#total') + 3)).toBe(renamed(source, source.indexOf('int total') + 5))
    expect(renamed(source, source.indexOf('@param n') + 7)).toBe(renamed(source, source.indexOf('int n') + 4))
    expect(planned(source, source.indexOf('not total') + 5)).toEqual({ reason: 'Place the cursor on a name to rename it.' })
  })
})
