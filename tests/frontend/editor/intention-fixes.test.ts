import { history, undo } from '@codemirror/commands'
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'

import {
  javaIntentionsAt,
  javaIntentionsExtension,
  showJavaIntentions,
  type JavaIntention,
  type JavaIntentionPlan,
} from '../../../src/editor/intentions'
import { runSelectedEditorChoice } from '../../../src/editor/intentions/choices'
import { finishJavaRename, isJavaRenameActive, javaRenameExtension } from '../../../src/editor/rename'
import { java } from '../../../src/java-language'

const IMPORTS = 'import java.util.*;\n\n'

function actions(marked: string): JavaIntention[] {
  const position = marked.indexOf('|')
  return javaIntentionsAt(marked.replace('|', ''), position)
}

function result({ source, changes }: JavaIntentionPlan): string {
  return [...changes].sort((left, right) => right.from - left.from)
    .reduce((text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to), source)
}

function labels(marked: string): string[] {
  return actions(marked).map(({ label }) => label)
}

/** The text after the action whose label starts with the given text. */
function apply(marked: string, label: string): string {
  const action = actions(marked).find((candidate) => candidate.label.startsWith(label))
  expect(action, `${label} in ${JSON.stringify(labels(marked))}`).toBeDefined()
  return result(action!.plan)
}

function solution(body: string, members = '', signature = 'void solve(int n, String s, List<Integer> list, long total)'): string {
  return `${IMPORTS}class Solution {\n    ${signature} {\n        ${body.replace(/\n/g, '\n        ')}\n    }\n${members}}\n`
}

