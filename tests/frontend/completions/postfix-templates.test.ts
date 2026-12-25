import type { Completion } from '@codemirror/autocomplete'
import { history, undo } from '@codemirror/commands'
import { indentUnit } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import {
  expandJavaPostfixTemplate,
  introduceVariableForTemplate,
  javaPostfixCompletions,
} from '../../../src/completions/templates'
import { introduceJavaVariableForTemplate } from '../../../src/editor/editing'
import { java } from '../../../src/java-language'
import { mutableEditorView } from '../editor/helpers'

const PARAMETERS = [
  'int[] nums', 'List<String> words', 'String s', 'TreeNode root', 'boolean ok', 'long big', 'int a', 'int b',
  'Map<Integer, List<String>> map', 'Object value',
].join(', ')

/** An editor whose method contains `body`, with the cursor at `|`. */
function harness(body: string) {
  const source = `import java.util.*;
class S {
    static class TreeNode { int val; TreeNode left, right; }
    int f(${PARAMETERS}) {
        ${body}
        return 0;
    }
    void nothing() {}
}`
  const cursor = source.indexOf('|')
  return mutableEditorView(EditorState.create({
    doc: source.replace('|', ''),
    selection: { anchor: cursor },
    extensions: [java(), history(), indentUnit.of('    '), introduceVariableForTemplate.of(introduceJavaVariableForTemplate)],
  }))
}

/** The code that replaced `body`, or null when nothing was expanded. */
function expand(body: string): string | null {
  const editor = harness(body)
  if (!expandJavaPostfixTemplate(editor.view)) return null
  const lines = editor.state().doc.toString().split('\n').slice(4, -4)
  return lines.map((line) => line.replace(/^ {8}/, '')).join('\n')
}

function offered(body: string): Completion[] {
  const { state } = harness(body)
  return [...javaPostfixCompletions(state(), state().selection.main.head)]
}

const keys = (body: string): string[] => offered(body).map(({ label }) => label)
const block = (header: string): string => `${header} {\n    \n}`

