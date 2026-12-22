import { describe, expect, it } from 'vitest'
import type { JavaTypeMembers } from '../../../src/backend'
import { createJavaTypeModel } from '../../../src/java-types'
import { at, inMethod, marked, text, typeOf } from './helpers'

const method = (name: string, returnType: string, parameters: string[] = [], isStatic = false): JavaTypeMembers['methods'][number] => ({
  name, returnType, parameters: parameters.map((typeName) => ({ name: null, typeName })), isStatic,
})

/** What the project's class path tells about a class `io.example.Tree`. */
const TREE: JavaTypeMembers = {
  typeName: 'io.example.Tree',
  available: true,
  fields: [{ name: 'left', typeName: 'io.example.Tree', isStatic: false }, { name: 'val', typeName: 'int', isStatic: false }],
  methods: [
    method('of', 'io.example.Tree', ['java.lang.Integer...'], true), method('values', 'java.util.List<java.lang.Integer>'), method('payload', 'T'),
    method('grid', 'int[][]', ['java.lang.String'], true), method('equals', 'boolean', ['java.lang.Object']), method('hashCode', 'int'), method('toString', 'java.lang.String'),
  ],
}
const library = [TREE]

describe('classes of the project', () => {
  const file = (statement: string): string => `import io.example.Tree;\n${inMethod(`Tree tree = Tree.of(1, 2); ${statement}`)}`

  it.each([
    ['tree.left.left.val', 'int'], ['Tree.of(1, null, 2)', 'Tree'], ['Tree.of()', 'Tree'], ['tree.values().get(0)', 'Integer'], ['Tree.grid("")[0]', 'int[]'], ['tree.toString().length()', 'int'],
    ['new Tree(1, null)', 'Tree'], ['tree.payload()', null], ['tree.missing()', null],
  ])('are typed from supplied members in %s', (expression, type) => {
    expect(typeOf(file(`Object o = «${expression}»;`), { library })).toBe(type)
  })

  it('are reported as missing until their members are supplied', () => {
    const { model, range } = marked(file('Object o = «tree.left»;'))
    expect(model.typeOf(range)).toBeNull()
    expect(model.missingTypes()).toEqual(['io.example.Tree'])
    const supplied = createJavaTypeModel(model.source, { library })
    expect(text(supplied.typeOf(range))).toBe('Tree')
    expect(supplied.missingTypes()).toEqual([])
  })

  it('are looked for in the places a bare name may come from', () => {
    const { model, range } = marked('package p; import q.*; class A { Object o = «Tools.run()»; }')
    expect(model.typeOf(range)).toBeNull()
    expect(model.missingTypes()).toEqual(expect.arrayContaining(['p.Tools', 'q.Tools']))
  })

  it('are not reported when the file or the bundled library declares them', () => {
    const { model, position } = at(inMethod('List<String> list = new ArrayList<>(); Node node = null; node.¦', 'class Node { }'))
    model.receiverBefore(position)
    expect(model.missingTypes()).toEqual([])
  })

  it('are looked for by names that can be classes', () => {
    const source = `package p.q;
import java.util.*;
import io.example.Tree;
import io.example.Forest;
class A extends Base<Leaf> {
  int[] nums;
  void f(Tree tree, List<Leaf> leaves) {
    var first = new Leaf(1, 2).next;
    for (var leaf : leaves) { leaf.value = Forest.Kind.of(tree.left, nums[0]) + missing.size(); }
    Object o = switch (first) { case Leaf l -> l; default -> Unknown.make(x -> x.value); };
  }
}`
    const words = ['', 'new ', 'var x = ', 'int[] ', 'new P(1,2).', 'foo.', 'Foo.', 'foo.bar x', 'return ', 'List<', 'Leaf::', 'case ', '@']
    const seen = new Set<string>()
    for (let position = 0; position <= source.length; position += 3) {
      const word = words[position % words.length]
      for (const rest of [source.slice(position), '']) {
        const model = createJavaTypeModel(source.slice(0, position) + word + rest)
        const cursor = position + word.length
        model.expectedTypeAt(cursor)
        model.receiverBefore(cursor)
        model.callAt(cursor)
        model.visibleVariables(cursor).forEach(({ type }) => type && model.membersOf(type))
        model.missingTypes().forEach((name) => seen.add(name))
      }
    }
    expect([...seen].filter((name) => !/^(?:[a-z]\w*\.)*[A-Z]\w*(?:\.[A-Z]\w*)*$/.test(name) || /\b(?:new|var|int|return|case|switch)\b/.test(name))).toEqual([])
    expect([...seen]).toEqual(expect.arrayContaining(['io.example.Tree', 'io.example.Forest.Kind', 'p.q.Leaf', 'java.util.Leaf', 'java.lang.Leaf']))
  })

  it('are listed from the likeliest to the least likely', () => {
    const { model } = at('package p; import java.util.*; import q.*; import io.example.Tree; class A { Leaf leaf; Tree tree; } ¦')
    expect(model.missingTypes()).toEqual(['io.example.Tree', 'p.Leaf', 'q.Leaf', 'java.lang.Leaf', 'java.util.Leaf'])
  })

  it('can be nested in one another', () => {
    const { model, range } = marked('import io.example.Tree; class A { Tree.Node node; Object o = «node.tree»; }')
    expect(model.typeOf(range)).toBeNull()
    expect(model.missingTypes()).toContain('io.example.Tree.Node')
    const node: JavaTypeMembers = { typeName: 'io.example.Tree.Node', available: true, methods: [], fields: [{ name: 'tree', typeName: 'io.example.Tree', isStatic: false }] }
    expect(text(createJavaTypeModel(model.source, { library: [TREE, node] }).typeOf(range))).toBe('Tree')
  })

  it('choose the overload that takes any object', () => {
    const source = (subject: string): string => `import static org.assertj.core.api.Assertions.assertThat;\n${file(`Object o = «assertThat(${subject})»;`)}`
    expect(typeOf(source('tree'), { library })).toBe('ObjectAssert<Tree>')
    expect(typeOf(source('tree.values()'), { library })).toBe('ListAssert<Integer>')
    // Without its members the class might be anything that has an overload of its own.
    expect(typeOf(source('tree'))).toBeNull()
  })

  it('may be a subtype only of a type whose methods they have', () => {
    const model = createJavaTypeModel(file(''), { library })
    const type = (name: string) => model.resolveType(name, 0)!
    expect(model.isAssignable(type('Tree'), type('Object'))).toBe(true)
    expect(model.isAssignable(type('Tree'), type('Comparable'))).toBe(false)
    expect(model.isAssignable(type('Tree'), type('String'))).toBe(false)
    expect(model.isAssignable(type('Tree'), type('java.io.Serializable'))).toBeNull()
    expect(model.isAssignable(type('Integer'), type('long'))).toBe(true)
    expect(model.isAssignable(type('String'), type('Integer'))).toBe(false)
  })
})

