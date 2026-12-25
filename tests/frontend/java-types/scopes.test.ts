import { describe, expect, it } from 'vitest'
import { at, inMethod, text } from './helpers'

function variables(source: string): string[] {
  const { model, position } = at(source)
  return model.visibleVariables(position).map((variable) => `${text(variable.type)} ${variable.name}`)
}

describe('variables that can be named', () => {
  it.each([
    ['int a = 1; ¦ int b = 2;', ['int a']],
    ['int a = 1, b = ¦;', ['int a']],
    ['int a = ¦;', []],
    ['{ int a = 1; } ¦', []],
    ['{ int a = 1; }¦', []],
    ['for (int i = 0; i < 3; i++) { int j = 0; ¦ }', ['int j', 'int i']],
    ['for (int i = 0; ¦', ['int i']],
    ['for (int i = 0; i < 3; i++) ¦', ['int i']],
    ['for (int i = 0; i < 3; i++) { } ¦', []],
    ['for (String w : List.of("")) { ¦ }', ['String w']],
    ['for (String w : ¦) { }', []],
    ['try { int a = 1; } catch (RuntimeException e) { ¦ }', ['RuntimeException e']],
    ['try { ¦ } catch (RuntimeException e) { }', []],
    ['try (Scanner in = new Scanner("")) { ¦ }', ['Scanner in']],
    ['try (Scanner in = new Scanner("")) { } finally { ¦ }', []],
    ['BiFunction<String, Integer, Long> f = (a, b) -> ¦;', ['String a', 'Integer b']],
    ['BiFunction<String, Integer, Long> f = (a, b) -> { long c = 1; ¦ };', ['long c', 'String a', 'Integer b']],
    ['Object o = 1; if (o instanceof String s) { ¦ }', ['String s', 'Object o']],
    ['Object o = 1; if (o instanceof String s) { } else { ¦ }', ['Object o']],
    ['Object o = 1; if (!(o instanceof String s)) { return; } ¦', ['String s', 'Object o']],
    ['Object o = 1; boolean b = o instanceof String s && ¦;', ['String s', 'Object o']],
    ['Object o = 1; switch (o) { case String s -> ¦; default -> { } }', ['String s', 'Object o']],
    ['int k = 1; switch (k) { case 1: int a = 1; case 2: ¦ }', ['int a', 'int k']],
    ['var list = new ArrayList<String>(); ¦', ['ArrayList<String> list']],
    ['int a = 1; ¦\n        a = 2; int c = 3;', ['int a']],
    ['int a = 1; foo(¦', ['int a']],
  ])('are listed in %s', (statements, expected) => {
    expect(variables(inMethod(statements)).sort()).toEqual([...expected].sort())
  })

  it('lists the innermost first and leaves out what is shadowed', () => {
    expect(variables('class A { int a; String b; void f(long a) { char c; ¦ } }')).toEqual(['char c', 'long a', 'String b'])
  })

  it('includes fields declared later, inherited ones, and those of outer classes', () => {
    expect(variables('class P { int p; private int hidden; } class A extends P { class B { int b; void f() { ¦ } } int a; }').sort())
      .toEqual(['int a', 'int b', 'int p'])
  })

  it('includes constants, record components, and what an anonymous class sees', () => {
    expect(variables('enum Color { RED, GREEN; void f() { ¦ } }')).toEqual(['Color RED', 'Color GREEN'])
    expect(variables('record Point(int x, int y) { int sum() { return ¦; } }')).toEqual(['int x', 'int y'])
    expect(variables('record Point(int x, int y) { Point { ¦ } }')).toEqual(['int y', 'int x'])
    expect(variables('class A { void f(int n) { Runnable r = new Runnable() { int m; public void run() { ¦ } }; } }').sort()).toEqual(['int m', 'int n'])
  })

  it('tells what a static method cannot use', () => {
    const { model, position } = at('class A { int a; static int b; static void f() { ¦ } }')
    expect(model.visibleVariables(position).map(({ name, accessible }) => [name, accessible])).toEqual([['a', false], ['b', true]])
  })

  it('describes the declaration', () => {
    const { model, source, position } = at('class A { final int limit = 3; void f(int n) { for (int i = 0; i < n; i++) { ¦ } } }')
    const [i, n, limit] = model.visibleVariables(position)
    expect([i.kind, n.kind, limit.kind]).toEqual(['for', 'parameter', 'field'])
    expect(source.slice(i.declaration!.from, i.declaration!.to)).toBe('i')
    expect(source.slice(i.scope!.from, i.scope!.to)).toBe('i = 0; i < n; i++) {  }')
    expect([limit.isFinal, limit.hasInitializer, limit.declaringType]).toEqual([true, true, 'A'])
  })
})

describe('methods that can be called without a receiver', () => {
  it('lists those of the class, its supertypes, and its outer classes', () => {
    const { model, position } = at('class P { int up() { return 1; } } class A extends P { void own() { } static class B { void inner() { ¦ } } static void shared() { } }')
    const methods = model.methodsVisibleAt(position)
    const byName = (name: string) => methods.find((method) => method.name === name)
    expect(methods[0].name).toBe('inner')
    expect(byName('hashCode')?.declaringType).toBe('java.lang.Object')
    expect(byName('shared')?.accessible).toBe(true)
    expect(byName('own')?.accessible).toBe(false)
    expect(text(byName('up')?.returnType)).toBe('int')
  })

  it('hides an outer method behind an inner one of the same name', () => {
    const { model, position } = at('class A { void f(int a) { } class B { void f() { ¦ } } }')
    expect(model.methodsVisibleAt(position).filter((method) => method.name === 'f')).toHaveLength(1)
  })

  it('tells when there may be others it does not know', () => {
    const unknown = (source: string): boolean => {
      const { model, position } = at(source)
      return model.mayInheritUnknown(position, 'run')
    }
    expect(unknown('class A { void f() { ¦ } }')).toBe(false)
    expect(unknown('import static java.lang.Math.*; class A { void f() { ¦ } }')).toBe(false)
    expect(unknown('import static io.example.Tools.*; class A { void f() { ¦ } }')).toBe(true)
    expect(unknown('import static io.example.Tools.run; class A { void f() { ¦ } }')).toBe(true)
    expect(unknown('import static io.example.Tools.walk; class A { void f() { ¦ } }')).toBe(false)
    expect(unknown('class A extends Missing { class B { void f() { ¦ } } }')).toBe(true)
    expect(unknown('class A extends Missing { } class B { void f() { ¦ } }')).toBe(false)
  })
})

describe('types that can be named', () => {
  it('lists nested, inherited, local, and top-level ones', () => {
    const { model, source, position } = at(`package p; class Solution extends Base { void f() { record Local(int a) { } ¦ class Later { } }
      static abstract class Node<T> { class Deep { } } enum Color { RED } } class Base { interface Shape { } }`)
    const types = model.visibleTypes(position)
    expect(types.map(({ name, kind }) => `${kind} ${name}`).sort())
      .toEqual(['class Base', 'class Node', 'class Solution', 'enum Color', 'interface Shape', 'record Local'])
    const node = types.find((type) => type.name === 'Node')!
    expect([node.qualifiedName, node.isAbstract, node.isGeneric]).toEqual(['p.Solution.Node', true, true])
    expect(source.slice(node.declaration.from, node.declaration.to)).toBe('Node')
  })
})
