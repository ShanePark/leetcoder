import { describe, expect, it } from 'vitest'

import { javaIntentionsAt, type JavaIntention } from '../../../src/editor/intentions'

type Id = JavaIntention['id']

/** Statements in a method of the given signature; `|` is the cursor. */
function method(body: string, signature = 'int solve(int[] nums, int n, boolean done)'): string {
  const lines = body.split('\n').map((line) => (line ? `        ${line}` : line))
  return `class Solution {\n    ${signature} {\n${lines.join('\n')}\n    }\n}`
}

function actions(marked: string, problem?: { text: string; message: string }): JavaIntention[] {
  const cursor = /(?<!\|)\|(?!\|)/
  const position = marked.search(cursor)
  const source = marked.replace(cursor, '')
  const from = problem ? source.lastIndexOf(problem.text) : 0
  const problems = problem ? [{ from, to: from + problem.text.length, message: problem.message }] : []
  return javaIntentionsAt(source, position, { problems })
}

function ids(marked: string): Id[] {
  return actions(marked).map((action) => action.id)
}

function applied(marked: string, id: Id, found = actions(marked)): { text: string; selected: string } | null {
  const plan = found.find((action) => action.id === id)?.plan
  if (!plan) return null
  let text = plan.source
  for (const change of [...plan.changes].sort((left, right) => right.from - left.from)) {
    text = text.slice(0, change.from) + change.insert + text.slice(change.to)
  }
  return { text, selected: text.slice(plan.selection.from, plan.selection.to) }
}

function expectResult(id: Id, before: string, after: string, signature?: string): void {
  expect(applied(method(before, signature), id)?.text).toBe(method(after, signature))
}

describe('order', () => {
  it('lists what improves the code before what only rewrites it', () => {
    expect(ids(method('f|or (int i = 0; i < nums.length; i++) {\n    n += nums[i];\n}')))
      .toEqual(['convert-loop', 'remove-braces'])
    expect(ids(method('for (int i = 0; i |< nums.length; i++) n += nums[i];')))
      .toEqual(['convert-loop', 'flip-comparison', 'add-braces'])
    expect(ids(method('if (done| == true) return true;\nreturn false;', 'boolean solve(boolean done)')))
      .toEqual(['simplify-condition', 'simplify-if', 'flip-comparison', 'invert-if', 'add-braces'])
  })
})

describe('add return', () => {
  it('returns a matching local variable, then a parameter, then a default value', () => {
    const local = applied(method('long sum = 0;\nint best = 0;\nint other = 1;|'), 'add-return')
    expect(local?.text).toBe(method('long sum = 0;\nint best = 0;\nint other = 1;\nreturn best;'))
    expect(local?.selected).toBe('best')
    expectResult('add-return', 'done = true;\n|', 'done = true;\nreturn n;')
    expectResult('add-return', 'n++;|', 'n++;\nreturn null;', 'List<String> solve(int n)')
  })

  it('works from the closing brace and in an empty body', () => {
    const brace = 'class A {\n    boolean f() {\n        g();\n  |  }\n}'
    expect(applied(brace, 'add-return')?.text).toBe('class A {\n    boolean f() {\n        g();\n        return false;\n    }\n}')
    expect(applied('class A { int f() {|} }', 'add-return')?.text).toBe('class A { int f() { return 0; } }')
  })

  it('is offered only when the end of a method with a result can be reached', () => {
    for (const body of [
      'return 1;|',
      'while (true) {\n    n++;\n}|',
      'if (done) return 1;\nelse throw new RuntimeException();|',
      'switch (n) {\n    case 1: return 1;\n    default: return 2;\n}|',
      'try {\n    return 1;\n} finally {\n    n++;\n}|',
      'do {\n    return 1;\n} while (done);|',
    ]) expect(ids(method(body)), body).not.toContain('add-return')
    for (const body of [
      'while (true) {\n    if (done) break;\n}|',
      'while (n > 0) return 1;|',
      'switch (n) {\n    case 1: return 1;\n}|',
      'switch (n) {\n    case 1: break;\n    default: return 2;\n}|',
      'outer:\nfor (;;) {\n    for (;;) break outer;\n}|',
      'try {\n    return 1;\n} catch (Exception e) {\n}|',
    ]) expect(ids(method(body)), body).toContain('add-return')
    expect(ids(method('n++;|', 'void solve(int n)'))).not.toContain('add-return')
    expect(ids(method('n|++;\nn--;'))).not.toContain('add-return')
  })
})