function created(statement: string, name = 'make', imports = ''): string | undefined {
  const plan = actions(imports + solution(statement)).find(({ id }) => id === 'create-method')?.plan
  const line = plan && result(plan).split('\n').find((text) => new RegExp(`(?:private|public) .*\\b${name}\\(`).test(text))
  return line?.trim().replace(/ \{$/, '')
}

describe('create method', () => {
  it('takes the return type from what the code around the call asks for', () => {
    for (const [statement, signature] of [
      ['|make(n);', 'private void make(int n)'],
      ['long x = |make(n);', 'private long make(int n)'],
      ['if (|make(s) && n > 0) return;', 'private boolean make(String s)'],
      ['while (n < |make(s)) n++;', 'private int make(String s)'],
      ['int x = list.get(|make(0));', 'private int make(int value)'],
      ['s = |make(list);', 'private String make(List<Integer> list)'],
      ['int[] a = {|make(n), 2};', 'private int make(int n)'],
      ['int[][] a = new int[|make(n)][];', 'private int make(int n)'],
      ['for (int x : |make(n)) n += x;', 'private int[] make(int n)'],
      ['for (String x : |make(n)) s += x;', 'private List<String> make(int n)'],
      ['Runnable r = () -> |make(n);', 'private void make(int n)'],
      ['list.sort((a, b) -> |make(a, b));', 'private int make(Integer a, Integer b)'],
      ['list.add(|make(n));', 'private int make(int n)'],
      ['n += |make(n);', 'private int make(int n)'],
      ['|make(n)[0] = 3;', 'private int[] make(int n)'],
      ['if (|make(n).equals("a")) return;', 'private String make(int n)'],
      ['long x = |make(n) + other(n);', 'private long make(int n)'],
      ['switch (|make(n)) { default: break; case 1: n++; }', 'private int make(int n)'],
    ] as const) expect(created(statement), statement).toBe(signature)
  })

  it('takes the return type from an assertion', () => {
    const source = (check: string) => `${IMPORTS}import static org.assertj.core.api.Assertions.assertThat;\n\nclass Q {\n    @Test\n    void test() {\n        assertThat(|solve(new int[]{1}, "a"))${check};\n    }\n}\n`
    for (const [check, type] of [
      ['.isEqualTo(3)', 'int'], ['.isEqualTo(3L)', 'long'], ['.isTrue()', 'boolean'], ['.isEqualTo("a")', 'String'],
      ['.isEqualTo(new int[]{1, 2})', 'int[]'], ['.containsExactly(1, 2)', 'int[]'], ['.containsExactly("a", "b")', 'List<String>'],
      ['.isEqualTo(List.of(List.of(1)))', 'List<List<Integer>>'], ['.isDeepEqualTo(new int[][]{{1}})', 'int[][]'],
      ['.containsExactlyInAnyOrderElementsOf(List.of(List.of(1)))', 'List<List<Integer>>'],
    ]) expect(apply(source(check), 'Create method'), check).toContain(`private ${type} solve(int[] ints, String value) {`)
  })

  it('serves every call of the missing method', () => {
    for (const [body, signature] of [
      ['|make(1);\nlong x = make(total);', 'private long make(long value)'],
      ['total += |make(n);\nn = make(n);', 'private int make(int n)'],
      ['assertThat(|make(null)).isEmpty();\nassertThat(make("a")).isEqualTo("b");', 'private String make(String value)'],
      ['assertThat(|make(1)).isEqualTo(1);\nassertThat(make(1)).isEqualTo(3000000000L);', 'private long make(int value)'],
      ['|make(n);\nn = make(n, n);', 'private void make(int n)'],
    ] as const) {
      expect(created(body, 'make', 'import static org.assertj.core.api.Assertions.assertThat;\n'), body).toBe(signature)
    }
  })

  it('names parameters after getters, conversions, and constants', () => {
    expect(created('|make(this.getMaxValue(), s.toCharArray(), Integer.MAX_VALUE, s.length());'))
      .toBe('private void make(Object maxValue, char[] charArray, int maxValue2, int length)')
  })

  it('declares the type variables that its types use', () => {
    const source = `${IMPORTS}class Box<T> {\n    static <E extends Comparable<E>> void sort(List<E> items, E first) {\n        |swap(items, first);\n    }\n\n    T value;\n\n    void set(T next) {\n        store(next);\n    }\n}\n`
    expect(apply(source, 'Create method')).toContain('private static <E extends Comparable<E>> void swap(List<E> items, E first) {')
    const own = source.replace('|', '').replace('store(', '|store(')
    expect(apply(own, 'Create method')).toContain('private void store(T next) {')
  })

  it('adds the imports that the signature needs', () => {
    const source = 'class A {\n    int f() {\n        return |sum(java.util.List.of(1));\n    }\n}\n'
    expect(apply(source, 'Create method')).toContain('import java.util.List;\n\nclass A {')
  })

  it('declares an abstract method in an interface', () => {
    const source = 'class A {\n    interface Shape {\n        int area();\n    }\n\n    int f(Shape shape) {\n        return shape.|scale(2);\n    }\n}\n'
    expect(apply(source, 'Create method')).toContain('        int area();\n\n        int scale(int value);\n    }')
  })

  it('names nested types and ends the constants of an enum', () => {
    const source = `class A {\n    void f(Kind kind) {\n        Node node = |make(new Node());\n        kind.size(2);\n    }\n\n    enum Kind {\n        ONE, TWO // two\n    }\n\n    enum Side { LEFT }\n\n    static class Node {\n    }\n}\n`
    expect(apply(source, 'Create method')).toContain('    private Node make(Node node) {')
    const own = source.replace('|', '')
    expect(apply(own.replace('kind.size', 'kind.|size'), 'Create method'))
      .toContain('        ONE, TWO // two\n        ;\n\n        public void size(int value) {\n            \n        }\n    }')
    expect(apply(own.replace('kind.size', 'Side.LEFT.|size'), 'Create method'))
      .toContain('    enum Side { LEFT;\n\n        public void size(int value) {\n            \n        }\n    }')
  })

  it('leaves calls alone that an unknown or inherited type may answer', () => {
    for (const source of [
      'class A extends Missing {\n    void f() {\n        |make();\n    }\n}\n',
      'import static com.example.Tools.*;\n\nclass A {\n    void f() {\n        |make();\n    }\n}\n',
      solution('s.|make(n);'),
      solution('unknown.|make(n);'),
    ]) expect(labels(source)).toEqual([])
  })
})

describe('create constructor', () => {
  const node = (members: string, body = 'Node node = new |Node(1, null);') => (
    `class A {\n    void f() {\n        ${body}\n    }\n\n    static class Node {\n${members}    }\n}\n`
  )

  it('sets the fields that the arguments fit', () => {
    expect(apply(node('        int val;\n        Node next;\n'), "Create constructor 'Node'"))
      .toContain('        Node next;\n\n        Node(int val, Node next) {\n            this.val = val;\n            this.next = next;\n        }\n    }')
  })

  it('keeps the default constructor when it is used', () => {
    expect(apply(node('        int val;\n        Node next;\n', 'Node node = new |Node(1, null);\n        Node other = new Node();'), 'Create constructor'))
      .toContain('        Node next;\n\n        Node() {\n            \n        }\n\n        Node(int val, Node next) {')
  })

  it('adds an overload next to the constructors there are', () => {
    const source = node('        int val;\n        Node next;\n\n        Node(int val) {\n            this.val = val;\n        }\n')
    expect(labels(source)).toEqual(["Create constructor 'Node'"])
    expect(apply(source, 'Create constructor')).toContain('        }\n\n        Node(int val, Node next) {')
  })
})

describe('change signature', () => {
  const source = (call: string, method: string) => `${IMPORTS}class A {\n    void f(int a, long b, String s) {\n        ${call}\n    }\n\n${method}}\n`

  it('adds two parameters at once', () => {
    const text = apply(source('|go(s, a, b);', '    void go(String s) {\n    }\n'), "Add 'int' and 'long' as 2nd and 3rd parameters")
    expect(text).toContain('void go(String s, int a, long b) {')
  })

  it('takes the name a recursive call already uses', () => {
    const text = apply(source('|go(s, 0);', '    void go(String s) {\n        go(s, depth + 1);\n    }\n'), "Add 'int' as 2nd parameter")
    expect(text).toContain('void go(String s, int depth) {')
  })

  it('adds the parameter that suits every call', () => {
    const source = `${IMPORTS}class Q {
    void a(int[][] grid) {
        |dfs(grid, 0, 0, 1, new HashSet<>());
    }

    void dfs(int[][] grid, int col, double sum, Set<String> seen) {
        dfs(grid, row, col + 1, sum, seen);
        dfs(grid, row + 1, col, sum, seen);
    }
}
`
    expect(labels(source)[0]).toBe("Add 'int' as 2nd parameter to method 'dfs()'")
    expect(apply(source, 'Add')).toContain('void dfs(int[][] grid, int row, int col, double sum, Set<String> seen)')
  })

  it('removes a parameter that the method only hands on', () => {
    const text = apply(
      source('|go(a);\n        go(1, s);', '    void go(int depth, String unused) {\n        if (depth > 0) go(depth - 1, unused);\n    }\n'),
      "Remove 2nd parameter from method 'go()'",
    )
    expect(text).toContain('go(a);\n        go(1);')
    expect(text).toContain('void go(int depth) {\n        if (depth > 0) go(depth - 1);')
  })

  it('changes a parameter type unless its uses need the old one', () => {
    const method = '    void go(int x) {\n        long y = x;\n    }\n'
    expect(apply(source('|go(b);', method), "Change 1st parameter of method 'go()' from 'int' to 'long'")).toContain('void go(long x) {')
    expect(labels(source('|go(b);', method.replace('long y', 'int y')))).not.toContain("Change 1st parameter of method 'go()' from 'int' to 'long'")
  })

  it('keeps a signature that another method overrides', () => {
    const text = 'class A {\n    void f(B b) {\n        b.|go(1);\n    }\n\n    static class B {\n        void go() {\n        }\n    }\n\n    static class C extends B {\n        @Override\n        void go() {\n        }\n    }\n}\n'
    expect(labels(text)).toEqual(["Create method 'go'"])
  })
})

describe('create variable', () => {
  it('steps through the type and the value of a new local variable, then past the declaration', () => {
    const { plan } = actions(solution('|count++;')).find(({ label }) => label.startsWith('Create local'))!
    const text = result(plan)
    expect(plan.fields!.map(({ from, to }) => text.slice(from, to))).toEqual(['int', '0'])
    expect(text.slice(0, plan.selection.from)).toMatch(/int count = 0;$/)
  })

  it('declares a local variable where all its uses see it', () => {
    expect(apply(solution('for (int i = 0; i < n; i++) {\n    |count++;\n}\nn = count;'), "Create local variable 'count'"))
      .toContain('        int count = 0;\n        for (int i = 0; i < n; i++) {\n            count++;')
    expect(apply(solution('|x = total * 2;\nn++;'), 'Create local')).toContain('        long x = total * 2;\n')
    expect(apply(solution('for (|i = 0; i < n; i++) n--;'), 'Create local')).toContain('for (int i = 0; i < n; i++)')
    expect(apply(solution('if (|done) return;'), 'Create local')).toContain('        boolean done = false;\n        if (done) return;')
    expect(apply(solution('list.add(|x);'), 'Create local')).toContain('        int x = 0;\n        list.add(x);')
  })

  it('declares a variable in front of the loop whose rounds pass it on', () => {
    const loop = (body: string) => apply(solution(`for (int x : list) {\n    ${body}\n}`), 'Create local').replace(/^[^]*?\{\n[^]*?\{\n|\n    \}\n\}\n$/g, '').replace(/^ {8}/gm, '')
    for (const [body, type, value] of [
      ['|max = Math.max(max, x);', 'int', '0'],
      ['|count++;', 'int', '0'],
      ['|text += "a";', 'String', '""'],
      ['if (|last == x) n++;\n    last = x;', 'int', '0'],
      ['for (int y : list) if (|last == y) n++;\n    last = x;', 'int', '0'],
    ] as const) {
      const name = /\|(\w+)/.exec(body)![1]
      expect(loop(body)).toBe(`${type} ${name} = ${value};\nfor (int x : list) {\n    ${body.replace('|', '')}\n}`)
    }
    expect(loop('for (int y : list) |sum += y;\n    n = sum;')).toBe('for (int x : list) {\n    int sum = 0;\n    for (int y : list) sum += y;\n    n = sum;\n}')
    expect(loop('|half = x / 2;\n    n = half;')).toBe('for (int x : list) {\n    int half = x / 2;\n    n = half;\n}')
    expect(loop('if (x > |limit) n++;')).toBe('for (int x : list) {\n    int limit = 0;\n    if (x > limit) n++;\n}')
    expect(apply(solution('|x = x + 1;'), 'Create local')).toContain('        int x = 0;\n        x = x + 1;')
  })

  it('leaves the type to the user when no use tells it, after the actions that know more', () => {
    for (const [use, name] of [['|map.put(1, 2);', 'map'], ['System.out.println(|sum);', 'sum'], ['|head.next = null;', 'head'], ['var x = |thing;', 'thing']] as const) {
      const [local, parameter, field] = actions(solution(use))
      expect([local, parameter, field].map(({ detail }) => detail)).toEqual([`Object ${name} = null;`, `Object ${name}`, `private Object ${name};`])
      const text = result(local.plan)
      expect(local.plan.fields!.map(({ from, to }) => text.slice(from, to))).toEqual(['Object', 'null'])
    }
    expect(labels('class A {\n    void f(Node node) {\n        node.|children.add(1);\n    }\n    static class Node {\n    }\n}\n')).toEqual(["Create field 'children' in 'Node'"])
    expect(labels(solution('make(|thing);'))).toEqual(["Create method 'make'", "Create local variable 'thing'", "Create parameter 'thing'", "Create field 'thing'"])
    for (const name of ['j|ava.util.Arrays.sort(null);', '|thing;', 'Missin|g.run();']) expect(labels(solution(name)), name).toEqual([])
  })

  it('looks past `new ArrayList<>()` for what is in the list', () => {
    const type = (body: string) => apply(solution(body, '', 'List<String> solve(int n)'), 'Create local')
    expect(type('|answer = new ArrayList<>();\nreturn answer;')).toContain('List<String> answer = new ArrayList<>();')
    expect(type('for (char c : "ab".toCharArray()) |text = c + text;\nreturn List.of(text.trim(), text);')).toContain('String text = "";')
    expect(type('|answer = new ArrayList<>();\nfor (int x : answer) n++;\nreturn null;')).toContain('ArrayList<Object> answer = new ArrayList<>();')
  })

  it('offers a parameter and a field after it', () => {
    const source = `class A {\n    static int seen;\n\n    static int go(int n) {\n        return n == 0 ? |start : go(n - 1);\n    }\n\n    void f() {\n        go(3);\n    }\n}\n`
    expect(labels(source).slice(0, 3)).toEqual(["Create local variable 'start'", "Create parameter 'start'", "Create field 'start'"])
    const parameter = apply(source, 'Create parameter')
    expect(parameter).toContain('static int go(int n, int start) {\n        return n == 0 ? start : go(n - 1, start);')
    expect(parameter).toContain('        go(3, 0);')
    expect(apply(source, 'Create field')).toContain('    static int seen;\n    private static int start;\n')
  })

  it('creates a missing field of a class in the file', () => {
    const source = 'class A {\n    int f(Node node) {\n        return node.|size;\n    }\n\n    static class Node {\n        Node next;\n\n        Node(Node next, int[] data) {\n            this.data = data;\n        }\n    }\n}\n'
    expect(apply(source, "Create field 'size' in 'Node'")).toContain('        Node next;\n        int size;\n')
    expect(apply(source.replace('|', '').replace('this.data', 'this.|data'), "Create field 'data'")).toContain('        private int[] data;\n')
  })

  it('stays away from classes and from names that may be declared elsewhere', () => {
    for (const source of [
      solution('Missing.|size = 1;'),
      'class A extends Missing {\n    int f() {\n        return |size;\n    }\n}\n',
    ]) expect(labels(source)).toEqual([])
  })
})

describe('create class', () => {
  it('creates a nested class with the fields its creation shows', () => {
    expect(apply(solution('Pair pair = new |Pair(n, s);'), "Create class 'Pair'")).toContain(`    }

    private static class Pair {
        int n;
        String s;

        Pair(int n, String s) {
            this.n = n;
            this.s = s;
        }
    }
}`)
    expect(apply(solution('|Pair pair = null;'), 'Create class')).toContain('    private static class Pair {\n        \n    }\n}')
  })

  it('puts the class of a nested class beside it', () => {
    const source = (use: string, created = '') => `class Solution {\n    static class Node {\n        ${use} next;\n    }\n${created}}\n`
    expect(apply(source('|Edge'), 'Create class')).toBe(source('Edge', '\n    private static class Edge {\n        \n    }\n'))
  })

  it('leaves classes alone that may exist', () => {
    for (const source of [
      'class A {\n    |ArrayDeque x;\n}\n',
      'import com.example.Pair;\n\nclass A {\n    |Pair x;\n}\n',
      'import com.example.*;\n\nclass A {\n    |Pair x;\n}\n',
      'class A<T> {\n    |T x;\n}\n',
    ]) expect(labels(source)).toEqual([])
  })
})

describe('types that do not fit', () => {
  it('converts the value', () => {
    for (const [before, label, after] of [
      ['n = |total * 2;', "Cast to 'int'", 'n = (int) (total * 2);'],
      ['s = |n;', "Wrap with 'String.valueOf()'", 's = String.valueOf(n);'],
      ['s = |new StringBuilder(s).reverse();', "Call 'toString()'", 's = new StringBuilder(s).reverse().toString();'],
      ['n = |s;', "Wrap with 'Integer.parseInt()'", 'n = Integer.parseInt(s);'],
      ['Long big = |1;', "Convert to a 'long' literal", 'Long big = 1L;'],
      ['Object o = s;\ns = |o;', "Cast to 'String'", 's = (String) o;'],
      ['list.set(|total, 1);', "Cast to 'int'", 'list.set((int) total, 1);'],
    ] as const) expect(apply(solution(before), label), before).toContain(after)
  })

  it('casts an index and the size of an array', () => {
    for (const [before, after] of [
      ['n = a[|total % n];', 'n = a[(int) (total % n)];'],
      ['a[|total]++;', 'a[(int) total]++;'],
      ['a = new int[|total + 1];', 'a = new int[(int) (total + 1)];'],
    ] as const) {
      const source = solution(before, '', 'void solve(int n, int[] a, long total)')
      expect(labels(source), before).toEqual(["Cast to 'int'"])
      expect(apply(source, 'Cast'), before).toContain(after)
    }
    expect(labels(solution("n = a[|s.charAt(0) - 'a'] + a[n];", '', 'void solve(int n, int[] a, String s)'))).toEqual([])
  })

  it('writes the value the place asks for before it changes the type of the place', () => {
    for (const [before, label, after] of [
      ['long[] dp = |new int[n + 1];', "Create 'long[]' instead", 'long[] dp = new long[n + 1];'],
      ['long[][] dp = |new int[n][];', "Create 'long[][]' instead", 'long[][] dp = new long[n][];'],
      ['long[] dp = |new int[]{1, n};', "Create 'long[]' instead", 'long[] dp = new long[]{1, n};'],
      ['char c = |"a";', 'Replace with a character literal', "char c = 'a';"],
      ['char c = |"\'";', 'Replace with a character literal', "char c = '\\'';"],
      ["s = |'\"';", 'Replace with a string literal', 's = "\\"";'],
      ['if (s.charAt(0) |== "a") n++;', 'Replace with a character literal', "if (s.charAt(0) == 'a') n++;"],
      ['Integer[] a = |list;', "Convert with 'toArray()'", 'Integer[] a = list.toArray(new Integer[0]);'],
      ['int[] a = |list;', "Convert with 'toArray()'", 'int[] a = list.stream().mapToInt(Integer::intValue).toArray();'],
    ] as const) {
      expect(labels(solution(before))[0], before).toBe(label)
      expect(apply(solution(before), label), before).toContain(after)
    }
    for (const statement of ['int[] a = |new long[]{total};', 'char c = |"ab";', 'if (s == |"a") n++;', 'String[] a = |list;', 'long[] a = |list;']) {
      expect(labels(solution(statement)).filter((label) => /^(?:Create|Replace with|Convert)/.test(label)), statement).toEqual([])
    }
  })

  it('turns a list into the array that the problem asks for before it changes the signature', () => {
    for (const value of ['list', 'list.toArray()']) {
      const source = `${IMPORTS}class A {\n    @Test\n    void test() {\n        merge(1);\n    }\n\n    public int[][] merge(int n) {\n        List<int[]> list = new ArrayList<>();\n        return |${value};\n    }\n}\n`
      expect(labels(source), value).toEqual(["Convert with 'toArray()'", expect.stringMatching(/^Make 'merge\(\)' return/)])
      expect(apply(source, 'Convert')).toContain('return list.toArray(new int[0][]);')
    }
  })

  it('asks each kind of object for its size in its own way', () => {
    const signature = 'void solve(int n, String s, List<Integer> list, int[][] grid, StringBuilder sb, Map<String, int[]> map)'
    for (const [before, after] of [
      ['n = s.|length;', 'n = s.length();'],
      ['n = s.|size() - 1;', 'n = s.length() - 1;'],
      ['n = sb.|size();', 'n = sb.length();'],
      ['n = grid[0].|length();', 'n = grid[0].length;'],
      ['|for (int i = 0; i < grid.size(); i++) n++;', 'i < grid.length; i++'],
      ['n = list.|length;', 'n = list.size();'],
      ['n = map.|length();', 'n = map.size();'],
      ['n = map.get(s).|size();', 'n = map.get(s).length;'],
    ] as const) expect(apply(solution(before, '', signature), 'Replace with'), before).toContain(after)
    for (const statement of ['n = s.|length();', 'n = grid.|length;', 'n = list.|size();', 'n = other.|size();', 'n = s.|size(1);', 'n = this.|size;']) {
      expect(labels(solution(statement, '', signature)).filter((label) => label.startsWith('Replace')), statement).toEqual([])
    }
  })

  it('changes the type of the variable when every use allows it', () => {
    expect(apply(solution('int x = |total;\nlong y = x;'), "Change type of 'x' to 'long'")).toContain('long x = total;')
    expect(labels(solution('int x = |total;\nint y = x;'))).toEqual(["Cast to 'int'"])
    expect(apply(solution('for (String |x : list) n++;'), "Change type of 'x' to 'Integer'")).toContain('for (Integer x : list)')
  })

  it('changes the return type, last for the method that the tests call', () => {
    const source = (modifiers: string) => `class A {\n    @Test\n    void test() {\n        solve(1);\n    }\n\n    ${modifiers}int solve(long n) {\n        return |n * 2;\n    }\n}\n`
    expect(apply(source('private '), "Make 'solve()' return 'long'")).toContain('private long solve(long n)')
    expect(labels(source('private ')).slice(0, 2)).toEqual(["Cast to 'int'", "Make 'solve()' return 'long'"])
    expect(labels(source('public ')).at(-1)).toBe("Make 'solve()' return 'long'")
    expect(apply('class A {\n    void f(int n) {\n        return |n;\n    }\n}\n', "Make 'f()' return 'int'")).toContain('int f(int n) {')
  })

  it('finds nothing wrong with conversions Java makes itself', () => {
    for (const statement of [
      'long x = |n;', 'byte b = |1;', "char c = |97;", 'n += |total;', 'Object o = |n;', 'double d = |total;',
      'List<Long> x = |new ArrayList<>();', 'Comparator<String> c = |(a, b) -> 0;', 'Integer x = |n;', 'String x = |null;',
    ]) expect(labels(solution(statement)), statement).toEqual([])
  })
})

describe('convert loop', () => {
  it('runs over the elements when the index only reads them', () => {
    for (const [before, after] of [
      ['int[] nums = {1};\n|for (int i = 0; i < nums.length; i++) {\n    n += nums[i];\n}', 'for (int num : nums) {\n            n += num;\n        }'],
      ['|for (int i = 0; i < list.size(); i++) n += list.get(i);', 'for (Integer i : list) n += i;'],
      ['|for (int i = 0; i < s.length(); i++) {\n    char c = s.charAt(i);\n    if (c == 1) n += c;\n}', 'for (char c : s.toCharArray()) {\n            if (c == 1) n += c;\n        }'],
    ] as const) expect(apply(solution(before), "Replace with enhanced 'for'"), before).toContain(after)
  })

  it('gives the element the name of the index only when the body has no other use for that name', () => {
    const body = 'n += list.get(i);\n    new Object() { int i = 1; int twice() { return i * 2; } };'
    expect(apply(solution(`|for (int i = 0; i < list.size(); i++) {\n    ${body}\n}`), "Replace with enhanced 'for'"))
      .toContain('for (Integer i2 : list) {\n            n += i2;')
  })

  it('keeps a variable beside the element when it does not always hold it', () => {
    const loop = (body: string) => apply(solution(`int[] nums = {1};\n|for (int i = 0; i < nums.length; i++) {\n    ${body}\n}`), "Replace with enhanced 'for'")
    expect(loop('int x = nums[i];\n    x /= 2;\n    n += nums[i] - x;'))
      .toContain('for (int num : nums) {\n            int x = num;\n            x /= 2;\n            n += num - x;')
    expect(loop('long x = nums[i];\n    int y = nums[i];')).toContain('for (int num : nums) {\n            long x = num;\n            int y = num;')
    expect(loop('int x = nums[i];\n    x /= 2;')).toContain('for (int x : nums) {\n            x /= 2;')
  })

  it('keeps the index when it means more or the elements change', () => {
    for (const body of ['nums[i] = 1;', 'n += nums[i] + i;', 'nums[0] = nums[i];', 'fill(nums, nums[i]);', 'nums = null; n = nums[i];', 'n++;']) {
      const source = solution(`int[] nums = {1};\n|for (int i = 0; i < nums.length; i++) { ${body} }`, '    void fill(int[] a, int b) {\n    }\n')
      expect(labels(source), body).not.toContain("Replace with enhanced 'for'")
    }
  })

  it('keeps comments in place', () => {
    expect(apply(solution('int[] nums = {1};\n|for (int i = 0; i < nums.length; i++) {\n    int x = nums[i]; // the number\n    n += x;\n}'), "Replace with enhanced 'for'"))
      .toContain('for (int x : nums) {\n            // the number\n            n += x;')
    expect(apply(solution('|for (int x : list) // each number\n    n += x;'), "Replace with indexed 'for'"))
      .toContain('for (int i = 0; i < list.size(); i++) { // each number\n            int x = list.get(i);\n            n += x;\n        }')
  })

  it.each([
    ['{ int x = nums[i]; // the number\n    n += x;\n}', '{ // the number\n            n += x;\n        }'],
    ['{ int x = nums[i]; n += x; }', '{ n += x; }'],
    ['{int x = nums[i]; n += x;}', '{ n += x;}'],
    ['{ int x = nums[i];\n    n += x;\n}', '{\n            n += x;\n        }'],
    ['{\n    int x = nums[i]; n += x;\n}', '{\n            n += x;\n        }'],
  ])('leaves no gap where the element was declared in %j', (body, expected) => {
    expect(apply(solution(`int[] nums = {1};\n|for (int i = 0; i < nums.length; i++) ${body}`), "Replace with enhanced 'for'"))
      .toContain(`for (int x : nums) ${expected}\n`)
  })

  it('introduces an index that is free', () => {
    expect(apply(solution('int[] nums = {1};\nfor (int i = 0; i < 2; i++) {\n    |for (int num : nums) {\n        n += num;\n    }\n}'), "Replace with indexed 'for'"))
      .toContain('for (int j = 0; j < nums.length; j++) {\n                int num = nums[j];\n                n += num;')
    expect(apply(solution('|for (int x : list) n += x;'), "Replace with indexed 'for'"))
      .toContain('for (int i = 0; i < list.size(); i++) {\n            int x = list.get(i);\n            n += x;\n        }')
    expect(labels(solution('|for (int x : new HashSet<>(list)) n += x;'))).not.toContain("Replace with indexed 'for'")
  })

  it('lets the user name the new variable everywhere in the same undo step', () => {
    const marked = solution('|for (int i = 0; i < list.size(); i++) {\n    n += list.get(i);\n    total += list.get(i);\n}')
    const source = marked.replace('|', '')
    let state = EditorState.create({
      doc: source,
      selection: { anchor: marked.indexOf('|') },
      extensions: [java(), history(), javaIntentionsExtension, javaRenameExtension],
    })
    const view = {
      get state() { return state },
      dispatch: (spec: TransactionSpec | readonly Transaction[]) => {
        state = Array.isArray(spec) ? spec.at(-1).state : state.update(spec as TransactionSpec).state
      },
      focus: () => undefined,
    } as unknown as EditorView
    expect(showJavaIntentions(view)).toBe(true)
    expect(runSelectedEditorChoice(view)).toBe(true)
    expect(isJavaRenameActive(state)).toBe(true)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('i')
    view.dispatch(state.replaceSelection('value'))
    expect(finishJavaRename(view)).toBe(true)
    expect(state.doc.toString()).toContain('for (Integer value : list) {\n            n += value;\n            total += value;')
    expect(undo(view)).toBe(true)
    expect(state.doc.toString()).toBe(source)
  })
})
