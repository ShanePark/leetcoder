import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { moveJavaStatementDown, moveJavaStatementUp } from '../../../src/editor/editing'
import { mutableEditorView, runEditorCommand } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

const down = (marked: string): string => markedSource(runEditorCommand(markedState(marked), moveJavaStatementDown))
const up = (marked: string): string => markedSource(runEditorCommand(markedState(marked), moveJavaStatementUp))

describe('move statement', () => {
  it.each([
    ['fo|o();\nbar();', 'bar();\nfo|o();'],
    ['foo();|\nif (n > 0) {\n    bar();\n}', 'if (n > 0) {\n    foo();|\n    bar();\n}'],
    ['foo();|\nif (n > 0)\n    bar();', 'if (n > 0)\n    bar();\nfoo();|'],
    ['if (n > 0) {|\n    bar();\n}\nfoo();', 'foo();\nif (n > 0) {|\n    bar();\n}'],
    ['foo(a,|\n        b);\nbar();', 'bar();\nfoo(a,|\n        b);'],
    ['«foo();\nbar();»\nif (n > 0) {\n    baz();\n}', 'if (n > 0) {\n    «foo();\n    bar();»\n    baz();\n}'],
    ['switch (n) {\n    case 1:|\n        foo();\n    case 2:\n        bar();\n}', 'switch (n) {\n    case 2:\n        bar();\n    case 1:|\n        foo();\n}'],
  ])('swaps both ways: %j', (before, after) => {
    expect(down(inMethod(before))).toBe(inMethod(after))
    expect(up(inMethod(after))).toBe(inMethod(before))
  })

  it('moves through the branches of a statement', () => {
    const steps = [
      'if (n > 0) {\n    foo();|\n    bar();\n} else {\n    baz();\n}',
      'if (n > 0) {\n    bar();\n    foo();|\n} else {\n    baz();\n}',
      'if (n > 0) {\n    bar();\n} else {\n    foo();|\n    baz();\n}',
      'if (n > 0) {\n    bar();\n} else {\n    baz();\n    foo();|\n}',
      'if (n > 0) {\n    bar();\n} else {\n    baz();\n}\nfoo();|',
    ].map(inMethod)
    for (let step = 1; step < steps.length; step += 1) {
      expect(down(steps[step - 1])).toBe(steps[step])
      expect(up(steps[step])).toBe(steps[step - 1])
    }
  })

  it('keeps exactly the moved lines selected', () => {
    const steps = [
      '«foo();\nbar();»\nif (n > 0) {\n    baz();\n}\nend();',
      'if (n > 0) {\n    «foo();\n    bar();»\n    baz();\n}\nend();',
      'if (n > 0) {\n    baz();\n    «foo();\n    bar();»\n}\nend();',
      'if (n > 0) {\n    baz();\n}\n«foo();\nbar();»\nend();',
      'if (n > 0) {\n    baz();\n}\nend();\n«foo();\nbar();»',
    ].map((step) => inMethod(step).replace(/( +)«/, '«$1').replace('»\n', '\n»'))
    for (let step = 1; step < steps.length; step += 1) {
      expect(down(steps[step - 1])).toBe(steps[step])
      expect(up(steps[step])).toBe(steps[step - 1])
    }
  })

  it('leaves the blank lines at the ends of a selection where they are', () => {
    const a = '    void a() {\n        x();\n    }\n'
    const b = a.replace('a', 'b')
    expect(down(`class A {\n«${a}\n»${b}}\n`)).toBe(`class A {\n${b}\n«${a}»}\n`)
    expect(up(`class A {\n${a}«\n${b}»}\n`)).toBe(`class A {\n«${b}»\n${a}}\n`)
    // Without them the statement would have ended up in the loop, or the loop without its body.
    const body = (code: string): string => `class A {\n    void m() {\n${code}    }\n}\n`
    const loop = '        while (n > 0) {\n            x();\n            y();\n        }\n'
    expect(down(body(`«        foo();\n\n»${loop}`))).toBe(body(`\n«        foo();\n»${loop}`))
    expect(down(body(`«\n${loop.replace('0', '0»')}        foo();\n`))).toBe(body(`\n        foo();\n«${loop.replace('0', '0»')}`))
  })

  it('stays in the method', () => {
    const only = inMethod('foo();|')
    expect(down(only)).toBe(only)
    expect(up(only)).toBe(only)
    const lambda = inMethod('run(() -> {\n    foo();|\n});')
    expect(down(lambda)).toBe(lambda)
  })

  it('keeps a case label in its switch, outside the blocks there', () => {
    const last = inMethod('switch (n) {\n    case 1:\n        «foo();\n    case 2:\n        bar();»\n}\nend();')
    expect(down(last)).toBe(last)
    expect(up(last)).toBe(last)
    const rule = inMethod('switch (n) {\n    case 1 -> {\n        foo();\n    }\n    case 2 -> {\n        «bar();\n    }»\n}\nend();')
    expect(down(rule)).toBe(rule)
    expect(down(inMethod('switch (n) {\n    case 1:\n        «foo();\n    case 2:»\n        if (n > 0) {\n            bar();\n        }\n}')))
      .toBe(inMethod('switch (n) {\n    case 1:\n        if (n > 0) {\n            bar();\n        }\n        «foo();\n    case 2:»\n}'))
  })

  it('moves a selected case past the next one', () => {
    const [before, after] = [
      'switch (n) {\n    «case 1:\n        foo();\n        break;»\n    case 2:\n        bar();\n}',
      'switch (n) {\n    case 2:\n        bar();\n    «case 1:\n        foo();\n        break;»\n}',
    ].map((code) => inMethod(code).replace(/( +)«/, '«$1'))
    expect(down(before)).toBe(after)
    expect(up(after)).toBe(before)
  })

  it('swaps members with their comments and keeps the blank line between them', () => {
    const before = 'class A {\n    // first\n    void f() {|\n        x();\n    }\n\n    @Test\n    void g() {\n    }\n}\n'
    const after = 'class A {\n    @Test\n    void g() {\n    }\n\n    // first\n    void f() {|\n        x();\n    }\n}\n'
    expect(down(before)).toBe(after)
    expect(up(after)).toBe(before)
  })

  it('swaps types but not a type with the imports and the package above it', () => {
    const file = (types: string): string => `package a.b;\n\nimport java.util.List;\n\n${types}\n`
    const first = 'class A {|\n    int a;\n}'
    expect(up(file(first))).toBe(file(first))
    expect(up(file('class A {\n    int a;\n}|'))).toBe(file('class A {\n    int a;\n}|'))
    expect(down(file(`${first}\n\nenum B {\n    X\n}`))).toBe(file(`enum B {\n    X\n}\n\n${first}`))
    expect(down('import a.B;|\nimport a.C;\n\nclass A {\n}\n')).toBe('import a.C;\nimport a.B;|\n\nclass A {\n}\n')
    expect(down('import a.C;|\n\nclass A {\n}\n')).toBe('\nimport a.C;|\nclass A {\n}\n')
  })

  it('moves the statement of each cursor', () => {
    const before = inMethod('a|();\nif (n > 0) {\n    b();\n}\nc|();\nd();')
    const after = inMethod('if (n > 0) {\n    a|();\n    b();\n}\nd();\nc|();')
    expect(down(before)).toBe(after)
    expect(up(after)).toBe(before)
    expect(down(inMethod('a|();\nb|();\nc();'))).toBe(inMethod('c();\na|();\nb|();'))
  })

  it('leaves the code alone when the moves of two cursors touch', () => {
    const nested = inMethod('if| (n > 0) {\n    a();\n    b|();\n    c();\n}\nd();')
    expect(down(nested)).toBe(nested)
  })

  it('leaves a line where it belongs below a block without its brace', () => {
    expect(up('class A {\n    void m() {\n        if (n > 0) {\n        foo();|\n    }\n}\n'))
      .toBe('class A {\n    void m() {\n        foo();|\n        if (n > 0) {\n    }\n}\n')
  })

  it('keeps the lines of a text block', () => {
    const block = 'String s = """\n  a\n """;|'
    expect(down(`class A {\n    void m() {\n        ${block}\n        if (n > 0) {\n        }\n    }\n}\n`))
      .toBe(`class A {\n    void m() {\n        if (n > 0) {\n            ${block}\n        }\n    }\n}\n`)
  })

  it('moves plain lines where the code does not parse', () => {
    expect(down(inMethod('foo(|\nbar();'))).toBe(inMethod('bar();\nfoo(|'))
  })

  it.each([
    'int x =', 'n +=', 'int x = n +', 'String t = "ab', 'if (n > ', 'foo(1, ', 'foo(', 'int[] a = {1, ', 'int x = n > 1 ? ', 'for (int i = 0; ', 'foo(1)',
  ])('keeps the statements around %j whole', (line) => {
    const loop = 'for (int i = 0; i < n; i++) {|\n    bar();\n}'
    const steps = [
      `${loop}\n${line}\nif (n > 0) {\n    baz();\n}`,
      `${line}\n${loop}\nif (n > 0) {\n    baz();\n}`,
      `${line}\nif (n > 0) {\n    ${loop.replaceAll('\n', '\n    ')}\n    baz();\n}`,
    ].map(inMethod)
    for (let step = 1; step < steps.length; step += 1) {
      expect(down(steps[step - 1])).toBe(steps[step])
      expect(up(steps[step])).toBe(steps[step - 1])
    }
  })

  it('moves the unfinished statement itself', () => {
    expect(down(inMethod('int x =|\nif (n > 0) {\n    bar();\n}'))).toBe(inMethod('if (n > 0) {\n    int x =|\n    bar();\n}'))
    expect(up(inMethod('bar();\nfoo(1, |\nbaz();'))).toBe(inMethod('foo(1, |\nbar();\nbaz();'))
  })

  it('does not indent a statement as the body of an unfinished header above', () => {
    expect(up(inMethod('if (n > )\nwhile (n > 1) {\n    foo();|\n    bar();\n}')))
      .toBe(inMethod('if (n > )\nfoo();|\nwhile (n > 1) {\n    bar();\n}'))
  })

  it.each([
    'if (n > 0) {|\n    foo();\nbar();\n}\nbaz();\n}',
    'if (n > 0)) {|\n    foo();\n} }\nbar();',
  ])('leaves a construct alone when its end is not certain: %j', (statements) => {
    const source = inMethod(statements)
    expect(down(source)).toBe(source)
  })

  it('is one undo step per move', () => {
    const { view, state } = mutableEditorView(markedState(inMethod('foo();|\nbar();\nbaz();')))
    moveJavaStatementDown(view)
    moveJavaStatementDown(view)
    undo(view)
    expect(markedSource(state())).toBe(inMethod('bar();\nfoo();|\nbaz();'))
  })
})
