import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { findJavaExtractionsAt, planJavaMethodExtraction } from '../../src/java-refactor'
import { createJavaTypeModel } from '../../src/java-types'

const HEAD = `import java.io.*;
import java.util.*;
import java.util.stream.*;

class S {
    int total;
    static class Node { int val; Node next; }
    int helper(int value) { return value + 1; }
    static void use(Object... values) { }

`
const TAIL = '\n}\n'

/** Put `members` into a class; `«` and `»` or `|` mark the selection. */
function inClass(members: string): { source: string; from: number; to: number } {
  const marked = HEAD + members.split('\n').map((line) => (line ? `    ${line}` : line)).join('\n') + TAIL
  const caret = marked.indexOf('|')
  if (caret >= 0 && !marked.includes('«')) return { source: marked.replace('|', ''), from: caret, to: caret }
  const from = marked.indexOf('«')
  return { source: marked.replace(/[«»]/g, ''), from, to: marked.indexOf('»') - 1 }
}

function extractFrom(source: string, from: number, to: number): string {
  const plan = planJavaMethodExtraction(createJavaTypeModel(source), from, to)
  if ('reason' in plan) return plan.reason
  let result = source
  for (const change of [...plan.changes].reverse()) result = result.slice(0, change.from) + change.insert + result.slice(change.to)
  expect(plan.nameRanges.map((range) => result.slice(range.from, range.to))).toEqual([plan.name, plan.name])
  return result
}

/** The members after the refactoring, or the reason it is refused. */
function extract(members: string): string {
  const { source, from, to } = inClass(members)
  const result = extractFrom(source, from, to)
  return result.startsWith(HEAD)
    ? result.slice(HEAD.length, -TAIL.length).split('\n').map((line) => line.replace(/^ {4}/, '')).join('\n') : result
}

type Case = [title: string, before: string, after: string]

const EXPRESSIONS: Case[] = [
  ['an expression, with the variables it reads', 'int f(int[] nums, int k) {\n    return «nums[nums.length - 1]»;\n}',
    'int f(int[] nums, int k) {\n    return extracted(nums);\n}\n\nprivate int extracted(int[] nums) {\n    return nums[nums.length - 1];\n}'],
  ['the name of the variable that it initializes', 'int f(int k) {\n    int sum = «k + 4»;\n    return sum;\n}',
    'int f(int k) {\n    int sum = getSum(k);\n    return sum;\n}\n\nprivate int getSum(int k) {\n    return k + 4;\n}'],
  ['the name of a boolean', 'boolean f(int k) {\n    boolean found = «k > 3»;\n    return found;\n}',
    'boolean f(int k) {\n    boolean found = isFound(k);\n    return found;\n}\n\nprivate boolean isFound(int k) {\n    return k > 3;\n}'],
  ['a name that is not taken', 'int getSum() { return 0; }\nvoid f(int k) {\n    int sum = «k + 4»;\n}',
    'int getSum() { return 0; }\nvoid f(int k) {\n    int sum = getSum2(k);\n}\n\nprivate int getSum2(int k) {\n    return k + 4;\n}'],
  ['a part of an operation as Java groups it', 'int f(int a, int b, int c) {\n    return a + «b % c»;\n}',
    'int f(int a, int b, int c) {\n    return a + extracted(b, c);\n}\n\nprivate int extracted(int b, int c) {\n    return b % c;\n}'],
  ['the condition of a statement with its parentheses', 'void f(int k) {\n    if «(k > 0 && k < 9)» {\n        use(k);\n    }\n}',
    'void f(int k) {\n    if (extracted(k)) {\n        use(k);\n    }\n}\n\nprivate boolean extracted(int k) {\n    return k > 0 && k < 9;\n}'],
  ['a value that can be null as an object', 'boolean f(Map<Integer, Integer> map, int k) {\n    return «map.get(k)» == null;\n}',
    'boolean f(Map<Integer, Integer> map, int k) {\n    return extracted(map, k) == null;\n}\n\nprivate Integer extracted(Map<Integer, Integer> map, int k) {\n    return map.get(k);\n}'],
  ['a constant that is narrowed', 'void f() {\n    byte b = «1 + 2»;\n}',
    'void f() {\n    byte b = getB();\n}\n\nprivate byte getB() {\n    return 1 + 2;\n}'],
  ['a constant that is added before the sum is narrowed', 'void f(byte b) {\n    b += «300»;\n}',
    'void f(byte b) {\n    b += extracted();\n}\n\nprivate int extracted() {\n    return 300;\n}'],
  ['the body of a lambda', 'void f(List<int[]> list) {\n    list.sort((a, b) -> «a[0] - b[0]»);\n}',
    'void f(List<int[]> list) {\n    list.sort((a, b) -> extracted(a, b));\n}\n\nprivate int extracted(int[] a, int[] b) {\n    return a[0] - b[0];\n}'],
  ['the body of a lambda without a value', 'void f(List<Integer> list) {\n    list.forEach(x -> «use(x + 1)»);\n}',
    'void f(List<Integer> list) {\n    list.forEach(x -> extracted(x));\n}\n\nprivate void extracted(Integer x) {\n    use(x + 1);\n}'],
  ['an expression over several lines', 'boolean f(int k) {\n    return «k > 0\n            && k < 9»;\n}',
    'boolean f(int k) {\n    return extracted(k);\n}\n\nprivate boolean extracted(int k) {\n    return k > 0\n            && k < 9;\n}'],
]

