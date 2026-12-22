import { describe, expect, it } from 'vitest'
import { createJavaTypeModel } from '../../../src/java-types'
import { inMethod, marked, text } from './helpers'

/** Where the marked name is declared, as the source around the declaration with the name in brackets. */
function declared(source: string, find: 'variableOf' | 'methodOf' | 'typeNameOf'): string | null {
  const { model, source: plain, range } = marked(source)
  const declaration = model[find](range)?.declaration
  if (!declaration) return null
  return `${plain.slice(Math.max(0, declaration.from - 6), declaration.from)}[${plain.slice(declaration.from, declaration.to)}]${plain.slice(declaration.to, declaration.to + 4)}`
}

describe('the variable a name stands for', () => {
  it.each([
    ['class A { int n; void f() { int n = 1; «n»++; } }', '{ int [n] = 1'],
    ['class A { int n; void f() { int n = 1; this.«n»++; } }', '{ int [n]; vo'],
    ['class A { int n; void f() { int n = 1; «this.n»++; } }', '{ int [n]; vo'],
    ['class A { int n; void f(A other) { other.«n» = 1; } }', '{ int [n]; vo'],
    ['class A { int n; } class B extends A { int f() { return «n»; } }', '{ int [n]; } '],
    ['class A { void f() { int «n» = 1; } }', '{ int [n] = 1'],
    ['class A { int «n»; }', '{ int [n]; }'],
    ['class A { void f(int «n») { } }', 'f(int [n]) { '],
    ['class A { Function<A, A> f = «x» -> x; }', '> f = [x] -> '],
    ['class A { Function<A, A> f = x -> «x»; }', '> f = [x] -> '],
    ['class A { void f() { for (int «i» = 0; ; ) { } } }', ' (int [i] = 0'],
    ['class A { void f() { for (int i : g) { h(«i»); } } }', ' (int [i] : g'],
    ['enum A { RED, GREEN; A f() { return «RED»; } }', '{ [RED], GR'],
  ])('is found in %s', (source, expected) => {
    expect(declared(source, 'variableOf')).toContain(expected.trim())
  })

  it('finds the constant a case label names', () => {
    expect(declared('class A { enum C { RED } void f(C c) { switch (c) { case «RED»: } } }', 'variableOf')).toContain('[RED]')
  })

  it('finds a field of the library', () => {
    const { model, range } = marked(inMethod('int n = Integer.«MAX_VALUE»;'))
    expect(model.variableOf(range)).toMatchObject({ name: 'MAX_VALUE', declaringType: 'java.lang.Integer', declaration: null, isStatic: true })
  })

  it.each(['«missing» = 1;', '«Math».abs(1);', '«foo»();', 'int n = s.«missing»;', 'int count = 1; int n = c«oun»t;', 'break «label»;'])('is null in %s', (statement) => {
    const { model, range } = marked(inMethod(statement))
    expect(model.variableOf(range)).toBeNull()
  })
})

describe('the method a name stands for', () => {
  it.each([
    ['class A { void f(int a) { } void f(String a) { } void g() { «f»("a"); } }', 'f(String a)'],
    ['class A { void f(int a) { } void f(String a) { } void g() { «f("a")»; } }', 'f(String a)'],
    ['class A { void f(int a) { } void g() { this.«f»(1); } }', 'f(int a)'],
    ['class A { void f(int a) { } void g() { Consumer<Integer> c = this::«f»; } }', 'f(int a)'],
    ['class A { void «f»(int a) { } }', 'f(int a)'],
    ['class A { A(int n) { } A(String s) { } A a = «new A("")»; }', 'A(String s)'],
    ['class A { A(int n) { } A(String s) { } A a = new «A»(""); }', 'A(String s)'],
    ['class A { «A»(int n) { } }', 'A(int n)'],
    ['class A { int size() { return 1; } } class B { int size() { return 2; } int f(A a) { return a.«size»(); } }', 'size() { return 1'],
    ['class A<T> { <R> R map(Function<T, R> f) { return null; } void g(A<String> a) { a.«map»(x -> x.length()); } }', 'map(Function'],
  ])('is found in %s', (source, expected) => {
    const { model, source: plain, range } = marked(source)
    const declaration = model.methodOf(range)!.declaration!
    expect(plain.slice(declaration.from)).toMatch(new RegExp(`^${expected.replace(/[()]/g, '\\$&')}`))
  })

  it.each([
    ['class A { A(int n) { } A() { «this(1)»; } }', 'A'], ['class B { B(int n) { } } class A extends B { A() { «super(1)»; } }', 'B'],
  ])('is the constructor, which gives no value, in %s', (source, owner) => {
    const { model, range } = marked(source)
    expect(model.methodOf(range)).toMatchObject({ declaringType: owner })
    expect(text(model.typeOf(range))).toBe('void')
  })

  it('has no declaration for a library method', () => {
    const { model, range } = marked(inMethod('String s = ""; s.«substring»(1);'))
    expect(model.methodOf(range)).toMatchObject({ name: 'substring', declaringType: 'java.lang.String', declaration: null })
  })

  it.each(['class A { A a = new «A»(); }', 'class A { void g() { «missing»(); } }', 'class A { void f(int a) { } void g() { «f»(1, 2); } }', 'class A { int «n»; }'])('is null in %s', (source) => {
    const { model, range } = marked(source)
    expect(model.methodOf(range)).toBeNull()
  })
})

