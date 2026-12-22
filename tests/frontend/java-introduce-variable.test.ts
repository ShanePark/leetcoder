import { describe, expect, it } from 'vitest'
import {
  findJavaExpressionOccurrences,
  findJavaExpressionsAt,
  planJavaVariableIntroduction,
  type JavaVariableIntroduction,
} from '../../src/java-refactor'
import { createJavaTypeModel } from '../../src/java-types'

const HEAD = `import java.util.*;

class S {
    int total;
    int helper(int value) { return value + 1; }
    int count() { return total++; }
    static void use(Object... values) { }
    int f(int[] nums, int[][] grid, String s, List<Integer> list, Map<Integer, Integer> map, int n) {
`
const TAIL = '\n    }\n}\n'

/** Put `body` into a method of a class; `«` and `»` or `|` mark the selection. */
function inMethod(body: string): { source: string; from: number; to: number } {
  const marked = HEAD + body.split('\n').map((line) => (line ? `        ${line}` : line)).join('\n') + TAIL
  const caret = marked.indexOf('|')
  if (caret >= 0 && !marked.includes('«')) return { source: marked.replace('|', ''), from: caret, to: caret }
  const from = marked.indexOf('«')
  return { source: marked.replace(/[«»]/g, ''), from, to: marked.indexOf('»') - 1 }
}

function apply(source: string, { changes, nameRanges, name }: JavaVariableIntroduction): string {
  let result = source
  for (const { from, to, insert } of [...changes].reverse()) result = result.slice(0, from) + insert + result.slice(to)
  expect(nameRanges.map((range) => result.slice(range.from, range.to))).toEqual(nameRanges.map(() => name))
  expect(result.startsWith(HEAD) && result.endsWith(TAIL)).toBe(true)
  return result.slice(HEAD.length, -TAIL.length).split('\n').map((line) => line.replace(/^ {8}/, '')).join('\n')
}

/** The method's body after the refactoring, or the reason it is refused. */
function introduce(body: string, scope: 'one' | 'all' = 'one'): string {
  const { source, from, to } = inMethod(body)
  const types = createJavaTypeModel(source)
  const plan = planJavaVariableIntroduction(types, from, to, scope === 'all' ? findJavaExpressionOccurrences(types, from, to) : [])
  return 'reason' in plan ? plan.reason : apply(source, plan)
}

const LOOP = 'The loop can change the value of the expression, so it cannot be evaluated once before the loop.'

