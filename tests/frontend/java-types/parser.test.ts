import { describe, expect, it } from 'vitest'
import { parseJava } from '../../../src/java-types/parser'
import { tokenizeJava } from '../../../src/java-types/tokens'

const SOURCE = `package p;
import java.util.*;
@Deprecated(since = "1") public abstract class A<T extends Comparable<T> & Runnable> extends B<int[]> implements C, D {
  enum Kind { ONE(1) { int f() { return 1; } }, TWO; Kind(int... n) { this(n, null); } }
  record Pair<K, V>(K key, List<? extends V> values) { Pair { assert key != null : "key"; } }
  private static final int[][] GRID = {{1, 2}, {-3}}, OTHER = new int[3][];
  static { GRID[0][1]++; }
  <R> R run(final Map<String, List<R>> map, int k) throws E, F {
    outer: for (int i = 0, j = 1; i < k && !done; i++, --j) { if (i % 2 == 0) continue outer; else break; }
    for (var entry : map.entrySet()) list.add((int) entry.getKey().length() >>> 2);
    do { k -= 1; } while (k > 0);
    try (Reader in = open(); in) { throw new E(); } catch (E | F e) { return null; } finally { k = 'a'; }
    Object o = switch (k) { case 1, 2 -> { yield 3; } case Pair<?, ?>(var a, String b) when a != b -> a; default -> (Runnable & Serializable) () -> { }; };
    switch (k) { case 1: case 2: k = k > 1 ? 2 : 3; default: synchronized (this) { k++; } }
    Function<Integer, int[]> f = int[]::new, g = (Integer x) -> new int[] {x, ~x};
    return o instanceof Pair<?, ?> p && p.key() != null ? this.<R>run(map, (a, b) -> a.compareTo(b)) : new A<>(int[].class) { void m() { super.m(); } }.get();
  }
}`

const EXTRA = [
  'int', 'int[]', 'instanceof', 'new', 'class', 'enum', 'record', 'switch', 'case', 'default', '->', '::', '<', '>', '(', ')', '[', ']', '{', '}', ';',
  ',', '.', '...', '@', '&', '|', '?', ':', '=', '"', 'yield', 'static', 'super', 'try', 'catch', 'for', 'else', 'do', 'return', 'List<int[]>', 'Foo', 'when',
]

/** Reads of tokens that parsing takes; a parser that reads a token without end fails instead of hanging. */
function readsToParse(source: string, limit: number): number {
  const tokens = tokenizeJava(source)
  let reads = 0
  const kind = new Proxy(tokens.kind, {
    get(target, key) {
      reads += 1
      if (reads > limit) throw new Error(`more than ${limit} reads of ${tokens.count} tokens in ${source}`)
      return target[key as unknown as number]
    },
  })
  parseJava(source, { ...tokens, kind })
  return reads
}

describe('the parser', () => {
  it('moves on through any sequence of tokens', () => {
    const words = SOURCE.match(/\s+|\w+|[^\w\s]/g)!
    let seed = 1
    const random = (count: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor(seed / 256) % count
    }
    const limit = 200 * words.length
    for (let round = 0; round < 250; round += 1) {
      const edited = [...words]
      for (let edits = 1 + random(4); edits > 0; edits -= 1) {
        const inserted = Array.from({ length: random(3) }, () => ` ${EXTRA[random(EXTRA.length)]} `)
        edited.splice(random(edited.length), random(4) ? random(4) : random(60), ...inserted)
      }
      if (random(3) === 0) edited.length = random(edited.length)
      readsToParse(edited.join(''), limit)
    }
  })

  it('reads each token a bounded number of times', () => {
    const statement = 'List<Map<String, int[]>> a = f((x, y) -> g(x < 1, (int) y), b.c(d[1]) ? new E<>(1) : null);\n'
    const file = (count: number): string => `class A { void f() { ${statement.repeat(count)} } }`
    expect(readsToParse(file(80), 1e7) / readsToParse(file(20), 1e7)).toBeLessThan(4.5)
  })
})
