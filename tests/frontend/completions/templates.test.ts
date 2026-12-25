import { indentUnit } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { java } from '../../../src/java-language'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import { expandJavaLiveTemplate } from '../../../src/completions/templates'
import { complete, labels, applyCompletion, expandPrintTemplateState, expandPrintTemplate } from './helpers'

/** What the loops of the offered `iter` choices declare, the most likely one first. */
function iterHeaders(source: string): string[] {
  return labels(source)
    .filter((label) => /^iter(?: \(|$)/.test(label))
    .map((label) => [...applyCompletion(source, label).matchAll(/for \(([^;:]* : .*)\) \{$/gm)].at(-1)![1])
}

function expandTestTemplate(source: string): { expanded: boolean, state: EditorState } {
  const marker = source.indexOf('|')
  if (marker < 0) throw new Error('Expansion source must include a | cursor marker')
  let state = EditorState.create({
    doc: `${source.slice(0, marker)}${source.slice(marker + 1)}`,
    extensions: [java()],
    selection: { anchor: marker },
  })
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) {
      state = state.update(spec).state
    },
  }
  return { expanded: expandJavaLiveTemplate(view as unknown as EditorView), state }
}

describe('a template in a line that is indented with tabs', () => {
  const unit = [java(), indentUnit.of('    ')]
  const inClass = (member: string) => `class A {\n\tint[] nums;\n${member}\n}\n`

  it.each([
    ['fori', '\t\tfo|', 'fori', '\t\tfor (int i = 0; i < nums.length; i++) {\n\t\t\t\n\t\t}'],
    ['iter', '\t\tite|', 'iter', '\t\tfor (int num : nums) {\n\t\t\t\n\t\t}'],
    ['a block', '\t\ttr|', 'try', '\t\ttry {\n\t\t\t\n\t\t}'],
    ['a block at another column', '\ttr|', 'try', '\t\ttry {\n\t\t\t\n\t\t}'],
    ['spaces in a file with tabs', '        tr|', 'try', '        try {\n            \n        }'],
  ])('continues with them: %s', (_name, line, label, expected) => {
    const method = (body: string) => inClass(`\tvoid f() {\n${body}\n\t}`)
    expect(applyCompletion(method(line), label, unit)).toBe(method(expected))
  })

  it('writes an overriding method with them', () => {
    expect(applyCompletion(inClass('\tequ|'), 'equals(Object obj) {…}', unit))
      .toContain('\n\t@Override\n\tpublic boolean equals(Object obj) {\n\t\t\n\t}\n')
  })
})