describe('where Introduce Variable puts the declaration', () => {
  it.each([
    ['a statement that starts on an earlier line', 'use(s,\n    «n + 1»);', 'int i = n + 1;\nuse(s,\n    i);'],
    ['a chain over several lines', 'use(1);\nlist.stream()\n    .map(«n + 1» > 2 ? x -> x : x -> 0)\n    .count();',
      'use(1);\nint i = n + 1;\nlist.stream()\n    .map(i > 2 ? x -> x : x -> 0)\n    .count();'],
    ['a statement after another one on its line', 'use(1); use(«n + 1»);', 'use(1);\nint i = n + 1;\nuse(i);'],
    ['a body without braces', 'if (n > 0) use(«n + 1»);', 'if (n > 0) {\n    int i = n + 1;\n    use(i);\n}'],
    ['a body without braces on its own line', 'for (int x : nums)\n    use(«x + 1»);\nuse(2);',
      'for (int x : nums) {\n    int i = x + 1;\n    use(i);\n}\nuse(2);'],
    ['an else without braces', 'if (n > 0) use(1);\nelse use(«n + 1»);', 'if (n > 0) use(1);\nelse {\n    int i = n + 1;\n    use(i);\n}'],
    ['the condition of an else if', 'if (n > 0) {\n    use(1);\n} else if («s.length()» > n) {\n    use(2);\n}',
      'if (n > 0) {\n    use(1);\n} else {\n    int length = s.length();\n    if (length > n) {\n        use(2);\n    }\n}'],
    ['a lambda with an expression body', 'list.forEach(x -> use(«x + 1»));', 'list.forEach(x -> {\n    int i = x + 1;\n    use(i);\n});'],
    ['a lambda that returns its body', 'list.sort((a, b) -> «b - a» + 0);', 'list.sort((a, b) -> {\n    int i = b - a;\n    return i + 0;\n});'],
    ['a case', 'switch (n) {\n    case 1:\n        use(«n + 1»);\n}', 'switch (n) {\n    case 1:\n        int i = n + 1;\n        use(i);\n}'],
    ['a case with an arrow that has a value', 'String t = switch (n) {\n    case 1 -> "a" + «n * 2»;\n    default -> "";\n};',
      'String t = switch (n) {\n    case 1 -> {\n        int i = n * 2;\n        yield "a" + i;\n    }\n    default -> "";\n};'],
    ['a case with an arrow that runs a statement', 'switch (n) {\n    case 1 -> use(«n * 2»);\n    default -> use(0);\n}',
      'switch (n) {\n    case 1 -> {\n        int i = n * 2;\n        use(i);\n    }\n    default -> use(0);\n}'],
    ['a statement of its own', '«helper(1)»;', 'int helper = helper(1);'],
    ['a blank line before the statement', 'use(1);\n\nuse(«n + 1»);', 'use(1);\n\nint i = n + 1;\nuse(i);'],
  ])('%s', (_, before, after) => {
    expect(introduce(before)).toBe(after)
  })

  it('indents with tabs in a file that does', () => {
    const plain = 'class S {\n\tint f(int n) {\n\t\tif (n > 1)\n\t\t\treturn n + 1;\n\t\treturn n;\n\t}\n}\n'
    const plan = planJavaVariableIntroduction(createJavaTypeModel(plain), plain.indexOf('n + 1'), plain.indexOf('n + 1') + 5)
    if ('reason' in plan) throw new Error(plan.reason)
    let result = plain
    for (const { from, to, insert } of [...plan.changes].reverse()) result = result.slice(0, from) + insert + result.slice(to)
    expect(result).toBe('class S {\n\tint f(int n) {\n\t\tif (n > 1) {\n\t\t\tint i = n + 1;\n\t\t\treturn i;\n\t\t}\n\t\treturn n;\n\t}\n}\n')
  })

  it('expands a method on one line', () => {
    const source = 'class S { int f(int n) { return n + 1; } }'
    const plan = planJavaVariableIntroduction(createJavaTypeModel(source), source.indexOf('n + 1'), source.indexOf('n + 1') + 5)
    if ('reason' in plan) throw new Error(plan.reason)
    let result = source
    for (const { from, to, insert } of [...plan.changes].reverse()) result = result.slice(0, from) + insert + result.slice(to)
    expect(result).toBe('class S { int f(int n) {\n    int i = n + 1;\n    return i;\n} }')
  })
})

