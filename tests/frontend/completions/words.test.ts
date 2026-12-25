import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { javaVariableNames } from '../../../src/completions/names'
import { applyCompletion, complete, completeWithLookup, labels, projectType, projectTypes, ranked, shownLabel } from './helpers'

const inMethod = (code: string) => `class Solution {
    int size;
    void solve(int[] nums, int count) {
        ${code}
    }
    int helper(int value) { return value; }
}`

describe('variables', () => {
  it('offers what is in scope, the nearest declaration first', () => {
    const source = inMethod('for (int index = 0; index < 3; index++) { int inner = 1; }\n        int total = 0;\n        |')
    const variables = complete(source, true)!.options.filter((option) => option.type === 'variable')
    expect(variables.map((option) => [option.label, option.detail]))
      .toEqual([['total', 'int'], ['count', 'int'], ['nums', 'int[]'], ['size', 'int']])
    const boosts = variables.map((option) => option.boost!)
    expect(boosts).toEqual([...boosts].sort((left, right) => right - left))
  })

  it('leaves out variables of other methods and classes', () => {
    const options = labels('class A { void f() { int first = 1; } void g(int second) { | } static class Node { int third; } }', true)
    expect(options).toContain('second')
    expect(options).not.toContain('first')
    expect(options).not.toContain('third')
  })
})

describe('names for new variables', () => {
  it.each([
    ['int', ['i']],
    ['List<Integer>', ['list', 'integers']],
    ['PriorityQueue<int[]>', ['pq', 'priorityQueue', 'queue', 'ints']],
    ['Map<String, Integer>', ['map']],
    ['TreeNode', ['treeNode', 'node']],
    ['StringBuilder', ['sb', 'stringBuilder', 'builder']],
    ['String[]', ['strings', 'arr']],
    ['int[]', ['nums', 'ints', 'arr']],
    ['var', []],
  ])('suggests names for %s', (type, names) => {
    expect(javaVariableNames(type, new Set())).toEqual(names)
  })

  it('numbers a name that is taken', () => {
    expect(javaVariableNames('int', new Set(['i']))).toEqual(['i1'])
    expect(labels(inMethod('StringBuilder sb = null;\n        StringBuilder s|'))).toContain('sb1')
  })

  it('offers only names where a variable is declared, and nothing for a method or a class', () => {
    expect(labels(inMethod('List<Integer> l|'))).toEqual(['list', 'integers'])
    expect(complete('class Solution { public int cou|(int[] nums) { return 0; } }')).toBeNull()
    expect(complete('class Solution { void cou| }')).toBeNull()
    expect(complete('class Sol| { }')).toBeNull()
  })
})

describe('keywords', () => {
  it('leaves out those that cannot stand there', () => {
    expect(labels(inMethod('e|'))).not.toContain('extends')
    expect(labels('class Solution { r| }')).not.toContain('return')
    expect(labels(inMethod('return t|;'))).toEqual(expect.arrayContaining(['true', 'this']))
    expect(labels(inMethod('return t|;'))).not.toContain('try')
  })
})

describe('a word that is typed in full', () => {
  it('closes the popup unless a longer suggestion begins with it', () => {
    expect(complete(inMethod('return size|;'))).toBeNull()
    expect(complete(inMethod('int sizeLimit = 1; return size|;'))).not.toBeNull()
    expect(complete(inMethod('return size|;'), true)).not.toBeNull()
    const { validFor } = complete(inMethod('return si|;'))!
    const valid = (text: string) => (validFor as Exclude<typeof validFor, RegExp | undefined>)(text, 0, 0, EditorState.create())
    expect(valid('siz')).toBe(true)
    expect(valid('size')).toBe(false)
  })
})