describe('the type a name stands for', () => {
  const file = (statement: string): string => `package p; class Solution {
    static class Node<T> { static int count; T value; Node() { } Node<T> link; }
    <T> void solve(T value) { ${statement} }
  }`

  it.each([
    '«Node» n;', 'List<«Node»> n;', '«Node»<String>[] n;', 'var n = new «Node»<String>();', 'var n = new «Node»[3];', 'var n = («Node») null;', 'int n = «Node».count;',
    'Supplier<Object> s = «Node»::new;', 'Object o = null; if (o instanceof «Node») { }', 'Solution.«Node» n;', '«Solution.Node» n;', 'int n = Solution.«Node».count;', 'Object o = «Node».class;',
  ])('is found in %s', (statement) => {
    const { model, range } = marked(file(statement))
    expect(model.typeNameOf(range)).toMatchObject({ kind: 'class', qualifiedName: 'p.Solution.Node' })
    expect(declared(file(statement), 'typeNameOf')).toContain('[Node]<T>')
  })

  it.each([
    ['class «A» { }', '[A]'], ['class A { «A»() { } }', 'class [A]'], ['class A extends «B» { } class B { }', 'class [B]'], ['class A { void f() throws «E» { } } class E extends Exception { }', 'class [E]'],
    ['class A<«T»> { }', 'ss A<[T]>'], ['class A<T> { «T» t; }', 'ss A<[T]>'], ['class A { <T extends B> void f(«T» t) { } } class B { }', '<[T] ext'], ['class A { <T extends «B»> void f(T t) { } } class B { }', 'class [B]'],
    ['class A { void f() { class «L» { } } }', 'class [L]'], ['class A { void f() { class L { } «L» l; } }', 'class [L]'], ['interface A permits «B» { } final class B implements A { }', 'class [B]'],
  ])('finds the declaration in %s', (source, expected) => {
    expect(declared(source, 'typeNameOf')).toContain(expected)
  })

  it('tells a type parameter from a class', () => {
    const { model, range } = marked('class A<T> { «T» t; }')
    expect(model.typeNameOf(range)).toMatchObject({ kind: 'typeParameter', qualifiedName: 'T' })
  })

  it('names library types without a declaration', () => {
    const { model, range } = marked(inMethod('«Map.Entry»<String, String> e;'))
    expect(model.typeNameOf(range)).toEqual({ kind: 'class', qualifiedName: 'java.util.Map.Entry', declaration: null })
  })

  it.each(['int Node = 1; int n = «Node»;', '«Missing» n;', '«value».toString();', '«java».util.List<String> n;', '«int» n;', '«var» n = 1;'])('is null in %s', (statement) => {
    const { model, range } = marked(file(statement))
    expect(model.typeNameOf(range)).toBeNull()
  })
})

describe('the methods that a method overrides', () => {
  const supers = (source: string): string[] => {
    const { model, range } = marked(source)
    return model.superMethods(model.methodOf(range)!).map((method) => `${method.declaringType}${method.declaration ? '' : ' (library)'}`)
  }

  it('are direct and transitive', () => {
    expect(supers('interface S { int area(); } class B implements S { public int area() { return 1; } } class C extends B { public int «area»() { return 2; } }')).toEqual(['B', 'S'])
    expect(supers('class B { void f(int a) { } void f() { } private void g() { } static void h() { } } class C extends B { void «f»(int b) { } }')).toEqual(['B'])
    expect(supers('class B { private void g() { } } class C extends B { void «g»() { } }')).toEqual([])
    expect(supers('class B { static void h() { } } class C extends B { static void «h»() { } }')).toEqual([])
  })

  it('compare parameters after filling in type arguments', () => {
    expect(supers('abstract class V<T> { abstract void see(T t, List<T> all); } class C extends V<String> { void «see»(String s, List<String> all) { } }')).toEqual(['V'])
    expect(supers('abstract class V<T> { abstract void see(T t); } class C extends V<String> { void «see»(Integer s) { } }')).toEqual([])
    expect(supers('class C implements Comparable<C> { public int «compareTo»(C other) { return 0; } }')).toEqual(['java.lang.Comparable (library)'])
    expect(supers('class C { public String «toString»() { return ""; } }')).toEqual(['java.lang.Object (library)'])
    expect(supers('class C { Comparator<int[]> c = new Comparator<>() { public int «compare»(int[] a, int[] b) { return 0; } }; }')).toEqual(['java.util.Comparator (library)'])
  })
})

describe('members of a type', () => {
  it('are filled in, inherited, and split by static', () => {
    const model = createJavaTypeModel('class P<T> { T item; static int made; T get() { return item; } static void make() { } } class A extends P<String> { int n; }')
    const type = model.resolveType('A', 0)!
    const own = model.membersOf(type, { static: false })
    expect(own.fields.map((field) => `${text(field.type)} ${field.name}`)).toEqual(['int n', 'String item'])
    expect(text(own.methods.find((method) => method.name === 'get')!.returnType)).toBe('String')
    const shared = model.membersOf(type, { static: true })
    expect([...shared.fields, ...shared.methods].map((member) => member.name)).toEqual(['made', 'make'])
  })
})
