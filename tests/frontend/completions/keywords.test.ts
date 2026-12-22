import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { acceptedWordSpacing } from '../../../src/completions/keywords'
import { applyCompletionState, complete, ranked } from './helpers'

const inMethod = (code: string, returnType = 'void') => `class A { boolean seen; ${returnType} f(int[] nums) { ${code} } }`

function shown({ doc, selection }: EditorState): string {
  return `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}`
}

const accepted = (source: string, keyword: string) => shown(applyCompletionState(source, keyword))

/** The text after a character is typed directly behind an accepted keyword. */
function typedBehind(source: string, keyword: string, character: string): string {
  const state = applyCompletionState(source, keyword, acceptedWordSpacing)
  return shown(state.update({ ...state.replaceSelection(character), userEvent: 'input.type' }).state)
}

describe('accepting a keyword', () => {
  it.each([
    ['i|', 'if', 'if (|)'],
    ['wh|', 'while', 'while (|)'],
    ['fo|', 'for', 'for (|)'],
    ['sw|', 'switch', 'switch (|)'],
    ['sy|', 'synchronized', 'synchronized (|)'],
    ['try { } ca|', 'catch', 'try { } catch (|)'],
    ['if (seen) { } el|', 'else', 'if (seen) { } else |'],
    ['if (seen) { } else i|', 'if', 'if (seen) { } else if (|)'],
    ['thr|', 'throw', 'throw |'],
    ['in|', 'int', 'int |'],
    ['fin|', 'final', 'final |'],
    ['Object o = n|', 'new', 'Object o = new |'],
    ['Object o = n|;', 'new', 'Object o = new|;'],
    ['if (o inst|)', 'instanceof', 'if (o instanceof|)'],
    ['boolean b = o inst|', 'instanceof', 'boolean b = o instanceof |'],
    ['switch (1) { ca| }', 'case', 'switch (1) { case | }'],
    ['boolean b = tr|', 'true', 'boolean b = true|'],
    ['Object o = th|', 'this', 'Object o = this|'],
    ['Object o = nu|', 'null', 'Object o = null|'],
    ['long n = (in|', 'int', 'long n = (int|'],
    ['switch (1) { de| }', 'default', 'switch (1) { default| }'],
    ['while (seen) br|', 'break', 'while (seen) break;|'],
  ])('completes %s with what follows it', (code, keyword, expected) => {
    const source = `class A { boolean seen; void f(int[] nums, Object o) {\n${code}\n} }`
    expect(accepted(source, keyword).split('\n')[1]).toBe(expected)
  })

  it.each([
    ['i| (seen) { }', 'if', 'if (|seen) { }'],
    ['i|(seen) { }', 'if', 'if(|seen) { }'],
    ['if (seen) { } els| { }', 'else', 'if (seen) { } else |{ }'],
    ['retu| 1;', 'return', 'return |1;'],
    ['retu|1;', 'return', 'return |1;'],
    ['retu|;', 'return', 'return|;'],
    ['tr| { }', 'try', 'try |{ }'],
    ['tr|{ }', 'try', 'try|{ }'],
  ])('does not double what follows in %s', (code, keyword, expected) => {
    expect(accepted(inMethod(code, 'int'), keyword)).toBe(inMethod(expected, 'int'))
  })

  it('leaves the space of a body to its brace', () => {
    expect(accepted('class A { void f() thr| { } }', 'throws')).toBe('class A { void f() throws | { } }')
    expect(accepted('class A ext| { }', 'extends')).toBe('class A extends | { }')
    expect(accepted('class A ext|{ }', 'extends')).toBe('class A extends |{ }')
  })

  it.each(['try', 'do'])('opens a block after %s', (keyword) => {
    expect(accepted(`class A {\n  void f() {\n    ${keyword.slice(0, 1)}|\n  }\n}`, keyword))
      .toBe(`class A {\n  void f() {\n    ${keyword} {\n      |\n    }\n  }\n}`)
  })

  it.each([
    ['class A { void f() { ret| } }', 'return;|'],
    ['class A { void f() { ret|; } }', 'return;|'],
    ['class A { A() { ret| } }', 'return;|'],
    ['class A { static { ret| } }', 'return;|'],
    ['class A { public static void main(String[] args) { while (true) { ret| } } }', 'return;|'],
    ['class A { int f() {\nret|\n} }', 'return |'],
    ['class A { public <T> List<T> f() {\nret|\n} }', 'return |'],
    ['class A { void f() { Comparator<int[]> c = (a, b) -> {\nret|\n}; } }', 'return |'],
    ['class A { int f() { Runnable r = new Runnable() { public void run() { ret| } }; } }', 'return;|'],
  ])('ends return in %s where no value can follow', (source, expected) => {
    expect(accepted(source, 'return')).toBe(source.replace(/ret\|;?/, expected))
  })

  it('spaces modifiers and types, but not the type arguments and brackets behind them', () => {
    expect(accepted('class A { pub|\n}', 'public')).toBe('class A { public |\n}')
    expect(accepted('class A { synch|\n}', 'synchronized')).toBe('class A { synchronized |\n}')
    expect(accepted('class A { void f(in|) { } }', 'int')).toBe('class A { void f(int|) { } }')
    expect(accepted('class A { List<? ext|> list; }', 'extends')).toBe('class A { List<? extends|> list; }')
    expect(accepted('class A { void f() { list.map(int[]::n|\n) } }', 'new')).toBe('class A { void f() { list.map(int[]::new|\n) } }')
  })
})