describe('lightweight Java completions', () => {
it('expands test when the initial syntax parse exceeds its time budget', () => {
    let now = 0
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 25)
    try {
      const result = expandTestTemplate(`class Solution {
  test|
}`)

      expect(result.expanded).toBe(true)
      expect(result.state.doc.toString()).toContain('@Test\n  public void ()')
      expect(expandTestTemplate(`class Solution {
  void helper() {
    test|
  }
}`).expanded).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })

it('expands the test live template at a class declaration', () => {
    const result = expandTestTemplate(`class Solution {
  test|
}`)

    expect(result.expanded).toBe(true)
    expect(result.state.doc.toString()).toBe(`import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class Solution {
  @Test
  public void () {
    assertThat()
  }
}`)
    expect(result.state.selection.main.empty).toBe(true)
    expect(result.state.selection.main.head).toBe(result.state.doc.toString().indexOf('()'))
  })

it('reuses existing test imports without duplicating them', () => {
    const result = expandTestTemplate(`import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class Solution {
  test|
}`)

    expect(result.expanded).toBe(true)
    expect(result.state.doc.toString()).toBe(`import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class Solution {
  @Test
  public void () {
    assertThat()
  }
}`)
  })

it('adds the assertion static import beside unrelated static imports', () => {
    const result = expandTestTemplate(`import java.util.List;

import static java.util.Collections.emptyList;

class Solution {
  test|
}`)

    expect(result.expanded).toBe(true)
    expect(result.state.doc.toString()).toContain('import org.junit.jupiter.api.Test;')
    expect(result.state.doc.toString()).toContain('import static org.assertj.core.api.Assertions.assertThat;')
    expect(result.state.doc.toString()).toContain('import static java.util.Collections.emptyList;')
  })

it('only expands test in a Java declaration context', () => {
    for (const source of [
      'class Solution { void helper() { test| } }',
      'class Solution { String text = "test|"; }',
      'class Solution { // test|\n}',
    ]) {
      const result = expandTestTemplate(source)
      expect(result.expanded).toBe(false)
      expect(result.state.doc.toString()).toBe(source.replace('|', ''))
    }
  })

it('offers the print live-template abbreviations', () => {
    const options = labels('class Solution { void test() { sout| } }')
    expect(options).toEqual(expect.arrayContaining(['sout', 'soutv']))
    expect(labels('class Solution { void test() { serr| } }')).toEqual(
      expect.arrayContaining(['serr', 'serrv']),
    )
  })

it('offers the test live template as a completion', () => {
    expect(labels('class Solution {\n  test|\n}')).toContain('test')
  })

it('expands print templates with a nearby variable and keeps linked fields', () => {
    const source = `class Solution {
  void test(int[] nums) {
    int last = nums.length - 1;
    soutv|
  }
}`
    expect(applyCompletion(source, 'soutv')).toBe(`class Solution {
  void test(int[] nums) {
    int last = nums.length - 1;
    System.out.println("last = " + last);
  }
}`)
    expect(applyCompletion(source, 'serrv')).toBe(`class Solution {
  void test(int[] nums) {
    int last = nums.length - 1;
    System.err.println("last = " + last);
  }
}`)
    expect(applyCompletion(source, 'sout')).toBe(`class Solution {
  void test(int[] nums) {
    int last = nums.length - 1;
    System.out.println();
  }
}`)
    expect(applyCompletion(source, 'serr')).toBe(`class Solution {
  void test(int[] nums) {
    int last = nums.length - 1;
    System.err.println();
  }
}`)
  })

it('expands the mod live template to the common modulo constant', () => {
    const source = `class Solution {
  void test() {
    mod|
  }
}`
    expect(labels(source)).toContain('mod')
    expect(applyCompletion(source, 'mod')).toBe(`class Solution {
  void test() {
    final int MOD = (int) 1e9 + 7;
  }
}`)

    const direct = expandPrintTemplate(source)
    expect(direct.expanded).toBe(true)
    expect(direct.source).toBe(`class Solution {
  void test() {
    final int MOD = (int) 1e9 + 7;
  }
}`)
  })

it('expands iter with an inferred element type and singular variable name', () => {
    const source = `class Solution {
  void test(List<Integer> nums) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'Integer num : nums',
    ])
    expect(labels(source)).toContain('iter')
    expect(applyCompletion(source, 'iter', indentUnit.of('    '))).toBe([
      'class Solution {',
      '  void test(List<Integer> nums) {',
      '    for (Integer num : nums) {',
      ' '.repeat(8),
      '    }',
      '  }',
      '}',
    ].join('\n'))
  })

it('selects the iterated expression first and derives char from String.toCharArray()', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(String s, List<Integer> list) {
    iter|
  }
}`)
    expect(result.expanded).toBe(true)
    expect(result.state.sliceDoc(result.state.selection.main.from, result.state.selection.main.to)).toBe('list')

    const updated = result.state.update(result.state.replaceSelection('s.toCharArray()')).state
    expect(updated.doc.toString()).toContain('for (char c : s.toCharArray())')
    expect(updated.selection.main.head).toBe(
      updated.doc.toString().indexOf('s.toCharArray()') + 's.toCharArray()'.length,
    )
  })

it('keeps the target active while typing a String.toCharArray() expression', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(String s, List<Integer> list) {
    iter|
  }
}`)
    let state = result.state.update(result.state.replaceSelection('s')).state
    for (const character of '.toCharArray()') {
      const head = state.selection.main.head
      state = state.update({
        changes: { from: head, insert: character },
        selection: { anchor: head + character.length },
        userEvent: 'input.type',
      }).state
    }

    expect(state.doc.toString()).toContain('for (char c : s.toCharArray())')
    expect(state.selection.main.head).toBe(
      state.doc.toString().indexOf('s.toCharArray()') + 's.toCharArray()'.length,
    )
  })

it('uses c for an unnamed char array while keeping descriptive plural names', () => {
    const source = `class Solution {
  void test(char[] input, char[] letters) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'char letter : letters',
      'char c : input',
    ])
  })