describe('the bundled library', () => {
  const model = createJavaTypeModel('class A { }')
  const methods = (type: string): string[] => model.membersOf(model.resolveType(type, 0)!).methods.map(({ name }) => name)

  it('is the one of Java 17, which runs the tests', () => {
    expect(methods('java.util.stream.Stream<String>')).toContain('toList')
    expect(methods('java.util.LinkedList<String>')).toContain('removeLast')
    expect(methods('java.util.List<String>').filter((name) => /First|Last|reversed/.test(name))).toEqual([])
    expect(methods('StringBuilder')).not.toContain('repeat')
  })
})

describe('the meaning of a type name', () => {
  it.each([
    ['class A { List<String> f; }', 'java.util.List'], ['import java.awt.List; class A { List f; }', 'java.awt.List'], ['import java.util.*; class A { List f; }', 'java.util.List'],
    ['class A { List f; static class List { } }', 'A.List'], ['class A { List f; } class List { }', 'List'], ['package p; class A { List f; } class List { }', 'p.List'],
    ['class B { static class List { } } class A extends B { List f; }', 'B.List'], ['class A { java.util.List f; }', 'java.util.List'], ['class A { Map.Entry<A, A> f; }', 'java.util.Map.Entry'],
    ['import java.util.Map.Entry; class A { Entry<A, A> f; }', 'java.util.Map.Entry'],
  ])('is found in %s', (source, name) => {
    const model = createJavaTypeModel(source)
    const from = source.indexOf(' f;') + 1
    expect(model.variableOf({ from, to: from + 1 })!.type).toMatchObject({ kind: 'class', name })
  })

  it('is looked for in classes that extend each other', () => {
    expect(typeOf('class A extends B { Node node; Object o = «node»; } class B extends A { }')).toBe('Node')
  })

  it('falls back to the default imports of the editor', () => {
    const source = 'class A { Object o = Gadget.make(); }'
    const defaultImports = new Map([['Gadget', 'io.example.Gadget']])
    const model = createJavaTypeModel(source, { defaultImports })
    const from = source.indexOf('Gadget')
    model.typeOf({ from, to: from + 13 })
    expect(model.missingTypes()).toContain('io.example.Gadget')
  })
})