describe('Java postfix templates', () => {
  it.each([
    ['nums.fori|', block('for (int i = 0; i < nums.length; i++)')],
    ['words.fori|', block('for (int i = 0; i < words.size(); i++)')],
    ['s.fori|', block('for (int i = 0; i < s.length(); i++)')],
    ['a + b.fori|', block('for (int i = 0; i < a + b; i++)')],
    ['ok ? a : b.fori|', block('for (int i = 0; i < (ok ? a : b); i++)')],
    ['big.fori|', block('for (long i = 0; i < big; i++)')],
    ['nums.forr|', block('for (int i = nums.length - 1; i >= 0; i--)')],
    ['a.forr|', block('for (int i = a; i > 0; i--)')],
    ['words.for|', block('for (String word : words)')],
    ['words.iter|', block('for (String word : words)')],
    ['new int[]{a, b}.for|', block('for (int i : new int[]{a, b})')],
    ['map.entrySet().for|', block('for (Map.Entry<Integer, List<String>> e : map.entrySet())')],
    ['a < b && ok.if|', block('if (a < b && ok)')],
    ['words.isEmpty().while|', block('while (words.isEmpty())')],
    ['a < b.else|', block('if (a >= b)')],
    ['!(ok && a < b).else|', block('if (ok && a < b)')],
    ['ok && a < b.else|', block('if (!(ok && a < b))')],
    ['root.left.null|', block('if (root.left == null)')],
    ['map.get(a).nn|', block('if (map.get(a) != null)')],
  ])('writes the statement of %s around the expression', (body, expected) => {
    expect(expand(body)).toBe(expected)
  })

  it.each([
    ['s.length().return|', 'return s.length();'],
    ['s.length().sout|;', 'System.out.println(s.length());'],
    ['words.stream().map(w -> w + "}").toList().sout|', 'System.out.println(words.stream().map(w -> w + "}").toList());'],
    ['a + b.soutv|', 'System.out.println("a + b = " + (a + b));'],
    ['s.indexOf("\\\\").soutv|', 'System.out.println("s.indexOf(\\"\\\\\\\\\\") = " + s.indexOf("\\\\"));'],
    ['if (ok) s.sout|', 'if (ok) System.out.println(s);'],
    ['words.forEach(w -> w.length().sout|);', 'words.forEach(w -> System.out.println(w.length()));'],
  ])('ends the statement of %s once', (body, expected) => {
    expect(expand(body)).toBe(expected)
  })

  it.each([
    ['return !words.isEmpty().not|;', 'return words.isEmpty();'],
    ['if (ok && words.isEmpty().not|) {}', 'if (ok && !words.isEmpty()) {}'],
    ['if (ok && a == b.not|) {}', 'if (ok && a != b) {}'],
    ['int x = a * b + a.par|;', 'int x = (a * b + a);'],
    ['int x = a + big.cast|;', 'int x = a + ((int) big);'],
    ['int sum = nums.stream|', 'int sum = Arrays.stream(nums)'],
  ])('replaces the operand that %s is about', (body, expected) => {
    expect(expand(body)).toBe(expected)
  })

  it.each([
    ['s.length().var|', 'int length = s.length();'],
    ['unknown(a).var|;', 'var unknown = unknown(a);'],
    ['nothing(s.length().var|);', 'int length = s.length();\nnothing(length);'],
  ])('declares a variable for %s', (body, expected) => {
    expect(expand(body)).toBe(expected)
  })

  it('keeps a chain over several lines in place', () => {
    expect(expand([
      'words.stream()',
      '                .filter(w -> {',
      '                    return ok;',
      '                })',
      '                .toList()',
      '                .for|',
    ].join('\n'))).toBe([
      'for (String str : words.stream()',
      '        .filter(w -> {',
      '            return ok;',
      '        })',
      '        .toList()) {',
      '    ',
      '}',
    ].join('\n'))
  })

  it.each([
    'a.if|', 'ok.fori|', 'root.for|', 'a.null|', 'words.stream|', 'nothing().sout|', 'List.sout|', 'java.util.sout|',
    'missing.sout|', 'int x = a.sout|;', 'b = a.return|;', 's.sout| s', 's.sout|.length()', '// s.sout|', 'f("s.sout|");',
    's.unknown|',
  ])('leaves %s alone', (body) => {
    expect(expand(body)).toBeNull()
  })

  it.each(['nums.fori|', 's.sout|', 's.length().var|'])('undoes %s in one step', (body) => {
    const editor = harness(body)
    const typed = editor.state().doc.toString()
    expect(expandJavaPostfixTemplate(editor.view)).toBe(true)
    expect(undo(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(typed)
  })

  it('offers what the type of the expression allows', () => {
    expect(keys('nums.|')).toEqual([
      'for', 'fori', 'forr', 'iter', 'null', 'nn', 'return', 'sout', 'soutv', 'par', 'cast', 'stream', 'var',
    ])
    expect(keys('ok.|')).toEqual(['if', 'else', 'while', 'return', 'sout', 'soutv', 'not', 'par', 'cast', 'var'])
    expect(keys('return ok.|;')).toEqual(['not', 'par', 'cast', 'var'])
    expect(keys('words.forEach(w -> w.|);')).toEqual(['sout', 'soutv', 'par', 'cast', 'var'])
    expect(keys('nothing().|')).toEqual([])
    expect(keys('Math.|')).toEqual([])
    expect(keys('// s.|')).toEqual([])
  })

  it('replaces the expression when a completion is accepted after a part of its key', () => {
    const editor = harness('s.length().so|')
    const position = editor.state().selection.main.head
    const completion = javaPostfixCompletions(editor.state(), position).find(({ label }) => label === 'sout')!
    if (typeof completion.apply !== 'function') throw new Error('A postfix template must replace the expression itself')
    completion.apply(editor.view, completion, position - 'so'.length, position)
    expect(editor.state().doc.toString()).toContain('\n        System.out.println(s.length());\n')
  })
})