describe('initialize variable', () => {
  const unassigned = (name: string) => ({ text: name, message: `variable ${name} might not have been initialized` })

  it('gives the reported local variable a value to type over', () => {
    const source = method('int count;\nif (done) count = 1;\nreturn |count;')
    const result = applied(source, 'initialize-variable', actions(source, unassigned('count')))
    expect(result?.text).toBe(method('int count = 0;\nif (done) count = 1;\nreturn count;'))
    expect(result?.selected).toBe('0')

    const list = method('List<String> names;\nn = names|.size();')
    expect(applied(list, 'initialize-variable', actions(list, unassigned('names')))?.text)
      .toBe(method('List<String> names = null;\nn = names.size();'))
  })

  it('ignores a message whose code has changed, moved to another line, or was fixed', () => {
    const stale = method('int count;\nreturn |total;')
    expect(actions(stale, { ...unassigned('count'), text: 'total' }).map(({ id }) => id)).not.toContain('initialize-variable')
    const elsewhere = method('int count;|\nreturn count;')
    expect(actions(elsewhere, unassigned('count')).map(({ id }) => id)).not.toContain('initialize-variable')
    const fixed = method('int count = 1;\nreturn |count;')
    expect(actions(fixed, unassigned('count')).map(({ id }) => id)).not.toContain('initialize-variable')
  })
})

describe('condition actions', () => {
  it('compares with a string literal by equals', () => {
    expectResult('use-equals', 'if (s |== "a") n++;', 'if ("a".equals(s)) n++;')
    expectResult('use-equals', 'done = "a" != s.trim()|;', 'done = !"a".equals(s.trim());')
    expect(ids(method('if (s =|= null) n++;'))).not.toContain('use-equals')
    expect(ids(method('if (n =|= 1) n++;'))).not.toContain('use-equals')
    expect(ids(method('if ((n > 1 ? null : s) =|= s.trim()) n++;'))).not.toContain('use-equals')
  })

  it('simplifies comparisons with boolean literals and negated comparisons', () => {
    for (const [before, after] of [
      ['done = |done == true;', 'done = done;'],
      ['done = done |!= true;', 'done = !done;'],
      ['done = (n > 1 || done) =|= false;', 'done = n <= 1 && !done;'],
      ['done = |!(n > nums[0]);', 'done = n <= nums[0];'],
      ['done = !!|done;', 'done = done;'],
      ['done = n > 1 |? true : false;', 'done = n > 1;'],
      ['done = n > 1 && done |? false : true;', 'done = n <= 1 || !done;'],
      ['done = done && (n > 1 || done|) == true;', 'done = done && (n > 1 || done);'],
      ['done = done ? (n > 1 ? done : !done) =|= true : done;', 'done = done ? n > 1 ? done : !done : done;'],
    ] as const) expectResult('simplify-condition', before, after)
    expect(ids(method('done = |!done;'))).not.toContain('simplify-condition')
    expect(ids(method('done = n > 1 ? |true : done;'))).not.toContain('simplify-condition')
  })

  it('flips a comparison unless that reorders assignments', () => {
    expectResult('flip-comparison', 'done = nums[n - 1] |>= n * 2;', 'done = n * 2 <= nums[n - 1];')
    expectResult('flip-comparison', 'done = n =|= 0 && done;', 'done = 0 == n && done;')
    expect(ids(method('done = n++ |> nums[n];'))).not.toContain('flip-comparison')
    // The grammar reads this as `(done == n) > 1`, Java does not.
    expect(ids(method('done = done |== n > 1;'))).not.toContain('flip-comparison')
  })

  it('does not flip a comparison whose sides change what the other one reads', () => {
    const inClass = (condition: string) => ids(`class Solution {\n    int count;\n    int next() { return ++count; }\n    int set(int n) { count = n; return n; }\n    boolean solve(Queue<Integer> q, Queue<Integer> other, int[] nums) {\n        return ${condition};\n    }\n}`)
    for (const condition of ['q.poll() |> q.poll()', 'q.poll() |> q.size()', 'count |< next()', 'set(1) |< set(2)', 'other.foo() |< bar()']) {
      expect(inClass(condition), condition).not.toContain('flip-comparison')
    }
    for (const condition of ['q.poll() |> nums.length', 'q.peek() |> other.size()', 'next() |> nums[0]', 'Math.max(1, 2) |> count']) {
      expect(inClass(condition), condition).toContain('flip-comparison')
    }
  })

  it('stays out of the arguments of a call', () => {
    expect(ids(method('done = Math.max(n|, 1) > 2;'))).toEqual([])
  })
})