describe('what Introduce Variable refuses because the value would differ', () => {
  it.each([
    ['a loop that changes a variable', 'while («n > 0») {\n    n--;\n}', LOOP],
    ['a loop that shrinks a collection', 'while («list.size()» > 1) {\n    list.remove(0);\n}', LOOP],
    ['a loop that calls a method that changes a field', 'while («total + 1» < n) {\n    count();\n}', LOOP],
    ['a loop that shrinks a map through its view', 'Collection<Integer> values = map.values();\nwhile («values.size()» > 1) {\n    map.remove(1);\n}', LOOP],
    ['a loop that writes an array behind a list', 'Integer[] a = {1};\nList<Integer> view = Arrays.asList(a);\nwhile («view.get(0)» < 5) {\n    a[0]++;\n}', LOOP],
    ['a call repeated by its loop', 'while («count()» < n) {\n    use(1);\n}', 'The expression has to be evaluated on every iteration of the loop.'],
    ['a variable of the loop', 'for (int i = 0; «i < n»; i++) {\n    use(i);\n}', "'i' does not exist before the statement."],
    ['an earlier write in the statement', 'use(n++, «n»);', "'n++' changes the value of the expression before it is evaluated."],
    ['a guard with ||', 'if (n == 0 || «nums[n - 1]» > 0) use(1);',
      "The expression is evaluated only when the left side of '||' is false, and evaluating it earlier could fail."],
    ['a guard with an else', 'if (n > 0 && «nums[n - 1]» > 0) use(1);\nelse use(2);',
      "The expression is evaluated only when the left side of '&&' is true, and evaluating it earlier could fail."],
    ['a branch of a conditional', 'use(n > 0 ? «nums[n - 1]» : 0);',
      "The expression is evaluated only in one branch of '?:', and evaluating it earlier could fail."],
    ['a constant loop condition', 'while («true») {\n    if (n > 1) break;\n}', 'Java has to see that the condition of the loop is constant.'],
    ['a value that is not used', '«n = 1»;', 'The value of the assignment is not used.'],
    ['a value that is not used at the start of a loop', 'for («n = 1»; n < 5; n++) use(n);', 'The value of the assignment is not used.'],
    ['a value that is not used after a round of a loop', 'for (; n < 5; use(1), «n += 2») use(n);', 'The value of the assignment is not used.'],
    ['a call without a value', '«list.clear()»;', "'clear' does not return a value."],
    ['a target of an assignment', '«nums[0]» = 1;', 'The selected expression is written to, so it has to stay.'],
    ['a part that Java groups otherwise', 'use(n - «1 + n»);', 'Java does not evaluate the selected operands on their own.'],
    ['a class name', 'use(«Math».max(1, 2));', 'Select an expression to introduce a variable.'],
  ])('%s', (_, body, reason) => {
    expect(introduce(body)).toBe(reason)
  })

  it.each([
    ['the length of an array in a loop condition', 'for (int i = 0; i < «nums.length»; i++) {\n    nums[i]++;\n}',
      'int length = nums.length;\nfor (int i = 0; i < length; i++) {\n    nums[i]++;\n}'],
    ['the width of a grid whose cells change', 'for (int j = 0; j < «grid[0].length»; j++) {\n    grid[0][j] = 1;\n}',
      'int length = grid[0].length;\nfor (int j = 0; j < length; j++) {\n    grid[0][j] = 1;\n}'],
    ['a string while a builder grows', 'StringBuilder out = new StringBuilder();\nfor (int i = 0; i < «s.length()»; i++) {\n    out.append(s.charAt(i));\n}',
      'StringBuilder out = new StringBuilder();\nint length = s.length();\nfor (int i = 0; i < length; i++) {\n    out.append(s.charAt(i));\n}'],
    ['a list while a map is filled by a method reference', 'for (int i = 0; i < «list.size()»; i++) {\n    map.merge(i, 1, Integer::sum);\n}',
      'int size = list.size();\nfor (int i = 0; i < size; i++) {\n    map.merge(i, 1, Integer::sum);\n}'],
    ['a guarded expression that cannot fail', 'if (n > 0 || «n + 1» > 5) use(1);', 'int i = n + 1;\nif (n > 0 || i > 5) use(1);'],
    ['a guarded expression that is evaluated anyway', 'if (n < nums.length || n < 2 * «nums.length») use(1);',
      'int length = nums.length;\nif (n < nums.length || n < 2 * length) use(1);'],
  ])('but not %s', (_, before, after) => {
    expect(introduce(before)).toBe(after)
  })

  it('nests an if when the left side of && protects the expression', () => {
    expect(introduce('if (n > 0 && «nums[n - 1]» > 0) {\n    use(1);\n}')).toBe(
      'if (n > 0) {\n    int num = nums[n - 1];\n    if (num > 0) {\n        use(1);\n    }\n}',
    )
  })
})