describe('source text for a type', () => {
  const format = (source: string, options = {}): [string, string[]] => {
    const { model, range } = marked(source, options)
    const type = model.typeOf(range)!
    return [model.format(type, range.from), model.importsFor(type, range.from)]
  }

  it.each([
    ['Object o = «new HashMap<String, int[]>()»;', 'HashMap<String, int[]>', ['java.util.HashMap']],
    ['Map<String, Integer> m = null; Object o = «m.entrySet()»;', 'Set<Map.Entry<String, Integer>>', ['java.util.Map', 'java.util.Set']],
    ['List<? extends Number> l = null; Object o = «l.get(0)»;', 'Number', []],
    ['List<? extends Number> l = null; Object o = «l.subList(0, 1)»;', 'List<? extends Number>', ['java.util.List']],
    ['List<?> l = null; Object o = «l.get(0)»;', 'Object', []],
    ['Object o = «new Comparator<String>() { public int compare(String a, String b) { return 0; } }»;', 'Comparator<String>', ['java.util.Comparator']],
  ])('is legal in a declaration for %s', (statement, type, imports) => {
    expect(format(inMethod(statement))).toEqual([type, imports])
  })

  it('names a class the way the place requires', () => {
    expect(format('import java.util.Map; class A { void f(Map<A, A> m) { Object o = «m.entrySet().iterator().next()»; } }')).toEqual(['Map.Entry<A, A>', []])
    expect(format('import java.util.Map.Entry; import java.util.*; class A { void f(Map<A, A> m) { Object o = «m.entrySet()»; } }')).toEqual(['Set<Entry<A, A>>', []])
    const cache = (name: string) => `import java.util.*; class A extends ${name}<A, A> { void f() { Object o = «entrySet().iterator().next()»; } }`
    // `LinkedHashMap` has an `Entry` of its own that nobody else can use.
    expect(['HashMap', 'LinkedHashMap', 'TreeMap'].map((name) => format(cache(name))[0])).toEqual(['Entry<A, A>', 'Map.Entry<A, A>', 'Map.Entry<A, A>'])
    expect(format('class A { static class List { } Object o = «Arrays.asList(1)»; }')).toEqual(['java.util.List<Integer>', []])
    expect(format('class A { class B { } } class C { Object o = «new A().new B()»; }')).toEqual(['A.B', []])
  })
})

describe('helpers for generic types', () => {
  const model = createJavaTypeModel('class A implements Iterable<String> { }')
  const type = (name: string) => model.resolveType(name, 0)!

  it('see a type as one of its supertypes', () => {
    expect(text(model.asSuper(type('ArrayList<Integer>'), 'java.util.Collection'))).toBe('Collection<Integer>')
    expect(model.asSuper(type('ArrayList<Integer>'), 'java.util.Set')).toBeNull()
  })

  it.each([['int[][]', 'int[]'], ['List<String>', 'String'], ['A', 'String'], ['Set<? extends Number>', 'Number'], ['List', 'Object'], ['Map<A, A>', null]])('find the element of %s', (name, element) => {
    expect(text(model.iterableElement(type(name)))).toBe(element)
  })

  it('describe a functional interface', () => {
    const signature = model.functionalSignature(type('Comparator<int[]>'))!
    expect([signature.parameters.map(text), text(signature.returnType)]).toEqual([['int[]', 'int[]'], 'int'])
    expect(model.functionalSignature(type('List<String>'))).toBeNull()
  })

  it('type text that is not in the file', () => {
    const { model: other, position } = at(inMethod('List<String> list = new ArrayList<>(); ¦'))
    expect(text(other.typeOfExpression('list.get(0).length()', position))).toBe('int')
    expect(other.typeOfExpression('later.size()', position)).toBeNull()
    expect(text(other.resolveType('Map.Entry<String, int[]>[]', position))).toBe('Entry<String, int[]>[]')
  })
})
