import { java } from '@codemirror/lang-java'
import { indentUnit } from '@codemirror/language'
import { describe, expect, it } from 'vitest'

import { javaAutoImports } from '../../../src/editor/auto-import'
import { applyCompletionState, labels } from './helpers'

const extensions = [java(), indentUnit.of('    '), javaAutoImports]

/** The document after a row was accepted, with the cursor in it. */
function accept(source: string, label: string): string {
  const { doc, selection } = applyCompletionState(source, label, extensions)
  return `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}`
}

const node = (member: string) => `class Solution {
    static class Node implements Comparable<Node> {
        int cost;

        ${member}
    }
}
`
const overridden = (source: string) => labels(source).filter((label) => label.endsWith('{…}'))

describe('methods to implement or override', () => {
  const compareTo = 'compareTo(Node o) {…}'
  const implemented = node(`@Override
        public int compareTo(Node o) {
            |
        }`)

  it.each([
    'comp|', '@Override\n        comp|', '@Override comp|', 'public comp|', 'public int c|', 'public int comp|',
    '@Override\n        public int comp|',
  ])('writes only what is missing of `%s`', (typed) => {
    expect(accept(node(typed), compareTo)).toBe(implemented)
  })

  it('keeps other annotations and modifiers', () => {
    expect(accept(node('@SuppressWarnings("a;{b}")\n        final int comp|'), compareTo)).toBe(node(`@SuppressWarnings("a;{b}")
        @Override
        public final int compareTo(Node o) {
            |
        }`))
  })

  it('puts what the class must have first, then what every object has', () => {
    expect(overridden(node('co|'))[0]).toBe(compareTo)
    expect(overridden(node('public t|'))).toEqual(
      expect.arrayContaining([compareTo, 'toString() {…}', 'equals(Object obj) {…}', 'hashCode() {…}']))
    expect(overridden(node('x|'))).toHaveLength(4)
  })

  it.each([
    ['another type is written', 'long comp|'],
    ['it would be private', 'private int comp|'],
    ['it would be static', 'static int comp|'],
    ['its access would be weaker', 'protected int comp|'],
    ['the name of a method is changed', 'public int comp|(Node o) { return 0; }'],
    ['the class has it already', 'comp|\n        public int compareTo(Node o) { return 0; }'],
  ])('leaves a method out when %s', (_reason, typed) => {
    expect(overridden(node(typed))).not.toContain(compareTo)
  })

  it('offers nothing where a variable is named, nor in an interface', () => {
    expect(overridden('class Solution {\n  void solve() {\n    int hash|\n  }\n}')).toEqual([])
    expect(overridden('class Solution {\n  interface Cost extends Comparable<Cost> {\n    comp|\n  }\n}')).toEqual([])
  })

  it('substitutes type arguments in an anonymous class and gives a body on one line lines of its own', () => {
    const expected = `import java.util.Comparator;

class Solution {
    Comparator<int[]> order = new Comparator<int[]>() {
        @Override
        public int compare(int[] o1, int[] o2) {
            |
        }
    };
}
`
    const source = (body: string) => (
      `import java.util.Comparator;\n\nclass Solution {\n    Comparator<int[]> order = new Comparator<int[]>() {${body}};\n}\n`)
    expect(accept(source(' comp| '), 'compare(int[] o1, int[] o2) {…}')).toBe(expected)
    expect(accept(source(' public int comp| '), 'compare(int[] o1, int[] o2) {…}')).toBe(expected)
  })

  it('imports the types of the signature', () => {
    const result = accept('class Row implements Iterable<Integer> {\n    it|\n}\n', 'iterator() {…}')
    expect(result).toBe('import java.util.Iterator;\n\nclass Row implements Iterable<Integer> {\n    @Override\n    public Iterator<Integer> iterator() {\n        |\n    }\n}\n')
  })

  it('keeps the access and the type parameters of a method of this file', () => {
    const shapes = (member: string) => `class Solution {
    static abstract class Shape {
        abstract double area(int scale);
        protected abstract <T extends Comparable<T>> T largest(T first, int... rest);
        void draw() { }
        final void drop() { }
        private void drain() { }
        static void drive() { }
    }
    static class Square extends Shape {
        ${member}
    }
}
`
    expect(accept(shapes('ar|'), 'area(int scale) {…}')).toBe(shapes('@Override\n        double area(int scale) {\n            |\n        }'))
    expect(accept(shapes('lar|'), 'largest(T first, int... rest) {…}')).toBe(shapes(
      '@Override\n        protected <T extends Comparable<T>> T largest(T first, int... rest) {\n            |\n        }'))
    expect(overridden(shapes('void dr|'))).toEqual(['draw() {…}'])
  })

  it('names what a library class inherits as a file has to, below what every object has', () => {
    const source = 'import java.util.*;\n\nclass Cache extends LinkedHashMap<Integer, Integer> {\n    protected boolean rem|\n}\n'
    expect(accept(source, 'removeEldestEntry(Map.Entry<Integer, Integer> eldest) {…}'))
      .toContain('    @Override\n    protected boolean removeEldestEntry(Map.Entry<Integer, Integer> eldest) {\n        |\n    }\n')
  })

  it('offers the methods of an enum constant without those that every enum has', () => {
    const source = 'class Solution {\n  enum Step {\n    ADD {\n      a|\n    };\n    abstract int apply(int value);\n  }\n}\n'
    expect(overridden(source)).toEqual(['apply(int value) {…}', 'toString() {…}'])
  })
})
