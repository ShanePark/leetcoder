import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planJavaFieldInlining } from '../../src/java-refactor/inline-field'

const MEMBERS = `static class Point implements Comparable<Point> {
    static int asked; int x; Point next;
    Point(int x) { this.x = x; }
    public boolean equals(Object other) { asked++; return true; }
    public int hashCode() { return 1; }
    public int compareTo(Point other) { return x - other.x; }
  }
  int count; int[] memo = new int[9];
  int pure(int k) { return k * 2; }
  int sum(int[] values) { int t = 0; for (int x : values) t += x; return t; }
  int spread(int k) { int[] own = new int[2]; own[0] = k; return sum(own); }
  int next() { return count++; }
  int remembered(int k) { return memo[k]; }
  int even(int k) { return k == 0 ? 1 : odd(k - 1); }
  int odd(int k) { return k == 0 ? 0 : even(k - 1); }
  void log(int k) { System.out.print(k); }`

const IMPORTS = 'import java.util.*; import java.util.function.*; import java.util.stream.*;'
const PARAMETERS = 'int k, int[] a, int[] b, char[] cs, String s, boolean flag, List<Integer> list, Map<Integer, Integer> map, Map<Integer, List<Integer>> lists, Queue<Integer> q, StringBuilder sb'

const method = (name: string, statements: string[]): string => `Object ${name}(${PARAMETERS}) throws Exception {\n${statements.join('\n')}\n}`

/** The statements start on line 3 of the file, one on each line. */
const wrap = (statements: string[]): string => `${IMPORTS}\nclass Solution { ${method('run', statements)} ${MEMBERS} }`