describe('types', () => {
  it('offers the types of the file, the imported ones, and the catalog', () => {
    const { options } = complete('import com.example.Graph;\nclass Solution { static class Trie { } void solve() { | } }', true)!
    expect(options.map((option) => option.label)).toEqual(expect.arrayContaining(['Trie', 'Graph', 'List', 'String']))
    expect(options.filter((option) => option.label === 'List').map((option) => option.detail)).toEqual(['java.util'])
  })

  it('offers only exceptions after throws', () => {
    const options = labels('class Solution { void solve() throws | { } }', true)
    expect(options).toContain('IOException')
    expect(options).not.toContain('List')
  })

  const firstType = (source: string) => {
    const typed = /(\w*)\|/.exec(source)![1]
    const rated = [...complete(source)!.options].sort((left, right) => (right.boost ?? 0) - (left.boost ?? 0))
    return rated.find((option) => option.type === 'type' && option.label.startsWith(typed))!.label
  }
  const inBody = (code: string, returnType = 'void') => (
    `class Solution { ${returnType} solve(List<Integer> list, int[] nums) {\n${code}\n} }`)

  it.each([
    // A statement calls a class of static methods for what it does, or declares a variable.
    [inBody('Ar|'), 'Arrays'],
    [inBody('Co|'), 'Collections'],
    [inBody('Ma|'), 'Map'],
    // A value is what a static member gives.
    [inBody('return Ar|', 'int[]'), 'Arrays'],
    [inBody('return Ma|', 'int'), 'Math'],
    [inBody('return Ma|', 'Map<String, String>'), 'Map'],
    [inBody('int size = 1 + Ma|'), 'Math'],
    [inBody('if (C|)'), 'Character'],
    [inBody('IntStream stream = In|'), 'IntStream'],
    [inBody('int last = In|'), 'Integer'],
    [inBody('var set = list.stream().collect(Coll|)'), 'Collectors'],
    [inBody('Arrays.sort(new Integer[0], Co|)'), 'Comparator'],
    // Interfaces are implemented, classes are extended.
    ['class Node implements Comp| { }', 'Comparable'],
    ['class Node implements I| { }', 'Iterable'],
    ['class Node { <T extends C|> void sort() { } }', 'Comparable'],
    ['class Solution { interface Base { } static class Basic { } class Node extends Ba| { } }', 'Basic'],
    ['class Solution { interface Base { } static class Basic { } class Node implements Ba| { } }', 'Base'],
    ['class Solution { interface Base { } static class Basic { } interface Node extends Ba| { } }', 'Base'],
    // Only exceptions that a caller must know about are declared.
    ['class Solution { void solve() throws I| { } }', 'IOException'],
  ])('puts the one that fits first in %s', (source, expected) => {
    expect(firstType(source)).toBe(expected)
  })

  it('puts `this` before `throw` where a statement starts', () => {
    const order = ranked(complete('class Solution { int size; Solution(int size) {\nt|\n} }')).filter((label) => /^th(?:is|row)$/.test(label))
    expect(order).toEqual(['this', 'throw'])
  })

  it('finds Map.Entry by its own name and imports the map', () => {
    const accepted = applyCompletion(inMethod('for (Ent|)'), 'Entry')
    expect(accepted).toMatch(/^import java\.util\.Map;\n\nclass Solution/)
    expect(accepted).toContain('for (Map.Entry)')
    expect(applyCompletion(`import java.util.*;\n${inMethod('Ent|')}`, 'Entry')).toBe(`import java.util.*;\n${inMethod('Map.Entry')}`)
    expect(applyCompletion(`import java.util.Map.Entry;\n${inMethod('Ent|')}`, 'Entry')).toBe(`import java.util.Map.Entry;\n${inMethod('Entry')}`)
    expect(applyCompletion(`class Entry { }\n${inMethod('Ent|')}`, 'Entry')).toBe(`class Entry { }\n${inMethod('Entry')}`)
  })

  it('completes an annotation with its import', () => {
    expect(applyCompletion('class SolutionTest { @Te| void solve() { } }', 'Test')).toContain('import org.junit.jupiter.api.Test;')
    expect(labels('class Solution { @|\n public String toString() { return ""; } }')).toContain('Override')
  })

  it.each([
    ['class SolutionTest { @|', 'Test'],
    ['class Solution { |', 'Deque'],
    ['class Solution { void solve() throws |', 'IOException'],
  ])('leaves Enter alone in %s once the whole name %s is typed, as typing brings the import', (before, name) => {
    const source = (typed: string) => `${before.replace('|', `${typed}|`)} }`
    expect(complete(source(name))).toBeNull()
    const result = complete(source(name.slice(0, -1)))!
    const state = EditorState.create({ doc: source(name).replace('|', '') })
    expect((result.validFor as (...parts: unknown[]) => boolean)(name, 0, 0, state)).toBe(false)
    expect(labels(source(name), true)).toContain(name)
  })
})