it('falls back to the element type when a plural target becomes a keyword', () => {
    const source = `class Solution {
  void test(char[] chars, char c, char c2, int[] nums) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'int num : nums',
      'char c3 : chars',
    ])
    expect(applyCompletion(source, 'iter (chars)')).toContain('for (char c3 : chars)')
  })

it('derives c from the fallback template and avoids enclosing loop names', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(String s) {
    for (char c : s.toCharArray()) {
      char c2 = c;
      iter|
    }
  }
}`)
    expect(result.state.doc.toString()).toContain('for (var item : items)')
    const updated = result.state.update(result.state.replaceSelection('s.toCharArray()')).state
    expect(updated.doc.toString()).toContain('for (char c3 : s.toCharArray())')
    expect(updated.selection.main.head).toBe(
      updated.doc.toString().lastIndexOf('s.toCharArray()') + 's.toCharArray()'.length,
    )
  })

it('renames the default when a target changes without changing its element type', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(List<String> names, List<String> users) {
    iter|
  }
}`)
    expect(result.state.doc.toString()).toContain('for (String user : users)')
    let state = result.state.update(result.state.replaceSelection('names')).state
    expect(state.doc.toString()).toContain('for (String name : names)')
    const targetFrom = state.doc.toString().indexOf('names', state.doc.toString().indexOf('for ('))
    state = state.update({ changes: { from: targetFrom, to: targetFrom + 5, insert: 'users' } }).state
    expect(state.doc.toString()).toContain('for (String user : users)')
  })

it('preserves a custom variable while continuing to infer its type', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(String s, List<Integer> list) {
    iter|
  }
}`)
    let state = result.state
    const variableFrom = state.doc.toString().indexOf('i : list')
    state = state.update({ changes: { from: variableFrom, to: variableFrom + 1, insert: 'custom' } }).state
    const targetFrom = state.doc.toString().indexOf('list)', state.doc.toString().indexOf('for ('))
    state = state.update({ changes: { from: targetFrom, to: targetFrom + 4, insert: 's.toCharArray()' } }).state
    expect(state.doc.toString()).toContain('for (char custom : s.toCharArray())')
  })

it('preserves a custom type while continuing to infer the variable name', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(String s, List<Integer> list) {
    iter|
  }
}`)
    let state = result.state
    const typeFrom = state.doc.toString().indexOf('Integer i :')
    state = state.update({ changes: { from: typeFrom, to: typeFrom + 7, insert: 'var' } }).state
    const targetFrom = state.doc.toString().indexOf('list)', state.doc.toString().indexOf('for ('))
    state = state.update({ changes: { from: targetFrom, to: targetFrom + 4, insert: 's.toCharArray()' } }).state
    expect(state.doc.toString()).toContain('for (var c : s.toCharArray())')
  })

it('offers separate iter choices and recomputes type and variable defaults', () => {
    const source = `class Solution {
  void test(List<Integer> nums, String[] names, Map<String, Integer> counts) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'String name : names',
      'Integer num : nums',
    ])
    expect(labels(source)).toEqual(expect.arrayContaining(['iter (names)', 'iter (nums)']))
    expect(applyCompletion(source, 'iter (names)')).toContain('for (String name : names)')
    expect(applyCompletion(source, 'iter (nums)')).toContain('for (Integer num : nums)')
    expect(applyCompletion(source, 'iter (names)')).not.toContain('for (Map<String, Integer>')
  })

it('uses an editable var fallback when no iterable is visible', () => {
    const result = expandPrintTemplate(`class Solution {
  void test() {
    iter|
  }
}`, indentUnit.of('    '))
    expect(result.expanded).toBe(true)
    expect(result.source).toBe([
      'class Solution {',
      '  void test() {',
      '    for (var item : items) {',
      ' '.repeat(8),
      '    }',
      '  }',
      '}',
    ].join('\n'))
  })