describe('the space behind an accepted keyword', () => {
  const source = 'class A { void f() {\nin|\n} }'

  it('gives way to what is written without one', () => {
    expect(typedBehind(source, 'int', '[')).toBe('class A { void f() {\nint[|\n} }')
    expect(typedBehind(source, 'int', ' ')).toBe('class A { void f() {\nint |\n} }')
    expect(typedBehind(source, 'int', 'n')).toBe('class A { void f() {\nint n|\n} }')
    expect(typedBehind('class A { int f() {\nret|\n} }', 'return', ';')).toBe('class A { int f() {\nreturn;|\n} }')
  })

  it('stays once something else was done', () => {
    let state = applyCompletionState(source, 'int', acceptedWordSpacing)
    state = state.update({ selection: state.selection }).state
    state = state.update({ ...state.replaceSelection('['), userEvent: 'input.type' }).state
    expect(shown(state)).toBe('class A { void f() {\nint [|\n} }')
  })
})

describe('the order of true, false, and this', () => {
  const first = (code: string, returnType?: string) => {
    const typed = /(\w*)\|/.exec(code)![1]
    return ranked(complete(inMethod(code, returnType))).filter((label) => label.startsWith(typed))[0]
  }

  it.each([
    ['boolean ok = t|', undefined, 'true'],
    ['int total = 0; boolean ok = t|', undefined, 'true'],
    ['return t|;', 'boolean', 'true'],
    ['int found = 0; return f|;', 'boolean', 'false'],
    ['while (t|) { }', undefined, 'true'],
    ['unknown[0] = t|', undefined, 'true'],
    ['return t|;', 'A', 'this'],
    ['A other = t|', undefined, 'this'],
    ['int total = 0; int sum = t|', undefined, 'total'],
    ['boolean taken = false; if (t|) { }', undefined, 'taken'],
  ])('reads %s in a method that returns %s', (code, returnType, expected) => {
    expect(first(code, returnType)).toBe(expected)
  })
})

describe('the order of null, new, and variables', () => {
  const LOCALS = 'ListNode head, TreeNode root, int[] nums, int number, Map<Character, ListNode> map, char[] keys'
  const order = (code: string, returnType: string) => (
    ranked(complete(`class A { static class ListNode { ListNode next; } ${returnType} f(${LOCALS}) { ${code} } }`))
      .filter((label) => ['null', 'new', 'number', 'nums', 'next'].includes(label))
  )

  it.each([
    // Nothing is compared with a new object, and only a reference with null.
    ['if (head == n|) { }', 'void', ['null', 'number', 'nums', 'new']],
    ['if (nums.length > 0 && root.left != n|) { }', 'void', ['null', 'number', 'nums', 'new']],
    ['if (map.get(keys[nums[0]]) == n|) { }', 'void', ['null', 'number', 'nums', 'new']],
    ['if (map.get(keys[0]) == n|) { }', 'void', ['null', 'number', 'nums', 'new']],
    ['Integer found = 0; if (found == n|) { }', 'void', ['null', 'number', 'nums', 'new']],
    ['if (nums[0] == n|) { }', 'void', ['number', 'nums', 'null', 'new']],
    // A variable of another type stands behind both words.
    ['return n|;', 'ListNode', ['null', 'new', 'number', 'nums']],
    ['return n|;', 'List<Integer>', ['new', 'null', 'number', 'nums']],
    ['return n|;', 'int[]', ['nums', 'new', 'null', 'number']],
    ['return n|;', 'int', ['number', 'nums', 'new', 'null']],
    ['TreeNode copy = n|;', 'void', ['new', 'null', 'number', 'nums']],
    ['String text = n|;', 'void', ['null', 'new', 'number', 'nums']],
    ['ListNode next = head; head.next = n|;', 'void', ['next', 'new', 'null', 'number', 'nums']],
  ])('reads %s in a method that returns %s', (code, returnType, expected) => {
    expect(order(code, returnType)).toEqual(expected)
  })
})

describe('the order of keywords that begin with the same letter', () => {
  const first = (source: string) => ranked(complete(source)).find((label) => label.startsWith(source[source.indexOf('|') - 1]))

  it.each([
    ['class A { p| }', 'public'],
    ['class A { static c| }', 'class'],
    ['class A { void f() { while (true) { b| } } }', 'break'],
    ['class A { void f() { while (true) { c| } } }', 'continue'],
  ])('puts the common one first in %s', (source, expected) => {
    expect(first(source)).toBe(expected)
  })
})