describe('Introduce Variable beside a statement that is still being written', () => {
  it.each([
    'int x =', 'n +=', 'int x = n +', 'String t = "ab', 'if (n > ', 'helper(1, ', 'list.add(', 'int[] a = {1, ', 'int x = n > 1 ? ', 'for (int j = 0; ', 'helper(1)',
  ])('declares the variable before the next statement below %s', (line) => {
    expect(introduce(`${line}\nfor (int i = 0; i < «nums.length»; i++) {\n    use(i);\n}\nuse(nums.length);`, 'all')).toBe(
      `${line}\nint length = nums.length;\nfor (int i = 0; i < length; i++) {\n    use(i);\n}\nuse(length);`,
    )
  })

  it.each([
    ['does not replace a changed value below it', 'n =\nif («n + 1» > 5) use(1);\nn = 5;\nuse(n + 1);', 'n =\nint i = n + 1;\nif (i > 5) use(1);\nn = 5;\nuse(n + 1);'],
    ['counts what the unfinished statement writes', 'use(«n + 1»);\nn +=\nif (n + 1 > 5) use(1);', 'int i = n + 1;\nuse(i);\nn +=\nif (n + 1 > 5) use(1);'],
    ['keeps clear of the name it declares', 'int i =\nif («n + 1» > 5) use(1);', 'int i =\nint i2 = n + 1;\nif (i2 > 5) use(1);'],
    ['reads the type of a variable it declares', 'String t = "ab\nuse(«t.length()»);', 'String t = "ab\nint length = t.length();\nuse(length);'],
  ])('%s', (_, before, after) => {
    expect(introduce(before, 'all')).toBe(after)
  })

  it.each([
    ['the statement itself', 'use(1);\nint x = helper(«n + 1», ', 'Fix the syntax error on line 10 first.'],
    ['a block that is not closed', 'if (n > 1) {\nuse(«n + 1»);\n', 'Fix the syntax error on line 9 first.'],
    ['code that may be valid Java', 'int x = n instanceof Integer i && «i + 1» > 2 ? 1 : 0;', 'The code on line 9 could not be read.'],
  ])('refuses %s', (_, body, reason) => {
    expect(introduce(body)).toBe(reason)
  })
})

describe('occurrences of an expression', () => {
  it('replaces every equal one, whatever its spacing', () => {
    expect(introduce('use(«n * 2»);\nuse(n*2 + 1);\nif (n > 1) {\n    use(n * 2);\n}', 'all')).toBe(
      'int i = n * 2;\nuse(i);\nuse(i + 1);\nif (n > 1) {\n    use(i);\n}',
    )
  })

  it('declares the variable where it covers all of them', () => {
    expect(introduce('if (n > 1) {\n    use(n * 2);\n} else {\n    use(«n * 2»);\n}', 'all')).toBe(
      'int i = n * 2;\nif (n > 1) {\n    use(i);\n} else {\n    use(i);\n}',
    )
  })

  it.each([
    ['the length of an array', 'nums.length * 2', 2],
    ['the size of a collection', 'list.size() + 1', 2],
    ['a field', 'this.total - 1', 2],
    ['an element that may not exist', 'nums[0]', 1],
    ['an element of a list', 'list.get(0)', 1],
    ['a division', '10 / n', 1],
  ])('offers all of them when only a later one always runs, but not if it may fail: %s', (_, expression, count) => {
    const { source, from, to } = inMethod(`if (n > 1) {\n    use(${expression});\n}\nuse(1 - «${expression}»);`.replace(/1 - «([^»]* [-+] [^»]*)»/, '«$1»'))
    expect(findJavaExpressionOccurrences(createJavaTypeModel(source), from, to)).toHaveLength(count)
  })

  it('offers only the selected one when the code asks for null between them', () => {
    const { source, from, to } = inMethod('if (list != null) {\n    use(list.size());\n}\nuse(«list.size()»);')
    expect(findJavaExpressionOccurrences(createJavaTypeModel(source), from, to)).toHaveLength(1)
  })

  it.each([
    ['a write in between', 'use(«n + 1»);\nn = 5;\nuse(n + 1);', 1],
    ['a write after the last one', 'use(«n + 1»);\nuse(n + 1);\nn = 5;', 2],
    ['a write to what the collection holds', 'use(«list.get(0)»);\nlist.set(0, 2);\nuse(list.get(0));', 1],
    ['another variable of that name', 'for (int i = 0; i < 2; i++) use(«i + 1»);\nfor (int i = 0; i < 2; i++) use(i + 1);', 1],
    ['a new object each time', 'use(«new int[n]»);\nuse(new int[n]);', 1],
    ['a call with a side effect', 'use(«count()»);\nuse(count());', 1],
    ['another case', 'switch (n) {\n    case 1:\n        use(«nums[0]»);\n        break;\n    case 2:\n        use(nums[0]);\n}', 1],
    ['the target of an assignment', 'use(«nums[0]»);\nnums[0] = 1;\nuse(nums[0]);', 1],
    ['a part that Java groups otherwise', 'use(«n + 1»);\nuse(2 - n + 1);', 1],
  ])('counts them with %s', (_, body, count) => {
    const { source, from, to } = inMethod(body)
    expect(findJavaExpressionOccurrences(createJavaTypeModel(source), from, to)).toHaveLength(count)
  })
})

