import { describe, expect, it } from 'vitest'

import { javaPlaceAt } from '../../../src/completions/position'

function place(marked: string) {
  const position = marked.indexOf('|')
  return javaPlaceAt(marked.replace('|', ''), position)
}

const inMethod = (code: string) => `class A { int size; void f(int[] nums, String s) { ${code} } }`

function keywords(marked: string): string[] {
  const found = place(marked)
  return found && 'keywords' in found ? [...found.keywords].sort() : []
}

describe('the place of a word in Java code', () => {
  it.each([
    ['|', 'member'],
    ['class A { | }', 'member'],
    ['class A { int size; pri| }', 'member'],
    ['class A { @Override pub| }', 'member'],
    ['class A { static | }', 'member'],
    ['class A { int f(|) { } }', 'type'],
    ['class A { int f(int a, |) { } }', 'type'],
    ['class A { void f() throws | { } }', 'type'],
    ['class A extends | { }', 'type'],
    ['class A { List<|> list; }', 'type'],
    [inMethod('|'), 'statement'],
    [inMethod('if (s == null) |'), 'statement'],
    [inMethod('if (s == null) return; else |'), 'statement'],
    [inMethod('for (int n : nums) |'), 'statement'],
    [inMethod('switch (size) { case 1: | }'), 'statement'],
    [inMethod('Runnable r = () -> { | };'), 'statement'],
    [inMethod('return |;'), 'expression'],
    [inMethod('int total = |;'), 'expression'],
    [inMethod('f(nums, |);'), 'expression'],
    [inMethod('int total = size + |;'), 'expression'],
    [inMethod('int total = (int) |;'), 'expression'],
    [inMethod('nums[|] = 1;'), 'expression'],
    [inMethod('switch (size) { case 1 -> | }'), 'expression'],
    [inMethod('for (int n : |) { }'), 'expression'],
    [inMethod('s.|'), 'dot'],
    [inMethod('s\n  .trim().|'), 'dot'],
    [inMethod('list = new |'), 'constructor'],
    [inMethod('list.map(String::|)'), 'reference'],
    ['class A { @Te| void f() { } }', 'annotation'],
    ['import java.util.|;', 'import'],
  ])('reads %s as %s', (code, kind) => {
    expect(place(code)?.kind).toBe(kind)
  })

  it.each([
    [inMethod('int c|'), 'int'],
    [inMethod('List<Integer> l|'), 'List<Integer>'],
    [inMethod('Map<String, List<int[]>> m| = null;'), 'Map<String, List<int[]>>'],
    [inMethod('int left = 0, r|'), 'int'],
    [inMethod('for (String w| : words) { }'), 'String'],
    [inMethod('for (int i| = 0; ; ) { }'), 'int'],
    [inMethod('try { } catch (IOException e|) { }'), 'IOException'],
    [inMethod('if (s instanceof String t|) { }'), 'String'],
    ['class A { int f(int[] n|) { } }', 'int[]'],
    ['class A { private final int M| }', 'int'],
    ['class S| { }', null],
    ['enum Color { R| }', null],
    ['class A { void s| }', null],
    [inMethod('nums.forEach((left, r|) -> left);'), null],
    [inMethod('nums.forEach(n| -> n);'), null],
  ])('reads the word in %s as a new name', (code, type) => {
    expect(place(code)).toMatchObject({ kind: 'name', type })
  })

  it.each([
    '// a list|', '/* a list| */', '/** a list| */', 'String t = "a list|";', 'String t = "s.|";', 'int n = 12|;',
    'double d = 1.|;', 'long n = 0x1f|;', 'break |;',
  ])('has nothing to suggest in %s', (code) => {
    expect(place(inMethod(code))).toBeNull()
  })

  it.each([
    [inMethod('|'), true],
    [inMethod('while (true) { switch (size) { case 1: | } }'), true],
    ['class A { A(int size) { | } }', true],
    ['record A(int size) { A { | } }', true],
    ['class A { static { | } }', true],
    ['class A { @Override public final void f() { | } }', true],
    ['class A { int f() { | } }', undefined],
    ['class A { static <T> List<T> f() { | } }', undefined],
    [inMethod('nums.removeIf(n -> { | });'), undefined],
    ['class A { int f() { new Thread() { public void run() { | } }; } }', true],
  ])('knows whether %s can return a value', (code, returnsNothing) => {
    const found = place(code)
    expect(found && 'returnsNothing' in found ? found.returnsNothing : undefined).toBe(returnsNothing)
  })

  it('offers only the keywords that Java accepts there', () => {
    expect(keywords(inMethod('|'))).toEqual(expect.arrayContaining(['if', 'for', 'return', 'int', 'final']))
    for (const word of ['else', 'break', 'continue', 'case', 'catch', 'extends', 'private', 'instanceof']) {
      expect(keywords(inMethod('|'))).not.toContain(word)
    }
    expect(keywords(inMethod('if (s == null) { } |'))).toContain('else')
    expect(keywords(inMethod('if (s == null) return; |'))).toContain('else')
    expect(keywords(inMethod('for (int n : nums) { if (n > 0) { | } }'))).toEqual(expect.arrayContaining(['break', 'continue']))
    expect(keywords(inMethod('for (int n : nums) { r = () -> { | }; }'))).not.toContain('break')
    expect(keywords(inMethod('switch (size) { case 1: | }'))).toEqual(expect.arrayContaining(['break', 'case', 'default']))
    expect(keywords(inMethod('switch (size) { case 1: | }'))).not.toContain('continue')
    expect(keywords(inMethod('switch (size) { | }'))).toEqual(['case', 'default'])
    expect(keywords(inMethod('try { } |'))).toEqual(expect.arrayContaining(['catch', 'finally']))
    expect(keywords(inMethod('if (s |) { }'))).toEqual(['instanceof'])
    expect(keywords(inMethod('return |;'))).toEqual(['false', 'new', 'null', 'super', 'switch', 'this', 'true'])
    expect(keywords('class A |')).toEqual(['extends', 'implements'])
    expect(keywords('class A extends B |')).toEqual(['implements'])
    expect(keywords('interface A |')).toEqual(['extends'])
    expect(keywords('class A { void f() | }')).toEqual(['throws'])
    expect(keywords('class A { public static | }')).not.toContain('public')
  })
})
