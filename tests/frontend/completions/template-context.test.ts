import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { javaTemplateContext, type JavaTemplateContext } from '../../../src/completions/templates'

function contextAt(source: string): JavaTemplateContext {
  const position = source.indexOf('|')
  if (position < 0) throw new Error('Source must include a | cursor marker')
  const doc = source.slice(0, position) + source.slice(position + 1)
  return javaTemplateContext(EditorState.create({ doc }), position)
}

const inMethod = (code: string): string => `class Solution {\n  void test(int[] nums) {\n    ${code}\n  }\n}`

describe('Java template context', () => {
  it.each([
    'so|',
    '|',
    'int a = 1; so|',
    'int a = 1\n    so|',
    'nums[0]++\n    so|',
    'String s = "a" // note\n    so|',
    'if (nums[0] > 1) so|',
    'if (a) b(); else so|',
    'if (a) { b(); } else if (c) so|',
    'if (a) { so|',
    'if (a) { b(); } so|',
    'for (int i = 0; i < 3; i++) so|',
    'for (int num : nums) so|',
    'while (f(a, (b))) so|',
    'do so|',
    'outer: so|',
    'switch (a) { case 1: so| }',
    'switch (a) { case 1: b(); so| }',
    'switch (a) { default: so| }',
    'switch (a) { case 1 -> so| }',
    'switch (a) { case 1 -> { so| } }',
    'switch (a) { case 1 -> { b(); } default -> so| }',
    'list.forEach(x -> { so| });',
    'Runnable r = () -> { so| };',
    'Runnable r = new Runnable() { public void run() { so| } };',
    'int[] a = {1, 2}; so|',
    'int[] a = new int[]{1, 2}; so|',
    'int b = switch (a) { case 1 -> { so| } };',
    'foo(a, b;\n    so|',
    'int[] a = new int[3]\n    for (int num : nums) { so| }',
    'class Local { } so|',
    'try { so|',
    'try (Reader r = open(); Reader s = open()) { so|',
    'synchronized (this) { } so|',
  ])('starts a statement at %s', (code) => {
    expect(contextAt(inMethod(code))).toBe('statement')
  })

  it.each([
    'class Solution { te| }',
    'class Solution { int a = 1; te| }',
    'class Solution { int a = 1\n  te| }',
    'class Solution { int[] a = {1, 2}; te| }',
    'class Solution { void test() { } te| }',
    'class Solution { public static te| }',
    'class Solution { @Deprecated(since = "1") private te| }',
    'class Solution<T extends Comparable<T>> implements Runnable { te| }',
    'interface Shape { te| }',
    'record Point(int x, int y) { te| }',
    'enum Color { RED, GREEN; te| }',
    'enum Color { RED("r") { te| } }',
    'class Solution { Object a = new Comparator<int[]>() { te| }; }',
    'cl|',
    'import java.util.List;\npublic cl|',
  ])('starts a member at %s', (source) => {
    expect(contextAt(source)).toBe('member')
  })

  it.each([
    'x %= mo|',
    'int x = so|',
    'return so|',
    'return\n    so|',
    'foo(so|);',
    'foo(a, so|',
    'nums[so|]',
    'int x = a +\n    so|',
    'if (so|) { }',
    'for (int i = 0; i < so|; i++) { }',
    'list.forEach(x -> so|);',
    'Runnable r = () -> so|',
    'int[] a = {so|};',
    'int[][] a = {{1}, {so|}};',
    'int b = switch (a) { case 1 -> so| };',
    'boolean b = a ? c : so|',
    'switch (a) { case so| }',
    'new so|',
    '(int) so|',
  ])('continues an expression at %s', (code) => {
    expect(contextAt(inMethod(code))).toBe('expression')
  })

  it('continues an expression in a field initializer and an annotation', () => {
    expect(contextAt('class Solution { int a = so|; }')).toBe('expression')
    expect(contextAt('class Solution { @SuppressWarnings({so|}) int a; }')).toBe('expression')
  })

  it.each([
    'object.so|',
    'object\n      .so|',
    'object::so|',
    '@so|',
    '10|',
    '// so|',
    '/* so|',
    'String s = "so|";',
    'String s = """\n      so|',
    "char c = 'so|",
  ])('has no template at %s', (code) => {
    expect(contextAt(inMethod(code))).toBe('none')
  })

  it('has no template in imports and among enum constants', () => {
    expect(contextAt('import ja|')).toBe('none')
    expect(contextAt('package a|')).toBe('none')
    expect(contextAt('enum Color { RED, so| }')).toBe('none')
  })
})