describe('the expressions around a caret', () => {
  function expressionsAt(body: string): string[] | string {
    const { source, from } = inMethod(body)
    const found = findJavaExpressionsAt(createJavaTypeModel(source), from)
    return 'reason' in found ? found.reason : found.map((range) => source.slice(range.from, range.to))
  }

  it.each([
    ['the smallest first', 'use(nums[n - 1|] * 2 + n);', ['1', 'n - 1', 'nums[n - 1]', 'nums[n - 1] * 2', 'nums[n - 1] * 2 + n']],
    ['the groups Java forms', 'use(1 + n % 3| == 0);', ['3', 'n % 3', '1 + n % 3', '1 + n % 3 == 0']],
    ['the call before a semicolon', 'helper(1);|', ['helper(1)']],
    ['a call without its parentheses', 'use((n + 1|));', ['1', 'n + 1']],
    ['no void call', 'list.clear(|);', "'clear' does not return a value."],
    ['nothing in a comment', '// n + |1', 'Select an expression to introduce a variable.'],
  ])('are %s', (_, body, expected) => {
    expect(expressionsAt(body)).toEqual(expected)
  })
})

describe('the name and type of the new variable', () => {
  it.each([
    ['nums[0]', 'int num'],
    ['list.get(0)', 'Integer i'],
    ['map.get(n)', 'Integer i'],
    ['s.toCharArray()', 'char[] charArray'],
    ['s.substring(1)', 'String substring'],
    ['Integer.MAX_VALUE', 'int maxValue'],
    ['Integer.parseInt(s)', 'int i'],
    ['(long) n', 'long l'],
    ['new int[]{1, 2}', 'int[] ints'],
    ['new ArrayList<>(list)', 'ArrayList<Integer> arrayList'],
    ['map.entrySet()', 'Set<Map.Entry<Integer, Integer>> entrySet'],
    ['n > 1', 'boolean b'],
    ['String.valueOf(n)', 'String s2'],
    ["'a' + n", 'int i'],
    ['1L << n', 'long l'],
    ['n > 1 ? 1 : 2.0', 'double d'],
    ['int[].class', 'Class<int[]> type'],
  ])('%s gives %s', (expression, declaration) => {
    expect(introduce(`use(«${expression}»);`)).toMatch(new RegExp(`^${declaration.replace(/[[\]<>.?]/g, '\\$&')} = `))
  })

  it.each([
    ['Deque<int[]> deque', 'deque.poll()', 'int[] poll'],
    ['Deque<Integer> deque', 'deque.pop()', 'Integer pop'],
    ['Deque<Integer> deque', 'deque.peek()', 'Integer peek'],
    ['Iterator<Integer> iterator', 'iterator.next()', 'Integer next'],
    ['Deque<int[]> deque', 'deque.pollFirst()', 'int[] first'],
    ['Deque<int[]> deque', 'deque.peekLast()', 'int[] last'],
    ['TreeMap<Integer, String> tree', 'tree.pollFirstEntry()', 'Map.Entry<Integer, String> firstEntry'],
    ['TreeSet<Integer> tree', 'tree.floor(1)', 'Integer floor'],
    ['Queue<int[]> rooms', 'rooms.poll()', 'int[] room'],
    ['List<Integer> list', 'list.remove(0)', 'Integer i'],
  ])('with %s, %s gives %s', (declaration, expression, expected) => {
    expect(introduce(`${declaration} = null;\nuse(«${expression}»);`)).toContain(`\n${expected} = ${expression};`)
  })

  it.each([
    ['byte b = «1»;', 'byte b2 = 1;\nbyte b = b2;'],
    ['char[] chars = {«97», 98};', 'char c = 97;\nchar[] chars = {c, 98};'],
  ])('keeps the type that a constant is narrowed to in %s', (before, after) => {
    expect(introduce(before)).toBe(after)
  })

  it('writes a type that has no automatic import with its package', () => {
    expect(introduce('use(«java.time.Instant.now()»);')).toContain('java.time.Instant ')
  })

  it('keeps clear of names that are declared later in the block', () => {
    expect(introduce('use(«n + 1»);\nint i = 0;')).toBe('int i2 = n + 1;\nuse(i2);\nint i = 0;')
  })
})
