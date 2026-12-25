import { describe, expect, it } from 'vitest'
import { at, inMethod, marked, text, typeIn, typeOf } from './helpers'

describe('literals and operators', () => {
  it.each([
    ['1', 'int'], ['1L', 'long'], ['0x7fff_ffff', 'int'], ['1.5', 'double'], ['1e9', 'double'], ['1f', 'float'], ["'a'", 'char'],
    ['"a"', 'String'], ['"""\n a\n """', 'String'], ['true', 'boolean'],
  ])('types the literal %s', (expression, type) => {
    expect(typeIn('', expression)).toBe(type)
  })

  it.each([
    ["'a' + 1", 'int'], ["c + 'a'", 'int'], ["(char) (c + 1)", 'char'], ['c++', 'char'], ['-c', 'int'], ['~c', 'int'],
    ['i / 2.0', 'double'], ['i * n', 'long'], ['n >> i', 'long'], ['i << n', 'int'], ['i + f', 'float'],
    ['s + c', 'String'], ['c + s', 'String'], ['i + n + s', 'String'], ['s + null', 'String'],
    ['i < n', 'boolean'], ['flag & i > 0', 'boolean'], ['i & 1', 'int'], ['!flag', 'boolean'], ['s instanceof String', 'boolean'],
    ['box + 1', 'int'], ['box * n', 'long'], ['i = 3', 'int'], ['n += i', 'long'],
  ])('types %s', (expression, type) => {
    expect(typeIn('char c = 0; int i = 0; long n = 0; float f = 0; String s = ""; boolean flag = true; Integer box = 1;', expression)).toBe(type)
  })

  it('binds a remainder as tightly as a division', () => {
    expect(typeOf(inMethod('int a = 1; String s = "" + «a % 2»;'))).toBe('int')
    expect(typeOf(inMethod('int a = 1; String s = «"" + a % 2»;'))).toBe('String')
  })

  it('types a run of operands inside a longer expression', () => {
    const { model, range } = marked(inMethod('long n = 1; int a = 2; long sum = n + «a + a»;'))
    expect(text(model.typeAt(range.from, range.to))).toBe('int')
    expect(text(model.typeAt(range.from - 1, range.to))).toBe('int')
  })

  it('does not type a range that cuts a token', () => {
    const { model, range } = marked(inMethod('int total = 1; int x = to«tal»;'))
    expect(model.typeOf(range)).toBeNull()
  })
})

describe('conditional and switch expressions', () => {
  it.each([
    ['flag ? 1 : 2L', 'long'], ["flag ? 'a' : 0", 'char'], ["flag ? 'a' : i", 'int'], ['flag ? box : 0', 'int'], ['flag ? box : null', 'Integer'],
    ['flag ? "a" : null', 'String'], ['flag ? new ArrayList<Integer>() : new LinkedList<Integer>()', 'AbstractList<Integer>'],
    ['switch (i) { case 1 -> "one"; default -> "many"; }', 'String'],
    ['switch (i) { case 1: yield 1; default: { yield 2L; } }', 'long'],
  ])('types %s', (expression, type) => {
    expect(typeIn('boolean flag = true; int i = 1; Integer box = 1;', expression)).toBe(type)
  })
})

describe('arrays', () => {
  it.each([
    ['nums[0]', 'int'], ['grid[0]', 'int[]'], ['grid[0][1]', 'int'], ['nums.length', 'int'], ['grid[0].length', 'int'], ['new int[3][]', 'int[][]'],
    ['new int[]{1, 2}', 'int[]'], ['nums.clone()', 'int[]'], ['names[0].length()', 'int'],
  ])('types %s', (expression, type) => {
    expect(typeIn('int[] nums = {1}; int[][] grid = {nums}; String names[] = {};', expression)).toBe(type)
  })

  it('counts brackets after the name', () => {
    expect(typeIn('int[] a[] = {}, b = {};', 'a')).toBe('int[][]')
    expect(typeIn('int[] a[] = {}, b = {};', 'b')).toBe('int[]')
  })
})