const STATEMENTS: Case[] = [
  ['statements without a result', 'int f(int[] nums) {\n    «int[] min = new int[nums.length];\n    for (int i = nums.length - 1; i >= 0; i--) {\n        min[i] = nums[i];\n    }»\n    return 0;\n}',
    'int f(int[] nums) {\n    extracted(nums);\n    return 0;\n}\n\nprivate void extracted(int[] nums) {\n    int[] min = new int[nums.length];\n    for (int i = nums.length - 1; i >= 0; i--) {\n        min[i] = nums[i];\n    }\n}'],
  ['a variable that is declared and used later', 'int f(int[] nums) {\n    «final int value = nums[0];\n    use(value);»\n    return value;\n}',
    'int f(int[] nums) {\n    final int value = getValue(nums);\n    return value;\n}\n\nprivate int getValue(int[] nums) {\n    final int value = nums[0];\n    use(value);\n    return value;\n}'],
  ['a last statement that only sets the result', 'int f(int k) {\n    «int a = helper(k);\n    int b = helper(a);\n    int best = Math.max(a, b);»\n    return best;\n}',
    'int f(int k) {\n    int best = getBest(k);\n    return best;\n}\n\nprivate int getBest(int k) {\n    int a = helper(k);\n    int b = helper(a);\n    return Math.max(a, b);\n}'],
  ['a variable that the code changes', 'int f(int[] nums) {\n    int i = 0, sum = 0;\n    «while (i < nums.length) {\n        sum += nums[i];\n        i++;\n    }»\n    return sum;\n}',
    'int f(int[] nums) {\n    int i = 0, sum = 0;\n    sum = getSum(nums, i, sum);\n    return sum;\n}\n\nprivate int getSum(int[] nums, int i, int sum) {\n    while (i < nums.length) {\n        sum += nums[i];\n        i++;\n    }\n    return sum;\n}'],
  ['a variable whose old value is not needed', 'int f(int k) {\n    int r = 5;\n    «r = k * 2;\n    r++;»\n    return r;\n}',
    'int f(int k) {\n    int r = 5;\n    r = getR(k);\n    return r;\n}\n\nprivate int getR(int k) {\n    int r = k * 2;\n    r++;\n    return r;\n}'],
  ['a variable that gets its first value in a branch', 'int f(boolean b) {\n    int r;\n    «if (b) r = 1;\n    else r = 2;»\n    return r;\n}',
    'int f(boolean b) {\n    int r;\n    r = getR(b);\n    return r;\n}\n\nprivate int getR(boolean b) {\n    int r;\n    if (b) r = 1;\n    else r = 2;\n    return r;\n}'],
  ['a variable that keeps its value on one way', 'int f(int k) {\n    int d = 0;\n    «if (k > 1 && (d = k) > 2) use(k);»\n    return d;\n}',
    'int f(int k) {\n    int d = 0;\n    d = getD(k, d);\n    return d;\n}\n\nprivate int getD(int k, int d) {\n    if (k > 1 && (d = k) > 2) use(k);\n    return d;\n}'],
  ['a variable that the next round of a loop reads', 'void f(int[] nums) {\n    int last = 0;\n    for (int n : nums) {\n        use(last);\n        «last = n;\n        use(n);»\n    }\n}',
    'void f(int[] nums) {\n    int last = 0;\n    for (int n : nums) {\n        use(last);\n        last = getLast(n);\n    }\n}\n\nprivate int getLast(int n) {\n    int last = n;\n    use(n);\n    return last;\n}'],
  ['a variable that later code sets again', 'void f(int k) {\n    «int x = k + 1;\n    use(x);»\n    x = 0;\n    use(x);\n}',
    'void f(int k) {\n    extracted(k);\n    int x;\n    x = 0;\n    use(x);\n}\n\nprivate void extracted(int k) {\n    int x = k + 1;\n    use(x);\n}'],
  ['the statements in a selected block', 'void f(int k) {\n    if (k == 1) «{\n        use(k);\n    }»\n}',
    'void f(int k) {\n    if (k == 1) {\n        extracted(k);\n    }\n}\n\nprivate void extracted(int k) {\n    use(k);\n}'],
  ['a body without braces', 'void f(int[] nums) {\n    for (int n : nums)\n        «use(n);»\n}',
    'void f(int[] nums) {\n    for (int n : nums)\n        extracted(n);\n}\n\nprivate void extracted(int n) {\n    use(n);\n}'],
  ['comments and blank lines', 'void f(int k) {\n    «// first\n    use(k);\n\n    use(2); // done»\n}',
    'void f(int k) {\n    extracted(k);\n}\n\nprivate void extracted(int k) {\n    // first\n    use(k);\n\n    use(2); // done\n}'],
  ['statements of a case', 'int f(int k) {\n    int r = 0;\n    switch (k) {\n        case 1:\n            «r = k * 2;\n            use(r);»\n            break;\n        default:\n    }\n    return r;\n}',
    'int f(int k) {\n    int r = 0;\n    switch (k) {\n        case 1:\n            r = getR(k);\n            break;\n        default:\n    }\n    return r;\n}\n\nprivate int getR(int k) {\n    int r = k * 2;\n    use(r);\n    return r;\n}'],
  ['parameters in the order of their declarations', 'int f(int a, int... rest) {\n    int c[] = {1};\n    «int r = c[0] * rest[0] + a;»\n    return r;\n}',
    'int f(int a, int... rest) {\n    int c[] = {1};\n    int r = getR(a, rest, c);\n    return r;\n}\n\nprivate int getR(int a, int[] rest, int[] c) {\n    return c[0] * rest[0] + a;\n}'],
]