it('keeps iter candidates scoped and honors local shadowing', () => {
    const source = `class Solution {
  List<Integer> values;
  void test(List<String> values) {
    List<Long> ids = new ArrayList<>();
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'Long id : ids',
      'String value : values',
    ])
  })

it('infers collection and array element types from common Java declaration forms', () => {
    const source = `class Solution {
  void test(Collection<String> names, int values[], int[][] matrix) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'int[] ints : matrix',
      'int value : values',
      'String name : names',
    ])
  })

it('recognizes a fully-qualified generic iterable declaration', () => {
    const source = `class Solution {
  void test(java.util.List<String> names) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'String name : names',
    ])
  })

it('keeps explicit declaration types authoritative over iterable initializers', () => {
    const source = `class Solution {
  void test() {
    List values = new ArrayList<String>();
    Object other = new ArrayList<String>();
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'Object value : values',
    ])
  })

it('retains array suffixes before the loop variable name', () => {
    const source = `class Solution {
  void test(int[] values) {
    for (int[] arr = values; arr != null; arr = null) {
      iter|
    }
  }
}`
    expect(iterHeaders(source)).toEqual([
      'int i : arr',
      'int value : values',
    ])
  })

it('limits classic loop variables to a braced loop', () => {
    const source = `class Solution {
  void test(int[] values) {
    for (int[] arr = values; arr != null; arr = null) {
    }
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'int value : values',
    ])
  })

it('keeps spacing in nested wildcard element types', () => {
    const source = `class Solution {
  void test(List<List<? extends Number>> groups) {
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'List<? extends Number> group : groups',
    ])
    expect(applyCompletion(source, 'iter')).toContain('for (List<? extends Number> group : groups)')
  })