describe('import lines', () => {
  it('completes packages and the known types in them', () => {
    expect(labels('import java.|')).toEqual(expect.arrayContaining(['util', 'math', 'io']))
    expect(applyCompletion('import java.util.Arr|', 'ArrayList')).toBe('import java.util.ArrayList;')
    expect(applyCompletion('import java.util.Arr|;', 'ArrayList')).toBe('import java.util.ArrayList;')
    expect(labels('import java.util.|')).not.toContain('BigInteger')
    expect(applyCompletion('import BigI|', 'BigInteger')).toBe('import java.math.BigInteger;')
  })

  it('offers the static members behind a static import, of a class of the project too', async () => {
    const library = labels('import static java.lang.Math.|')
    expect(library).toEqual(expect.arrayContaining(['max', 'min', 'PI']))
    const Tools = projectType('example.Tools', { methods: ['static int sum(int[] values)', 'int size()'] })
    expect(ranked(await completeWithLookup('import static example.Tools.|', projectTypes(Tools)))).toEqual(['sum'])
  })
})

describe('matching and order', () => {
  it('matches a call by its bare name and shows the signature', () => {
    const option = complete(inMethod('hel|'))!.options.find((candidate) => candidate.label === 'helper')!
    expect(shownLabel(option)).toBe('helper(int value)')
  })

  it('puts values of the type that is asked for first', () => {
    const variables = (code: string) => complete(inMethod(code), true)!.options
      .filter((option) => option.type === 'variable').sort((left, right) => right.boost! - left.boost!).map((option) => option.label)
    expect(variables('String text = ""; int last = |;')[0]).toBe('count')
    expect(variables('String text = ""; int last = 0; String copy = |;')[0]).toBe('text')
  })

  it('offers the constants of an enum behind case that have no label yet', () => {
    const cases = (code: string) => ranked(complete(
      `class Solution { enum Dir { UP, DOWN, LEFT } int up; void f(Dir dir) { switch (dir) { ${code} } } }`, true))
    expect(cases('case |')).toEqual(['UP', 'DOWN', 'LEFT'])
    expect(cases('case UP, |')).toEqual(['DOWN', 'LEFT'])
    expect(cases('case UP: while (true) { break; } case DOWN: case L|')).toEqual(['LEFT'])
    expect(cases('case UP -> { switch (dir) { case |')).toEqual(['UP', 'DOWN', 'LEFT'])
  })

  it('puts members that the file already uses first', () => {
    const boost = (source: string, name: string) => complete(source)!.options.find((option) => option.label === name)!.boost!
    const plain = inMethod('String s = null; s.|')
    const used = inMethod('String s = null; s.repeat(2); s.|')
    expect(boost(plain, 'repeat')).toBeLessThan(boost(plain, 'length'))
    expect(boost(used, 'repeat')).toBeGreaterThan(boost(used, 'length'))
  })

  it.each([
    ['List<Integer> list', 'list.addAll(list); list.|', 'add', 'addAll'],
    ['Map<Integer, Integer> map', 'map.putAll(map); map.|', 'put', 'putAll'],
    ['Set<Integer> set', 'set.removeAll(set); set.|', 'remove', 'removeAll'],
  ])('keeps the common member in front of a longer name that the file uses: %s, %s', (parameter, code, name, longer) => {
    const order = complete(`class Solution { void f(${parameter}) { ${code} } }`)!.options
      .sort((left, right) => right.boost! - left.boost!).map((option) => option.label)
    expect(order.indexOf(name)).toBeLessThan(order.indexOf(longer))
  })
})