const JUMPS: Case[] = [
  ['jumps that stay inside', 'int f(int[] nums) {\n    int r = 0;\n    «for (int n : nums) {\n        if (n == 1) continue;\n        if (n == 2) break;\n        r += n;\n    }»\n    return r;\n}',
    'int f(int[] nums) {\n    int r = 0;\n    r = getR(nums, r);\n    return r;\n}\n\nprivate int getR(int[] nums, int r) {\n    for (int n : nums) {\n        if (n == 1) continue;\n        if (n == 2) break;\n        r += n;\n    }\n    return r;\n}'],
  ['a loop with the label that its jumps name', 'void f(int[][] grid) {\n    outer:\n    «for (int[] row : grid) {\n        for (int n : row) {\n            if (n == 1) continue outer;\n        }\n        use(row);\n    }»\n}',
    'void f(int[][] grid) {\n    extracted(grid);\n}\n\nprivate void extracted(int[][] grid) {\n    outer:\n    for (int[] row : grid) {\n        for (int n : row) {\n            if (n == 1) continue outer;\n        }\n        use(row);\n    }\n}'],
  ['a return at the end', 'int f(int k) {\n    use(k);\n    «if (k == 1) return 2;\n    return k + 3;»\n}',
    'int f(int k) {\n    use(k);\n    return extracted(k);\n}\n\nprivate int extracted(int k) {\n    if (k == 1) return 2;\n    return k + 3;\n}'],
  ['a loop that only ends with a return', 'int f(int k) {\n    «while (true) {\n        if (k++ > 9) return k;\n    }»\n}',
    'int f(int k) {\n    return extracted(k);\n}\n\nprivate int extracted(int k) {\n    while (true) {\n        if (k++ > 9) return k;\n    }\n}'],
  ['a jump to where the code ends anyway', 'void f(int[] nums) {\n    for (int n : nums) {\n        «if (n == 1) continue;\n        use(n);»\n    }\n}',
    'void f(int[] nums) {\n    for (int n : nums) {\n        extracted(n);\n    }\n}\n\nprivate void extracted(int n) {\n    if (n == 1) return;\n    use(n);\n}'],
  ['a jump as the last statement', 'int f(int[] nums) {\n    int s = 0;\n    for (int n : nums) {\n        if (n > 1) {\n            «s += n;\n            continue;»\n        }\n        s--;\n    }\n    return s;\n}',
    'int f(int[] nums) {\n    int s = 0;\n    for (int n : nums) {\n        if (n > 1) {\n            s = getS(s, n);\n            continue;\n        }\n        s--;\n    }\n    return s;\n}\n\nprivate int getS(int s, int n) {\n    s += n;\n    return s;\n}'],
  ['a jump on one way', 'void f(int[][] grid) {\n    outer:\n    for (int[] row : grid) {\n        for (int n : row) {\n            «if (n == 1) continue outer;\n            use(n);»\n        }\n        use(row);\n    }\n}',
    'void f(int[][] grid) {\n    outer:\n    for (int[] row : grid) {\n        for (int n : row) {\n            if (extracted(n)) continue outer;\n        }\n        use(row);\n    }\n}\n\nprivate boolean extracted(int n) {\n    if (n == 1) return true;\n    use(n);\n    return false;\n}'],
  ['two jumps', 'void f(int[] nums) {\n    for (int n : nums) {\n        use(n);\n        «if (n == 1) {\n            break;\n        } else {\n            use(2);\n            continue;\n        }»\n    }\n}',
    'void f(int[] nums) {\n    for (int n : nums) {\n        use(n);\n        if (extracted(n)) break;\n    }\n}\n\nprivate boolean extracted(int n) {\n    if (n == 1) {\n        return true;\n    } else {\n        use(2);\n        return false;\n    }\n}'],
  ['a jump through a finally block', 'void f(int[] nums) {\n    for (int n : nums) {\n        «try {\n            if (n == 1) break;\n        } finally {\n            use(n);\n        }»\n        use(2);\n    }\n}',
    'void f(int[] nums) {\n    for (int n : nums) {\n        if (extracted(n)) break;\n        use(2);\n    }\n}\n\nprivate boolean extracted(int n) {\n    try {\n        if (n == 1) return true;\n    } finally {\n        use(n);\n    }\n    return false;\n}'],
  ['the same return value on one way', 'boolean f(int[] nums) {\n    «for (int n : nums) {\n        if (n == 1) return false;\n    }»\n    return true;\n}',
    'boolean f(int[] nums) {\n    if (extracted(nums)) return false;\n    return true;\n}\n\nprivate boolean extracted(int[] nums) {\n    for (int n : nums) {\n        if (n == 1) return true;\n    }\n    return false;\n}'],
  ['different return values on one way', 'long f(int[] nums) {\n    «for (int n : nums) {\n        if (n > 1) return n + 1;\n        if (n < 0) return 5L;\n    }»\n    return -1;\n}',
    'long f(int[] nums) {\n    Long result = extracted(nums);\n    if (result != null) return result;\n    return -1;\n}\n\nprivate Long extracted(int[] nums) {\n    for (int n : nums) {\n        if (n > 1) return (long) (n + 1);\n        if (n < 0) return 5L;\n    }\n    return null;\n}'],
  ['a return value that is compared with null before', 'int f(Map<Integer, Integer> map, Integer[] memo, int k) {\n    «if (k > 0 && memo[k] != null) return memo[k];\n    Integer known = map.get(k);\n    if (known != null) {\n        // known\n        return known;\n    }\n    if (k == 1) return memo[k] = 1;»\n    return -1;\n}',
    'int f(Map<Integer, Integer> map, Integer[] memo, int k) {\n    Integer result = extracted(map, memo, k);\n    if (result != null) return result;\n    return -1;\n}\n\nprivate Integer extracted(Map<Integer, Integer> map, Integer[] memo, int k) {\n    if (k > 0 && memo[k] != null) return memo[k];\n    Integer known = map.get(k);\n    if (known != null) {\n        // known\n        return known;\n    }\n    if (k == 1) return memo[k] = 1;\n    return null;\n}'],
  ['library values that cannot be null', 'String f(StringBuilder sb, int k) {\n    «if (k == 1) return sb.toString();\n    if (k == 2) return String.valueOf(k);»\n    return "";\n}',
    'String f(StringBuilder sb, int k) {\n    String result = extracted(sb, k);\n    if (result != null) return result;\n    return "";\n}\n\nprivate String extracted(StringBuilder sb, int k) {\n    if (k == 1) return sb.toString();\n    if (k == 2) return String.valueOf(k);\n    return null;\n}'],
  ['a return value that Java unboxes', 'int f(Integer[] memo, int k) {\n    «use(k);\n    if (k > 0) return memo[k];»\n    return -1;\n}',
    'int f(Integer[] memo, int k) {\n    Integer result = extracted(memo, k);\n    if (result != null) return result;\n    return -1;\n}\n\nprivate Integer extracted(Integer[] memo, int k) {\n    use(k);\n    if (k > 0) return (int) memo[k];\n    return null;\n}'],
  ['a new list as the return value', 'List<Integer> f(List<Integer> list, int k) {\n    «use(k);\n    if (k == 1) return List.of(k);»\n    return list;\n}',
    'List<Integer> f(List<Integer> list, int k) {\n    List<Integer> result = extracted(k);\n    if (result != null) return result;\n    return list;\n}\n\nprivate List<Integer> extracted(int k) {\n    use(k);\n    if (k == 1) return List.of(k);\n    return null;\n}'],
  ['a call of two statements in a body without braces', 'int f(int[] nums, int k) {\n    if (k > 1)\n        «for (int n : nums) if (n > k) return n;»\n    return -1;\n}',
    'int f(int[] nums, int k) {\n    if (k > 1) {\n        Integer result = extracted(nums, k);\n        if (result != null) return result;\n    }\n    return -1;\n}\n\nprivate Integer extracted(int[] nums, int k) {\n    for (int n : nums) if (n > k) return n;\n    return null;\n}'],
  ['code that only throws', 'void f(int k) {\n    if (k > 1) {\n        «throw new IllegalStateException("k " + k);»\n    }\n    use(k);\n}',
    'void f(int k) {\n    if (k > 1) {\n        extracted(k);\n    }\n    use(k);\n}\n\nprivate void extracted(int k) {\n    throw new IllegalStateException("k " + k);\n}'],
]