it('ignores iterable-looking declarations inside comments and literals', () => {
    const source = `class Solution {
  List<Integer> values;
  void test() {
    String text = "List<String> values;";
    // List<Double> values;
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'Integer value : values',
    ])
    expect(expandPrintTemplate(`class Solution {
  void test() {
    String text = "iter|";
  }
}`).expanded).toBe(false)
  })

it('infers var initializers for generic collections and nested arrays', () => {
    const source = `class Solution {
  void test() {
    var values = new ArrayList<Integer>();
    var matrix = new int[2][3];
    iter|
  }
}`
    expect(iterHeaders(source)).toEqual([
      'int[] ints : matrix',
      'Integer value : values',
    ])
  })

it('avoids an enhanced-for variable already active in the loop body', () => {
    const source = `class Solution {
  void test(List<Integer> nums) {
    for (Integer num : nums) {
      iter|
    }
  }
}`
    expect(iterHeaders(source)).toEqual([
      'Integer num2 : nums',
    ])
    expect(applyCompletion(source, 'iter')).toContain('for (Integer num2 : nums)')
  })

it('uses an editable value placeholder when no variable is in scope', () => {
    expect(applyCompletion('class Solution { void test() { soutv| } }', 'soutv')).toBe(
      'class Solution { void test() { System.out.println("value = " + value); } }',
    )
  })

it('does not duplicate a semicolon already following the abbreviation', () => {
    expect(applyCompletion('class Solution { void test() { sout|; } }', 'sout')).toBe(
      'class Solution { void test() { System.out.println(); } }',
    )
  })

it('expands an indented abbreviation directly on Tab', () => {
    const result = expandPrintTemplate(`class Solution {
  void test(int[] nums) {
    soutv|
  }
}`)
    expect(result.expanded).toBe(true)
    expect(result.source).toBe(`class Solution {
  void test(int[] nums) {
    System.out.println("nums = " + nums);
  }
}`)
  })

it('keeps the variable name and expression linked while editing the snippet field', () => {
    const result = expandPrintTemplateState(`class Solution {
  void test(int[] nums) {
    soutv|
  }
}`)
    expect(result.expanded).toBe(true)
    const field = result.state.selection.main
    expect(result.state.sliceDoc(field.from, field.to)).toBe('nums')
    expect(result.state.selection.ranges).toHaveLength(2)
    const updated = result.state.update(result.state.replaceSelection('values')).state
    expect(updated.doc.toString()).toContain('System.out.println("values = " + values);')
  })

it('does not expand inside a larger identifier', () => {
    const result = expandPrintTemplate('class Solution { void test() { sout|t } }')
    expect(result.expanded).toBe(false)
    expect(result.source).toBe('class Solution { void test() { soutt } }')
  })

it('keeps direct expansion out of comments, literals, and property expressions', () => {
    for (const source of [
      'class Solution { void test() { // sout|\n } }',
      'class Solution { void test() { String value = "sout|"; } }',
      'class Solution { void test() { object.sout| } }',
    ]) {
      const result = expandPrintTemplate(source)
      expect(result.expanded).toBe(false)
      expect(result.source).toBe(source.replace('|', ''))
    }
  })

it('offers no members of an unknown chain', () => {
    expect(complete('class Solution { void test() { unknown.chain.| } }')).toBeNull()
  })

it('iterates array-initialized constant fields with a lower-camel singular name', () => {
    const source = `class Solution {
    final int[][] WAYS = new int[][] {{0, 1}, {0, -1}, {1, 0 }, {-1, 0}};

    private long dfsIsland(int[][] grid, int i, int j) {
        long sum = grid[i][j];
        grid[i][j] = 0;
        iter|
        return sum;
    }
}`
    expect(iterHeaders(source)).toEqual([
      'int[] ints : grid',
      'int[] way : WAYS',
    ])
    expect(applyCompletion(source, 'iter (WAYS)')).toContain('for (int[] way : WAYS) {')

    // Typing the field over the default target re-infers the loop variable.
    const result = expandPrintTemplateState(source)
    expect(result.state.sliceDoc(result.state.selection.main.from, result.state.selection.main.to)).toBe('grid')
    const updated = result.state.update(result.state.replaceSelection('WAYS')).state
    expect(updated.doc.toString()).toContain('for (int[] way : WAYS) {')
    expect(labels(source.replace('iter|', 'WAY|'))).toContain('WAYS')
  })

it('collects brace-initialized array declarations and singularizes constant names', () => {
    const source = `class Solution {
    static final int[][] DIRECTIONS = {{0, 1}, {1, 0}};
    private static final int[][] DIRS = new int[][]{{0, 1}, {1, 0}};
    static final String[] MAX_VALUES = {"a", "b"}, DP = {};
    void test() {
        int[] first = {1, 2}, second = {3};
        iter|
    }
}`
    expect(iterHeaders(source)).toEqual([
      'int i : second',
      'int i : first',
      'String s : DP',
      'String maxValue : MAX_VALUES',
      'int[] dir : DIRS',
      'int[] direction : DIRECTIONS',
    ])
  })

it.each([
    ['a statement', 'class S { void f(int[] nums) { | } }', ['sout', 'soutv', 'serr', 'serrv', 'mod', 'iter'], ['test']],
    ['the statement after a condition', 'class S { void f(int[] nums) { if (nums[0] > 1) | } }', ['sout', 'iter'], ['test']],
    ['a lambda body without braces', 'class S { void f(List<String> xs) { xs.forEach(x -> |) } }', ['sout', 'soutv'], ['iter', 'mod', 'test']],
    ['a type body', 'class S { | }', ['test', 'mod'], ['sout', 'iter']],
    ['a declaration after modifiers', 'class S { private | }', [], ['sout', 'iter', 'mod', 'test']],
    ['the top level of the file', 'class S {}\n|', [], ['sout', 'iter', 'mod', 'test']],
    ['an expression', 'class S { void f(int x) { x %= | } }', [], ['sout', 'iter', 'mod', 'test']],
    ['an argument', 'class S { void f(int x) { f(|) } }', [], ['sout', 'iter', 'mod', 'test']],
  ])('offers in %s only the templates that fit', (_place, source, fitting, others) => {
    for (const key of [...fitting, ...others]) {
      const typed = source.replace('|', `${key}|`)
      expect([key, labels(typed).some((label) => label.split(' ')[0] === key)]).toEqual([key, fitting.includes(key)])
      expect([key, expandPrintTemplate(typed).expanded]).toEqual([key, fitting.includes(key)])
    }
  })

it('expands a template after other code on its line', () => {
    const expand = (code: string) => expandPrintTemplate(`class S { void f(int n) { ${code} } }`).source.slice(26, -4)
    expect(expand('if (n > 1) sout|')).toBe('if (n > 1) System.out.println();')
    expect(expand('n += 1; soutv|')).toBe('n += 1; System.out.println("n = " + n);')
    expect(expand('switch (n) { case 1: serr| }')).toBe('switch (n) { case 1: System.err.println(); }')
    expect(expand('run(() -> sout|);')).toBe('run(() -> System.out.println());')
  })

it('lists iter choices in the order Tab picks them', () => {
    const source = 'class S { void f(String[] alpha, int[][] grid) { int[] beta = {}; iter| } }'
    const choices = complete(source)!.options.filter(({ label }) => label.startsWith('iter'))
      .sort((left, right) => (right.boost ?? 0) - (left.boost ?? 0))
    expect(choices.map(({ label }) => label)).toEqual(['iter (beta)', 'iter (grid)', 'iter (alpha)'])
    expect(expandPrintTemplate(source).source).toContain('for (int i : beta)')
  })

it('sees the parameters of the lambdas around it', () => {
    const inLambda = (parameters: string, code: string) => expandPrintTemplate(
      `class S { void f(List<Integer> nums) { run(${parameters} -> { ${code} }); } }`,
    ).source
    expect(inLambda('num', 'iter|')).toContain('for (Integer num2 : nums)')
    expect(inLambda('num', 'soutv|')).toContain('println("num = " + num);')
    expect(inLambda('(first, int[] second)', 'soutv|')).toContain('println("second = " + second);')
    expect(inLambda('num -> 1); run(other', 'soutv|')).toContain('println("other = " + other);')
    expect(expandPrintTemplate('class S { void f(int n) { switch (n) { case ONE -> { soutv| } } } }').source)
      .toContain('println("n = " + n);')
  })

it.each([
    ['fori', 'f(int[] nums) { fori| }', 'for (int i = 0; i < nums.length; i++) {'],
    ['fori', 'f(String s) { int n = s.length(); fori| }', 'for (int i = 0; i < n; i++) {'],
    ['fori', 'f(int[][] grid) { for (int i = 0; i < grid.length; i++) { fori| } }', 'for (int j = 0; j < grid[i].length; j++) {'],
    ['fori', 'f(int[] a, List<Integer> b) { for (int i = 0; i < a.length; i++) { fori| } }', 'for (int j = 0; j < b.size(); j++) {'],
    ['itar', 'f(String[] words, List<Integer> list) { itar| }', 'for (int i = 0; i < words.length; i++) {\n  String word = words[i];'],
    ['ritar', 'f(int[] nums) { ritar| }', 'for (int i = nums.length - 1; i >= 0; i--) {\n  int num = nums[i];'],
    ['itli', 'f(List<int[]> edges, int[] nums) { itli| }', 'for (int i = 0; i < edges.size(); i++) {\n  int[] edge = edges.get(i);'],
    ['itar', 'f(int[] arr) { itar| }', 'for (int i = 0; i < arr.length; i++) {\n  int j = arr[i];'],
    ['ritar', 'f(Integer[] dp) { ritar| }', 'for (int i = dp.length - 1; i >= 0; i--) {\n  Integer j = dp[i];'],
    ['itli', 'f(List<Integer> list) { itli| }', 'for (int i = 0; i < list.size(); i++) {\n  Integer j = list.get(i);'],
    ['itar', 'f(int[][] grid) { for (int i = 0; i < 3; i++) { int[] row = grid[i]; itar| } }', 'for (int j = 0; j < row.length; j++) {\n  int k = row[j];'],
    ['mx', 'f(int limit) { int max = 0; int count = 0; mx| }', 'max = Math.max(max, );'],
    ['mn', 'f(int limit) { long cost = 9; for (int i = 0; i < 3; i++) { mn| } }', 'cost = Math.min(cost, );'],
    ['ifn', 'f(TreeNode root, int k) { ifn| }', 'if (root == null) {'],
    ['inn', 'f(TreeNode root) { TreeNode left = root.left; inn| }', 'if (left != null) {'],
    ['lst', 'f(int[] nums) { return lst|; }', 'return nums[nums.length - 1];'],
    ['toar', 'f(List<int[]> rows) { return toar|; }', 'return rows.toArray(new int[0][]);'],
    ['thr', 'f(int n) { if (n < 0) thr| }', 'if (n < 0) throw new  }'],
    ['St', 'f(St|) { }', 'f(String ) {'],
  ])('expands %s in %j', (_key, method, expected) => {
    const result = expandPrintTemplate(`class S { int ${method} }`)
    expect(result.expanded).toBe(true)
    expect(result.source).toContain(expected)
  })

it('expands declarations in a type body', () => {
    expect(expandPrintTemplate('class S {\n  psf|\n}').source).toBe('class S {\n  public static final \n}')
    expect(expandPrintTemplate('class S {\n  psvm|\n}').source)
      .toBe('class S {\n  public static void main(String[] args) {\n    \n  }\n}')
    expect(expandPrintTemplate('class S { void f() { psvm| } }').expanded).toBe(false)
  })

it('leaves a variable named like a template alone', () => {
    expect(expandPrintTemplate('class S { void f() { int mx = 0; mx| } }').expanded).toBe(false)
    expect(expandPrintTemplate('class S { void f() { int lst = 0; return lst|; } }').expanded).toBe(false)
  })

it('offers templates only when the code around has something for them', () => {
    const offered = labels('class S { void f(int k) { | } }', true)
    expect(offered).toEqual(expect.arrayContaining(['fori', 'iter', 'thr']))
    for (const key of ['itar', 'ritar', 'itli', 'ifn', 'inn', 'lst', 'mx', 'mn', 'St']) expect(offered).not.toContain(key)
  })

it.each([
    ['boxes', 'box'], ['matches', 'match'], ['indexes', 'index'], ['heroes', 'hero'], ['leaves', 'leaf'], ['cases', 'i'],
    ['houses', 'house'], ['courses', 'course'], ['cities', 'city'], ['nums1', 'num'], ['minCosts', 'minCost'],
    ['res', 'i'], ['ans', 'i'], ['status', 'i'], ['glasses', 'glass'],
  ])('calls an element of %s %s', (name, element) => {
    expect(expandPrintTemplate(`class S { void f(int[] ${name}) { iter| } }`).source).toContain(`for (int ${element} : ${name})`)
  })

it.each([
    ['List<String> list', 'String s : list'],
    ['List<String> list, String s', 'String str : list'],
    ['List<Integer> list', 'Integer i : list'],
    ['int[] arr, int i', 'int j : arr'],
    ['char[] arr', 'char c : arr'],
    ['int[][] grid', 'int[] ints : grid'],
    ['List<Player> list', 'Player player : list'],
    ['List<String> wordList', 'String word : wordList'],
    ['List<Player> winList', 'Player player : winList'],
    ['Set<Map.Entry<String, Integer>> set', 'Map.Entry<String, Integer> e : set'],
  ])('names the element of %s, which is no plural, after its type', (parameters, header) => {
    expect(expandPrintTemplate(`class S { class Player { } void f(${parameters}) { iter| } }`).source).toContain(`for (${header})`)
  })

it.each([
    ['List<int[]> edges', 'int[] edge : edges'],
    ['Queue<int[]> queue', 'int[] ints : queue'],
    ['SortedSet<String> names', 'String name : names'],
    ['Map<Integer, List<String>>[] maps', 'Map<Integer, List<String>> map : maps'],
  ])('declares the element type of %s', (parameter, header) => {
    expect(expandPrintTemplate(`class S { void f(${parameter}) { iter| } }`).source).toContain(`for (${header})`)
  })

it('iterates a variable declared with var', () => {
    const source = 'class S { void f(Map<Integer, String> map) { var entries = map.entrySet(); iter| } }'
    expect(expandPrintTemplate(source).source).toContain('for (Map.Entry<Integer, String> entry : entries)')
  })
})