/** Inline the variable `v`. */
function inlineLines(statements: string[]): string[] {
  const source = wrap(statements)
  const result = planJavaFieldInlining(source, source.search(/\bv\s*=/))
  if ('reason' in result) return [`refused: ${result.reason}`]
  const output = [...result.changes].reverse().reduce((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)
  return output.split('\n').slice(2, output.split('\n').findIndex((line) => line.startsWith('}')))
}

const inline = inlineLines

describe('Inline names what changes between the declaration and the use', () => {
  it.each<[string, string[], string]>([
    ['an element that is written', ['int v = a[k];', 'a[k] = b[0];', 'return v;'], 'The contents of a change on line 4, before v is used on line 5.'],
    ['an element of an array that may be the same', ['int v = a[k];', 'b[0] = 1;', 'return v;'], 'The contents of a may change on line 4, before v is used on line 5.'],
    ['a local variable', ['int v = k + 1;', 'k++;', 'return v;'], 'k changes on line 4, before v is used on line 5.'],
    ['a field written by a call', ['int v = count;', 'next();', 'return v;'], 'count changes on line 4, before v is used on line 5.'],
    ['a field read by a call', ['int v = remembered(k);', 'memo[k] = 1;', 'return v;'], 'The contents of memo change on line 4, before v is used on line 5.'],
    ['an array read by a call', ['int v = sum(a);', 'b[0] = 1;', 'return v;'], 'What sum(a) reads may change on line 4, before v is used on line 5.'],
    ['the size of a queue in a loop header', ['int v = q.size();', 'for (int i = 0; i < v; i++) q.poll();', 'return 0;'], 'The contents of q change on line 4, before v is used on line 4.'],
    ['a later part of the same declaration', ['int v = q.peek(), w = q.poll();', 'return v;'], 'The contents of q change on line 3, before v is used on line 4.'],
    ['a map behind its key set', ['Set<Integer> keys = map.keySet();', 'int v = keys.size();', 'map.put(1, 2);', 'return v;'], 'The contents of keys may change on line 5, before v is used on line 6.'],
    ['a map behind an entry', ['for (Map.Entry<Integer, Integer> e : map.entrySet()) {', 'int v = e.getValue();', 'map.put(1, 2);', 'log(v); }', 'return 0;'], 'The contents of e may change on line 5, before v is used on line 6.'],
    ['a list joined to text', ['String v = "" + list;', 'list.add(1);', 'return v;'], 'The contents of list change on line 4, before v is used on line 5.'],
    ['a list behind a stream', ['Stream<Integer> st = list.stream();', 'long v = st.count();', 'list.add(1);', 'return v;'], 'What st.count() reads may change on line 5, before v is used on line 6.'],
    ['an array copied by a constructor', ['String v = new String(cs);', "cs[0] = 'x';", 'return v;'], 'The contents of cs change on line 4, before v is used on line 5.'],
    ['an array read inside a parsed text', ['long v = Long.parseLong(new String(cs));', "cs[0] = '1';", 'return v;'], 'The contents of cs change on line 4, before v is used on line 5.'],
    ['an element captured by a lambda that is returned', ['int v = a[0];', 'return (IntSupplier) () -> v;'], 'The code on line 4 may run later, when what v was made from has changed.'],
    ['a variable that a lambda must not use', ['k++;', 'int v = k;', 'list.removeIf(x -> x > v);', 'return 0;'], 'k changes, so the code on line 5 cannot use it.'],
  ])('refuses %s', (_label, statements, reason) => {
    expect(inline(statements)).toEqual([`refused: ${reason}`])
  })
})

describe('Inline keeps when and how often an action runs', () => {
  it.each<[string, string[], string]>([
    ['two uses', ['int v = q.poll();', 'return v + v;'], 'Inlining would run q.poll() 2 times.'],
    ['a loop', ['int v = q.poll();', 'while (k-- > 0) log(v);', 'return 0;'], 'Inlining would run q.poll() on every pass of the loop on line 4.'],
    ['a loop condition', ['int v = q.poll();', 'for (int i = 0; i < v; i++) log(i);', 'return 0;'], 'Inlining would run q.poll() on every pass of the loop on line 4.'],
    ['a lambda', ['int v = q.poll();', 'list.removeIf(x -> x > v);', 'return 0;'], 'Inlining would run q.poll() only when the code on line 4 runs.'],
    ['a branch', ['int v = q.poll();', 'if (flag) log(v);', 'return 0;'], 'Inlining would no longer always run q.poll(); line 4 can skip it.'],
    ['a short-circuit operand', ['int v = q.poll();', 'return flag && v > 1;'], 'Inlining would no longer always run q.poll(); line 4 can skip it.'],
    ['an assertion', ['int v = q.poll();', 'assert v > 1;', 'return 0;'], 'Inlining would no longer always run q.poll(); line 4 can skip it.'],
    ['an early return', ['int v = q.poll();', 'if (flag) return 0;', 'return v;'], 'Inlining would no longer always run q.poll(); line 4 can skip it.'],
    ['a try block', ['int v = q.remove();', 'try { log(v); } catch (RuntimeException e) { }', 'return 0;'], 'Inlining would move q.remove() into the try block on line 4.'],
    ['parsing in a try block', ['int v = Integer.parseInt(s);', 'try { log(v); } catch (RuntimeException e) { }', 'return 0;'], 'Inlining would move Integer.parseInt(s) into the try block on line 4.'],
    ['parsing in a branch', ['int v = Integer.parseInt(s);', 'if (flag) log(v);', 'return 0;'], 'Inlining would no longer always run Integer.parseInt(s); line 4 can skip it.'],
    ['another call of the same object', ['int v = q.poll();', 'int w = q.poll();', 'return v - w;'], 'The contents of q change on line 4, before v is used on line 5.'],
    ['a queue ordered by an array that is written', ['PriorityQueue<Integer> pq = new PriorityQueue<>((x, y) -> a[x] - a[y]);', 'int v = pq.poll();', 'a[0] = 5;', 'return v;'], 'The contents of a change on line 5, before v is used on line 6.'],
    ['objects of this file that count comparisons', ['Set<Point> points = new HashSet<>();', 'boolean v = points.contains(null);', 'Point.asked = 0;', 'return v;'], 'asked may change on line 5, before v is used on line 6.'],
    ['a map that orders entries by access', ['Map<Integer, Integer> lru = new LinkedHashMap<>(16, 0.75f, true);', 'Integer v = lru.get(1);', 'lru.get(2);', 'return v;'], 'The contents of lru change on line 5, before v is used on line 6.'],
    ['the clock', ['long v = System.nanoTime();', 'log(k);', 'return System.nanoTime() - v;'], 'What System.nanoTime() reads may change on line 5, before v is used on line 5.'],
    ['a recursive call', ['int v = even(k);', 'return v * v;'], 'Inlining would repeat the recursive call even(k).'],
    ['a recursive call in a loop', ['int v = even(k);', 'for (int x : a) log(v);', 'return 0;'], 'Inlining would repeat the recursive call even(k).'],
  ])('refuses %s', (_label, statements, reason) => {
    expect(inline(statements)).toEqual([`refused: ${reason}`])
  })

  it('takes no comparison that a library call may run for a recursive call', () => {
    const source = `${IMPORTS}
class S {
  static class Food implements Comparable<Food> {
    String name; Food next;
    public int compareTo(Food other) { return next == null ? name.compareTo(other.name) : next.compareTo(other.next); }
  }
  boolean f(Map<String, PriorityQueue<Food>> map, String name) {
    PriorityQueue<Food> v = map.get(name);
    return v != null && v.isEmpty();
  }
  int g(Food food, Food other) { int w = food.compareTo(other); return w * w; }
}`
    const plan = (name: string) => planJavaFieldInlining(source, source.indexOf(`${name} =`))
    expect(plan('v')).toMatchObject({ usageCount: 2 })
    expect(plan('w')).toEqual({ reason: 'Inlining would repeat the recursive call food.compareTo(other).' })
  })

  it.each<[string, string, string]>([
    ['the current thread', 'Thread.currentThread()', 'log(k);'],
    ['the number of a thread', 'Thread.currentThread().getId()', 'log(k);'],
    ['the number of a thread in newer Java', 'Thread.currentThread().threadId()', 'log(k);'],
    ['the runtime', 'Runtime.getRuntime()', 'log(k);'],
    ['the number of processors', 'Runtime.getRuntime().availableProcessors()', 'log(k);'],
  ])('moves %s past another call', (_name, value, between) => {
    expect(inline([`var v = ${value};`, between, 'return v;'])).toEqual([between, `return ${value};`])
  })

  it.each<[string, string]>([
    ['the name of a thread', 'Thread.currentThread().getName()'],
    ['the free memory', 'Runtime.getRuntime().freeMemory()'],
    ['the total memory', 'Runtime.getRuntime().totalMemory()'],
    ['the largest memory', 'Runtime.getRuntime().maxMemory()'],
  ])('keeps %s where it is read, like the time', (_name, value) => {
    expect(inline([`var v = ${value};`, 'log(k);', 'return v;']))
      .toEqual([`refused: What ${value} reads may change on line 4, before v is used on line 5.`])
  })

  it('refuses code it cannot read between the declaration and the use', () => {
    expect(inline(['int v = a[0];', 'switch (k) { case 1 -> a[0] = 2; default -> { } }', 'return v;']))
      .toEqual(['refused: Fix the syntax error on line 4 first; it hides what runs before v is used.'])
  })
})

describe('Inline beside a statement that is still being written', () => {
  const next = 'for (int i = 0; i < k; i++) log(i);'
  const inline = (statements: string[]): string[] => inlineLines(statements.map((line) => `    ${line}`)).map((line) => line.replace(/^ {4}/, ''))

  it.each([
    'int x =', 'k +=', 'int x = k +', 'String t = "ab', 'if (flag && ', 'pure(', 'int[] c = {1, ', 'int x = k > 1 ? ', 'for (int j = 0; ', 'pure(1)',
  ])('inlines above, below and across %s', (line) => {
    expect(inline(['int v = b.length;', 'log(v);', line, next, 'return 0;'])).toEqual(['log(b.length);', line, next, 'return 0;'])
    expect(inline([line, next, 'int v = b.length;', 'return v;'])).toEqual([line, next, 'return b.length;'])
    expect(inline(['int v = b.length;', line, next, 'return v;'])).toEqual([line, next, 'return b.length;'])
  })

  it('counts what it writes and what it may write', () => {
    expect(inline(['int v = k * 2;', 'k +=', next, 'return v;'])).toEqual(['refused: k changes on line 4, before v is used on line 6.'])
    expect(inline(['int v = a[k];', 'unknown(', next, 'return v;'])).toEqual(['refused: The contents of a may change on line 4, before v is used on line 6.'])
  })

  it('writes a value into it that means the same whatever follows', () => {
    expect(inline(['int v = b.length;', 'int x = v +', next, 'return v;'])).toEqual(['int x = b.length +', next, 'return b.length;'])
    expect(inline(['int v = k + 1;', 'int x = v +', next, 'return v;'])).toEqual(['refused: Fix the syntax error on line 4 first.'])
  })
})

describe('Inline keeps the identity and meaning of a value', () => {
  it.each<[string, string[], string]>([
    ['a new list with two uses', ['List<Integer> v = new ArrayList<>();', 'v.add(1);', 'return v;'], 'v is used 2 times, and each use could be a different object.'],
    ['a list that may be new', ['List<Integer> v = lists.getOrDefault(k, new ArrayList<>());', 'v.add(1);', 'return v;'], 'v is used 2 times, and each use could be a different object.'],
    ['a new list in a loop', ['List<Integer> v = new ArrayList<>();', 'for (int x : a) v.add(x);', 'return 0;'], 'Inlining would create a new object each time the code on line 4 repeats.'],
    ['rows written by the loop over them', ['int[][] v = {{1}, {2}};', 'while (k-- > 0) for (int[] row : v) row[0]++;', 'return 0;'], 'Inlining would create a new object each time the code on line 4 repeats.'],
    ['equal texts compared by identity', ['String v = s + k;', 'return v == s;'], 'Line 4 compares v by identity, which inlining can change.'],
    ['a literal that changes the type of a conditional', ['int v = 98;', "char c = 'a';", 'return flag ? c : v;'], 'The literal would change the type of the expression on line 5.'],
    ['a loop condition that becomes constant', ['boolean v = true;', 'while (v) { if (k-- < 0) break; }', 'return 0;'], 'The condition of the loop on line 4 would always be the same, which Java can reject.'],
    ['a lambda parameter with the name of a local', ['IntUnaryOperator v = x -> x + 1;', 'int x = 5;', 'return v.applyAsInt(x);'], 'x is already declared where v is used on line 5.'],
  ])('refuses %s', (_label, statements, reason) => {
    expect(inline(statements)).toEqual([`refused: ${reason}`])
  })

  it.each<[string, string[], string]>([
    ['the index of remove', ['int v = list.get(0);', 'list.remove(v);', 'return 0;'], 'list.remove((int) list.get(0));'],
    ['the element of remove', ['Integer v = 1;', 'list.remove(v);', 'return 0;'], 'list.remove((Integer) 1);'],
    ['the failure for a missing number', ['int v = map.get(k);', 'Object o = v;', 'return o;'], 'Object o = (int) map.get(k);'],
    ['the receiver of a method reference', ['String v = s + 1;', 'IntSupplier length = v::length;', 'return length.getAsInt();'], 'IntSupplier length = (s + 1)::length;'],
  ])('keeps %s', (_label, statements, expected) => {
    expect(inline(statements)[0]).toBe(expected)
  })
})

describe('Inline across statements that do not touch the value', () => {
  const cases: [string, string[], string[]][] = [
    ['an own list', ['List<Integer> out = new ArrayList<>();', 'int v = list.get(0);', 'out.add(9);', 'out.add(v);', 'return out;'],
      ['List<Integer> out = new ArrayList<>();', 'out.add(9);', 'out.add(list.get(0));', 'return out;']],
    ['another kind of collection', ['int v = list.size();', 'map.put(1, v);', 'return map.toString() + v;'],
      ['map.put(1, list.size());', 'return map.toString() + list.size();']],
    ['an array made after the parameters', ['int[] own = new int[2];', 'int v = a[0];', 'own[0] = 5;', 'sb.append(sum(own));', 'return sb.toString() + v;'],
      ['int[] own = new int[2];', 'own[0] = 5;', 'sb.append(sum(own));', 'return sb.toString() + a[0];']],
    ['a call that fills an array of its own', ['int v = a[0];', 'sb.append(spread(4));', 'return sb.toString() + v;'],
      ['sb.append(spread(4));', 'return sb.toString() + a[0];']],
    ['a call that only writes another field', ['int v = memo[1];', 'next();', 'return v;'], ['next();', 'return memo[1];']],
    ['an action that still runs once', ['int v = q.poll();', 'a[0] = v;', 'return a[0];'], ['a[0] = q.poll();', 'return a[0];']],
    ['an action in the start of a loop', ['int v = q.poll();', 'for (int i = v; i < 9; i++) sb.append(i);', 'return sb.toString();'],
      ['for (int i = q.poll(); i < 9; i++) sb.append(i);', 'return sb.toString();']],
    ['a loop over new values', ['int[] v = {3, 4};', 'for (int i = 0; i < 2; i++) for (int x : v) sb.append(x);', 'return sb.toString();'],
      ['for (int i = 0; i < 2; i++) for (int x : new int[] {3, 4}) sb.append(x);', 'return sb.toString();']],
    ['a value read by a library call with a lambda', ['int v = a[0];', 'list.removeIf(x -> x > v);', 'return list.toString();'],
      ['list.removeIf(x -> x > a[0]);', 'return list.toString();']],
    ['a loop header of its own', ['int t = 0;', 'for (int i = 0, v = a.length; i < v; i++) t += a[i];', 'return t;'],
      ['int t = 0;', 'for (int i = 0; i < a.length; i++) t += a[i];', 'return t;']],
    ['the other branch', ['int v = a[0];', 'if (flag) a[0] = 7; else sb.append(v);', 'return a[0] + sb.toString();'],
      ['if (flag) a[0] = 7; else sb.append(a[0]);', 'return a[0] + sb.toString();']],
    ['a call that computes only', ['int v = pure(k);', 'next();', 'return v + v;'], ['next();', 'return pure(k) + pure(k);']],
  ]

  it.each(cases)('inlines past %s', (_label, statements, expected) => {
    expect(inline(statements)).toEqual(expected)
  })

  it('computes the same in compiled Java', (context) => {
    const values = '2, new int[]{3, 1, 2}, new int[]{8}, "12".toCharArray(), "12", flag, new ArrayList<>(List.of(5, 2)), new HashMap<>(), new HashMap<>(), new ArrayDeque<>(List.of(6, 7)), new StringBuilder()'
    const program = (bodies: string[][]): string => `${IMPORTS} class Solution { ${MEMBERS}
      ${bodies.map((body, index) => method(`run${index}`, body)).join('\n')}
      public static void main(String[] args) throws Exception {
        for (boolean flag : new boolean[]{true, false}) { ${bodies.map((_body, index) => `System.out.println(new Solution().run${index}(${values}));`).join('\n')} }
      }
    }`
    const run = (source: string): string | null => {
      const directory = mkdtempSync(join(tmpdir(), 'leetcoder-inline-evaluation-'))
      try {
        const file = join(directory, 'Solution.java')
        writeFileSync(file, source)
        try { execFileSync('javac', ['-d', directory, file], { stdio: 'pipe' }) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
          throw error
        }
        return execFileSync('java', ['-cp', directory, 'Solution'], { encoding: 'utf8' })
      } finally { rmSync(directory, { recursive: true, force: true }) }
    }
    const before = run(program(cases.map(([, statements]) => statements)))
    if (before === null) context.skip()
    expect(before).toContain('[9, 5]')
    expect(run(program(cases.map(([, , expected]) => expected)))).toBe(before)
  }, 30_000)
})