const PLACES: Case[] = [
  ['between two methods', 'int f(int k) {\n    return «k + 1»;\n} // f\nint g() { return 2; }',
    'int f(int k) {\n    return extracted(k);\n} // f\n\nprivate int extracted(int k) {\n    return k + 1;\n}\n\nint g() { return 2; }'],
  ['before the closing brace, without another blank line', 'int f(int k) {\n    return «k + 1»;\n}\n',
    'int f(int k) {\n    return extracted(k);\n}\n\nprivate int extracted(int k) {\n    return k + 1;\n}'],
  ['in the class around a field', 'static final Map<String, Integer> MAX_SIZES = «new HashMap<>()»;\nint q = 3;',
    'static final Map<String, Integer> MAX_SIZES = getMaxSizes();\n\nprivate static HashMap<String, Integer> getMaxSizes() {\n    return new HashMap<>();\n}\n\nint q = 3;'],
  ['in an anonymous class', 'void f(int k) {\n    Runnable r = new Runnable() {\n        public void run() {\n            int z = k;\n            «use(k + z);»\n        }\n    };\n    r.run();\n}',
    'void f(int k) {\n    Runnable r = new Runnable() {\n        public void run() {\n            int z = k;\n            extracted(z);\n        }\n\n        private void extracted(int z) {\n            use(k + z);\n        }\n    };\n    r.run();\n}'],
  ['in an interface', 'interface I {\n    int size();\n    default int twice(int k) {\n        return «size() * k»;\n    }\n}',
    'interface I {\n    int size();\n    default int twice(int k) {\n        return extracted(k);\n    }\n\n    private int extracted(int k) {\n        return size() * k;\n    }\n}'],
  ['of a static method', 'static int f(int k) {\n    return «k + 1»;\n}',
    'static int f(int k) {\n    return extracted(k);\n}\n\nprivate static int extracted(int k) {\n    return k + 1;\n}'],
  ['of the arguments of another constructor', 'S(int a, int b) { total = a + b; }\nS(int a) {\n    this(«a * 2», 3);\n}',
    'S(int a, int b) { total = a + b; }\nS(int a) {\n    this(extracted(a), 3);\n}\n\nprivate static int extracted(int a) {\n    return a * 2;\n}'],
  ['of a generic method', '<K, V extends Comparable<V>> V f(Map<K, V> map, V least) {\n    «V v = least;\n    for (V other : map.values()) if (other.compareTo(v) > 0) v = other;»\n    return v;\n}',
    '<K, V extends Comparable<V>> V f(Map<K, V> map, V least) {\n    V v = getV(map, least);\n    return v;\n}\n\nprivate <K, V extends Comparable<V>> V getV(Map<K, V> map, V least) {\n    V v = least;\n    for (V other : map.values()) if (other.compareTo(v) > 0) v = other;\n    return v;\n}'],
  ['with the exceptions that library code may throw', 'String f(BufferedReader reader) throws IOException {\n    «String line = reader.readLine();\n    use(line);»\n    return line;\n}',
    'String f(BufferedReader reader) throws IOException {\n    String line = getLine(reader);\n    return line;\n}\n\nprivate String getLine(BufferedReader reader) throws IOException {\n    String line = reader.readLine();\n    use(line);\n    return line;\n}'],
  ['without exceptions that the code cannot throw', 'int f(List<Integer> list) throws IOException {\n    return «Math.max(list.size(), helper(2))»;\n}',
    'int f(List<Integer> list) throws IOException {\n    return extracted(list);\n}\n\nprivate int extracted(List<Integer> list) {\n    return Math.max(list.size(), helper(2));\n}'],
  ['with an exception that the code around catches', 'void f() {\n    try {\n        «Thread.sleep(1);»\n    } catch (InterruptedException e) {\n        use(e);\n    }\n}',
    'void f() {\n    try {\n        extracted();\n    } catch (InterruptedException e) {\n        use(e);\n    }\n}\n\nprivate void extracted() throws InterruptedException {\n    Thread.sleep(1);\n}'],
]