describe('if actions', () => {
  it('turns returned or assigned literals into the condition', () => {
    const signature = 'boolean solve(int n, boolean done)'
    expectResult('simplify-if', '|if (n > 1) return true;\nreturn false;', 'return n > 1;', signature)
    expectResult('simplify-if', 'i|f (n > 1 && done) {\n    return false;\n}\nreturn true;', 'return n <= 1 || !done;', signature)
    expectResult('simplify-if', '|if (n > 1) {\n    done = true;\n} else {\n    done = false;\n}', 'done = n > 1;', signature)
    for (const body of [
      '|if (n > 1) return true;\nreturn true;',
      '|if (n > 1) return true;\nn++;\nreturn false;',
      '|if (n > 1) return true; // why\nreturn false;',
      '|if (n > 1) done = true;\ndone = false;',
    ]) expect(ids(method(body, signature)), body).not.toContain('simplify-if')
  })

  it('swaps the branches', () => {
    expectResult(
      'invert-if',
      '|if (n > 1 && !done) {\n    n = 1;\n} else {\n    n = 2;\n    n++;\n}',
      'if (n <= 1 || done) {\n    n = 2;\n    n++;\n} else {\n    n = 1;\n}',
    )
    expectResult('invert-if', '|if (done)\n    n = 1;\nelse\n    n = 2;', 'if (!done)\n    n = 2;\nelse\n    n = 1;')
    expectResult('invert-if', '|if (done) n = 1;\nelse {\n    n = 2;\n}', 'if (!done) {\n    n = 2;\n} else n = 1;')
  })

  it('keeps an `else if` chain together', () => {
    expectResult(
      'invert-if',
      '|if (n == 1) {\n    n = 1;\n} else if (n == 2) {\n    n = 2;\n} else {\n    n = 3;\n}',
      'if (n != 1) {\n    if (n == 2) {\n        n = 2;\n    } else {\n        n = 3;\n    }\n} else {\n    n = 1;\n}',
    )
  })

  it('leaves a loop round or a void method early, and back', () => {
    const nested = 'for (int num : nums) {\n    if (num > n) {\n        // keep\n        n = num;\n\n        n++;\n    }\n}'
    const early = 'for (int num : nums) {\n    if (num <= n) continue;\n    // keep\n    n = num;\n\n    n++;\n}'
    expectResult('invert-if', nested.replace('if', '|if'), early)
    expectResult('invert-if', early.replace('if', '|if'), nested)
    expectResult('invert-if', '|if (done) {\n    n = 1;\n}', 'if (!done) return;\nn = 1;', 'void solve(int n, boolean done)')
    expect(ids(method('|if (done) {\n    n = 1;\n}'))).not.toContain('invert-if')
  })

  it('keeps a comment at the end of the condition', () => {
    expectResult('invert-if', '|if (done /* found */) return 1;\nreturn 2;', 'if (!done /* found */) return 2;\nreturn 1;')
    expectResult('invert-if', '|if (done // found\n) return 1;\nreturn 2;', 'if (!done // found\n) return 2;\nreturn 1;')
  })

  it('swaps an early exit with the rest of the method', () => {
    expectResult('invert-if', '|if (done) return 1;\nreturn 2;', 'if (!done) return 2;\nreturn 1;')
    expectResult(
      'invert-if',
      '|if (n == 0) {\n    return 1;\n}\n\nint half = n / 2;\nreturn half;',
      'if (n != 0) {\n    int half = n / 2;\n    return half;\n}\nreturn 1;',
    )
    expect(ids(method('|if (done) n = 1;\nreturn n;'))).not.toContain('invert-if')
  })

  it('negates what it cannot rewrite', () => {
    for (const [condition, negated] of [
      ['s.isEmpty()', '!s.isEmpty()'],
      ['s instanceof String', '!(s instanceof String)'],
      ['(n & 1) == 0', '(n & 1) != 0'],
      ['done | n > 1', '!(done | n > 1)'],
      ['done == n > 1', '!(done == n > 1)'],
      ['done || n > 1 && n < 5', '!done && (n <= 1 || n >= 5)'],
    ]) {
      expectResult('invert-if', `|if (${condition}) n = 1;\nelse n = 2;`, `if (${negated}) n = 2;\nelse n = 1;`)
    }
  })

  it('refuses while the statement is still being written, but not beside one that is', () => {
    expect(ids(method('|if (done) n = 1;\nelse n = 2;\nint x = ;'))).toEqual(['invert-if', 'add-braces'])
    expect(ids(method('int x =\n|if (done) n = 1;\nelse n = 2;'))).toEqual(['invert-if', 'add-braces'])
    expect(ids(method('|if (done) n = ;\nelse n = 2;'))).toEqual([])
    expect(ids(method('|if (done && ) n = 1;\nelse n = 2;'))).toEqual([])
    expect(ids(method('|if (done) n = 1;\nelse n = switch (n) { case 1 -> 2; default -> 3; };'))).toEqual([])
  })
})