describe('members of the file', () => {
  const members = `
    static class Base<T> { T value; T get() { return value; } int id; }
    static class Child extends Base<String> { Child next; int[] counts; Child self() { return this; } }
    enum Color { RED, GREEN; int rank; Color next() { return RED; } }
    record Pair<A, B>(A left, B right) { static int made; }
    int total;
    <E> E first(List<E> list) { return list.get(0); }
    int size(int x) { return x; }
    long size(String x) { return 0; }
  `

  it.each([
    ['child.value', 'String'], ['child.get()', 'String'], ['child.get().length()', 'int'], ['child.next.next.id', 'int'], ['child.self().counts', 'int[]'],
    ['this.total', 'int'], ['total', 'int'], ['this', 'Solution'], ['Color.RED', 'Color'], ['Color.values()', 'Color[]'], ['Color.RED.next().rank', 'int'],
    ['Color.valueOf("RED")', 'Color'], ['Color.RED.ordinal()', 'int'], ['Color.RED.name()', 'String'], ['pair.left()', 'String'], ['pair.right()', 'Integer'],
    ['Pair.made', 'int'], ['first(names)', 'String'], ['size(1)', 'int'], ['size("a")', 'long'], ["size('a')", 'int'], ['new Child().get()', 'String'],
    ['new Pair<>("a", 1).right()', 'Integer'], ['getClass()', 'Class<? extends Solution>'], ['Child.class', 'Class<Child>'],
  ])('types %s', (expression, type) => {
    expect(typeIn('Child child = new Child(); Pair<String, Integer> pair = null; List<String> names = List.of();', expression, members)).toBe(type)
  })

  it.each([
    ['getClass().getPackage().getName()', 'String'], ['getClass().getClassLoader().getResource("a.txt")', 'URL'], ['getClass().getResource("a.txt").getPath()', 'String'],
  ])('types the way to a resource file %s', (expression, type) => {
    expect(typeIn('', expression)).toBe(type)
  })

  it('finds members of an outer class and of its superclass', () => {
    expect(typeOf('class A { int n; } class B extends A { String s; class C { Object o = «n»; } }')).toBe('int')
    expect(typeOf('class A { int n; } class B extends A { String s; class C { Object o = «B.this.s»; } }')).toBe('String')
    expect(typeOf('class A { int n; } class B extends A { String n; int m() { return «super.n»; } }')).toBe('int')
  })

  it('knows the type variable of a generic class in a class inside it, but not what it stands for elsewhere', () => {
    const chain = 'class Chain<T> { Node node; class Node { T item; List<T> all; int size; T get() { return item; } } }'
    expect(typeOf(chain.replace('return item', 'return «item»'))).toBe('T')
    for (const type of ['Chain<String>', 'Chain<T>']) {
      const user = (code: string): string => `${chain} class A<T> { void f(${type} chain) { ${code} } }`
      expect(typeOf(user('Object o = «chain.node.size»;'))).toBe('int')
      for (const expression of ['chain.node.item', 'chain.node.get()', 'chain.node.all.get(0)']) {
        expect(typeOf(user(`Object o = «${expression}»;`))).toBeNull()
        const { model, position } = at(user(`${expression}.¦`))
        expect(model.receiverBefore(position)).toBeNull()
      }
      expect(typeOf(user('Object o = «chain.node.all»;'))).toBeNull()
    }
  })

  it('types a lambda that an enum constant passes to its constructor', () => {
    expect(typeOf('enum Op { ADD((a, b) -> «a» + b); Op(BinaryOperator<Integer> f) { } }')).toBe('Integer')
  })

  it('gives an anonymous class its own members and the type it extends', () => {
    expect(typeOf(inMethod('Object o = «new Object() { int extra() { return 1; } }»;'))).toBe('Object')
    expect(typeOf(inMethod('int n = «new Object() { int extra() { return 1; } }.extra()»;'))).toBe('int')
  })
})

describe('what is not a value', () => {
  it.each(['Object o = «Math».PI;', 'Object o = «java.util».List.of();', '«String» s = "";', 'Object o = «missing»;', 'Object o = «missing()»;'])('gives no type in %s', (statement) => {
    expect(typeOf(inMethod(statement))).toBeNull()
  })

  it('keeps typing what stands inside an unresolved call', () => {
    expect(typeOf(inMethod('int n = 1; missing(«n + 1L»);'))).toBe('long')
    expect(typeOf(inMethod('int n = 1; missing.call(1, «"" + n»);'))).toBe('String')
  })
})