describe('Extract Method', () => {
  it.each(EXPRESSIONS)('extracts %s', (_title, before, after) => expect(extract(before)).toBe(after))
  it.each(STATEMENTS)('extracts %s', (_title, before, after) => expect(extract(before)).toBe(after))
  it.each(JUMPS)('extracts %s', (_title, before, after) => expect(extract(before)).toBe(after))
  it.each(PLACES)('puts the method %s', (_title, before, after) => expect(extract(before)).toBe(after))

  it('gives code that compiles', (context) => {
    const directory = mkdtempSync(join(tmpdir(), 'leetcoder-java-refactor-'))
    try {
      const files = [...EXPRESSIONS, ...STATEMENTS, ...JUMPS, ...PLACES].map(([, , after], index) => {
        const folder = join(directory, `p${index}`)
        mkdirSync(folder)
        writeFileSync(join(folder, 'S.java'), `package p${index};\n${inClass(after).source}`)
        return join(folder, 'S.java')
      })
      execFileSync('javac', ['-d', directory, ...files], { stdio: 'pipe' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') context.skip()
      throw error
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)

  it('gives a class on one line lines of its own', () => {
    const source = 'class S { int f(int k) { return k + 1; } }'
    const from = source.indexOf('k + 1')
    expect(extractFrom(source, from, from + 5)).toBe(
      'class S { int f(int k) { return extracted(k); }\n\n    private int extracted(int k) {\n        return k + 1;\n    }\n}',
    )
  })

  it('indents with tabs in a file that does', () => {
    const source = 'class S {\n\tint f(int k) {\n\t\tint d = k * 2;\n\t\treturn d;\n\t}\n}\n'
    const from = source.indexOf('k * 2')
    expect(extractFrom(source, from, from + 5)).toBe(
      'class S {\n\tint f(int k) {\n\t\tint d = getD(k);\n\t\treturn d;\n\t}\n\n\tprivate int getD(int k) {\n\t\treturn k * 2;\n\t}\n}\n',
    )
  })

  it.each([
    ['a part of a statement', 'void f(int k) {\n    use«(k);\n    use(2);»\n}', 'Select an expression or complete statements to extract a method.'],
    ['a case label among the statements', 'void f(int k) {\n    switch (k) {\n        case 1:\n            «use(1);\n        case 2:\n            use(2);»\n    }\n}',
      'Select an expression or complete statements to extract a method.'],
    ['nothing but a jump', 'void f(int[] nums) {\n    for (int n : nums) {\n        use(n);\n        «break;»\n    }\n}',
      'Select an expression or complete statements to extract a method.'],
    ['a constructor call', 'S(int a) {\n    «super();\n    use(a);»\n}', 'Select an expression or complete statements to extract a method.'],
    ['operands that Java does not group', 'int f(int a, int b, int c) {\n    return a - «b + c»;\n}', 'Java does not evaluate the selected operands on their own.'],
    ['two results', 'int f(int k) {\n    «int x = k + 1;\n    int y = k + 2;»\n    return x + y;\n}',
      "The code sets 'x' and 'y' for later code, and a method can return only one value."],
    ['an expression that changes a variable', 'int f(int[] nums, int i) {\n    int n = «nums[i++]»;\n    return n + i;\n}',
      "The expression also sets 'i' for later code, and a method can return only one value."],
    ['a result next to a jump', 'int f(int[] nums) {\n    int s = 0;\n    for (int n : nums) {\n        «if (n == 1) break;\n        s += n;»\n    }\n    return s;\n}',
      "The code sets 's' for later code and can also leave with 'break', and a method can return only one value."],
    ['three ways out', 'void f(int[] nums) {\n    for (int n : nums) {\n        «if (n == 1) continue;\n        if (n == 2) break;\n        use(n);»\n        use(2);\n    }\n}',
      "The code can leave in too many ways for one method: 'continue', 'break'."],
    ['a returned value that can be null', 'Node f(Node n) {\n    «while (n != null) {\n        if (n.val == 1) return n.next;\n        n = n.next;\n    }»\n    return new Node();\n}',
      "'n.next' can be null, so the result cannot tell whether the code returned a value."],
    ['a returned value that may have changed since it was compared with null', 'Integer f(Integer[] memo, int k) {\n    «if (memo[k] != null) {\n        memo[k] = null;\n        return memo[k];\n    }»\n    return 1;\n}',
      "'memo[k]' can be null, so the result cannot tell whether the code returned a value."],
    ['a value that a catch block reads', 'int f(int k) {\n    int x = 0;\n    try {\n        «x = helper(k);\n        use(x);»\n    } catch (RuntimeException e) {\n        return x;\n    }\n    return 1;\n}',
      "The value of 'x' is still used when the code throws an exception."],
    ['a throw at the end of a method with a result', 'int f(int k) {\n    «use(k);\n    throw new IllegalStateException();»\n}',
      'Java would not see that the method returns no value here.'],
    ['a throw instead of a first value', 'int f(int k) {\n    int d;\n    if (k > 1) d = 1;\n    else {\n        «throw new IllegalStateException();»\n    }\n    return d;\n}',
      "Java would not see that 'd' always has a value after the call."],
    ['a write to a final field', 'static class F {\n    final int v;\n    F(int a) {\n        «v = a;\n        use(a);»\n    }\n}',
      "'v' is final, so only a constructor or an initializer can set it."],
    ['a value of a local class', 'void f() {\n    class L { int v; }\n    L l = new L();\n    «use(l.v);»\n}', "The class 'L' exists only in this method."],
    ['a constant for a case', 'void f(int k) {\n    final int one = 1;\n    «switch (k) {\n        case one:\n            use(k);\n    }»\n}',
      "A 'case' needs the constant 'one' in the same method."],
    ['a case label', 'void f(int k) {\n    switch (k) {\n        case «1 + 2»:\n            use(k);\n    }\n}', 'Java needs a constant here, not a call.'],
    ['an argument of an enum constant', 'enum E {\n    A(«1 + 2»);\n    E(int v) { }\n}', 'A method can take code only from a method, an initializer, or a field.'],
    ['a type that is not known', 'void f() {\n    var m = missing();\n    «use(m);»\n}', "The type of 'm' is not known."],
    ['broken code', 'void f(int k) {\n    «use(k);»\n    int = 3;\n}', 'The code on line 13 could not be read.'],
  ])('refuses %s', (_title, before, reason) => expect(extract(before)).toBe(reason))
})

describe('Extract Method beside a statement that is still being written', () => {
  it.each([
    'int x =', 'k +=', 'int x = k +', 'String t = "ab', 'if (k > ', 'helper(1, ', 'use(', 'int[] a = {1, ', 'int x = k > 1 ? ', 'for (int j = 0; ', 'helper(1)',
  ])('takes the parameters and the place from the method around it below %s', (line) => {
    const rest = 'for (int n : nums) {\n        k += n;\n    }\n'
    expect(extract(`static int[] f(int[] nums, int k) {\n    ${line}\n    ${rest}    return «nums»;\n}\n\nvoid g() { }`)).toBe(
      `static int[] f(int[] nums, int k) {\n    ${line}\n    ${rest}    return extracted(nums);\n}\n\nprivate static int[] extracted(int[] nums) {\n    return nums;\n}\n\nvoid g() { }`,
    )
  })

  it('works in the method below it', () => {
    expect(extract('void f(int k) {\n    int x =\n}\n\nvoid g(int k) {\n    «use(k);»\n    use(2);\n}')).toBe(
      'void f(int k) {\n    int x =\n}\n\nvoid g(int k) {\n    extracted(k);\n    use(2);\n}\n\nprivate void extracted(int k) {\n    use(k);\n}',
    )
  })

  it('returns a variable that only the unfinished statement uses', () => {
    expect(extract('void f(int k) {\n    «int d = k * 2;»\n    int x = d +\n    use(k);\n}')).toBe(
      'void f(int k) {\n    int d = getD(k);\n    int x = d +\n    use(k);\n}\n\nprivate int getD(int k) {\n    return k * 2;\n}',
    )
  })

  it('adds the semicolon that the last statement lacks', () => {
    expect(extract('void f(int k) {\n    «use(k)»\n    use(2);\n}')).toMatch(/private void extracted\(int k\) \{\n    use\(k\);\n\}$/)
  })

  it('refuses to take it', () => {
    expect(extract('void f(int k) {\n    use(2);\n    «use(k);\n    int x =»\n}')).toBe('Fix the syntax error on line 14 first.')
  })
})

describe('Extract Method at a cursor', () => {
  function offered(members: string): string[] | string {
    const { source, from } = inClass(members)
    const found = findJavaExtractionsAt(createJavaTypeModel(source), from)
    return 'reason' in found ? found.reason : found.map((range) => source.slice(range.from, range.to).replace(/\s+/g, ' '))
  }

  it.each([
    ['the expressions around it, smallest first', 'void f(int a) {\n    use(helper(a + 1|) * 2);\n}', ['1', 'a + 1', 'helper(a + 1)', 'helper(a + 1) * 2', 'use(helper(a + 1) * 2)']],
    ['a call behind it', 'void f() {\n    use(Math.max(0, 1))|;\n}', ['use(Math.max(0, 1))']],
    ['the statement that ends before it', 'void f(int a) {\n    use(a);  |\n}', ['use(a)']],
    ['the value of a return', 'int f(int a) {\n    return helper(a);|\n}', ['helper(a)']],
    ['the statement of a keyword', 'void f(int a) {\n    whi|le (a > 0) a--;\n}', ['while (a > 0) a--;']],
    ['the statement behind the blanks', 'void f(int a) {\n  |  while (a > 0) a--;\n}', ['while (a > 0) a--;']],
    ['a loop that ends before it', 'void f(int a) {\n    while (a > 0) {\n        a--;\n    }|\n}', ['while (a > 0) { a--; }']],
    ['nothing on a blank line', 'void f(int a) {\n    use(a);\n|\n    use(a);\n}', 'Select an expression or complete statements to extract a method.'],
    ['nothing in a comment', 'void f(int a) {\n    // use(|a)\n    use(a);\n}', 'Select an expression or complete statements to extract a method.'],
    ['nothing between two members', 'void f() { } |\nvoid g() { }', 'Select an expression or complete statements to extract a method.'],
  ])('offers %s', (_title, members, expected) => expect(offered(members)).toEqual(expected))
})