describe('actions beside a statement that is still being written', () => {
  it.each([
    'int x =', 'n +=', 'int x = n +', 'String t = "ab', 'if (n > ', 'foo(1, ', 'foo(', 'int[] a = {1, ', 'int x = n > 1 ? ', 'for (int i = 0; ', 'foo(1)',
  ])('rewrites the code around %j and keeps it', (line) => {
    const invert = ['|if (done) n = 1;\nelse n = 2;', 'if (!done) n = 2;\nelse n = 1;']
    expectResult('invert-if', `${line}\n${invert[0]}`, `${line}\n${invert[1]}`)
    expectResult('invert-if', `${invert[0]}\n${line}`, `${invert[1]}\n${line}`)
    expectResult('remove-braces', `${line}\nwhile (done) {|\n    n = 1;\n}`, `${line}\nwhile (done)\n    n = 1;`)
    expectResult('unwrap', `|if (done) {\n    n = 1;\n}\n${line}\nif (n > 1) n = 2;`, `n = 1;\n${line}\nif (n > 1) n = 2;`)
  })
})

describe('brace actions', () => {
  it('adds braces around a single statement', () => {
    expectResult('add-braces', 'fo|r (int num : nums)\n    n += num;', 'for (int num : nums) {\n    n += num;\n}')
    expectResult('add-braces', '|if (done) n = 1; // one\nelse n = 2;', 'if (done) {\n    n = 1; // one\n} else n = 2;')
    expectResult('add-braces', 'if (done) n = 1;\nel|se n = 2;', 'if (done) n = 1;\nelse {\n    n = 2;\n}')
    expectResult(
      'add-braces',
      '|for (int a : nums) for (int b : nums) {\n    n++;\n}',
      'for (int a : nums) {\n    for (int b : nums) {\n        n++;\n    }\n}',
    )
    expectResult('add-braces', '|do n++;\nwhile (n < 5);', 'do {\n    n++;\n} while (n < 5);')
  })

  it('removes braces around a single statement', () => {
    expectResult('remove-braces', 'while (n < 5) {|\n    n++;\n}', 'while (n < 5)\n    n++;')
    expectResult('remove-braces', '|if (done) {\n    n = 1;\n} else {\n    n = 2;\n}', 'if (done)\n    n = 1;\nelse {\n    n = 2;\n}')
    expectResult(
      'remove-braces',
      'if (done) {\n    n = 1;\n} else| {\n    if (n > 1) {\n        n = 2;\n    }\n}',
      'if (done) {\n    n = 1;\n} else if (n > 1) {\n    n = 2;\n}',
    )
  })

  it('keeps braces that hold a declaration, a comment, or an `else` in place', () => {
    for (const body of [
      '|if (done) {\n    int a = 1;\n}',
      '|if (done) {\n    // why\n    n = 1;\n}',
      '|if (done) {\n    if (n > 1) n = 1;\n} else n = 2;',
      '|if (done) {\n    n = 1;\n    n = 2;\n}',
    ]) expect(ids(method(body)), body).not.toContain('remove-braces')
    const inner = 'if (done) f|or (int num : nums) {\n    if (num > 1) n++;\n}\nelse n = 2;'
    expect(ids(method(inner))).not.toContain('remove-braces')
  })

  it('unwraps the body', () => {
    expectResult('unwrap', '|if (done) {\n    n = 1;\n    // two\n    n = 2;\n}\nn = 3;', 'n = 1;\n// two\nn = 2;\nn = 3;')
    expectResult('unwrap', 'if (done) {\n    return 1;\n} els|e {\n    n = 2;\n}\nreturn n;', 'if (done) {\n    return 1;\n}\nn = 2;\nreturn n;')
    expectResult('unwrap', '|for (int i = 0; i < 3; i++) {\n    n++;\n}', 'n++;')
  })

  it('does not unwrap when the result would not compile', () => {
    for (const body of [
      '|for (int i = 0; i < 3; i++) {\n    n += i;\n}',
      '|for (int num : nums) {\n    if (done) break;\n    n++;\n}',
      '|if (done) {\n    return 1;\n}\nreturn 2;',
      '|if (done) {\n    int a = 1;\n}\nint a = 2;',
      '|while (true) {\n    if (done) return 1;\n}',
    ]) expect(ids(method(body)), body).not.toContain('unwrap')
  })
})
