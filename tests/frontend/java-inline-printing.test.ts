import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planJavaFieldInlining } from '../../src/java-refactor/inline-field'

const PARAMETERS = 'int a, int b, int c, long w, double d, float e, boolean flag, char ch, int[] arr'

function method(name: string, type: string, initializer: string, body: string): string {
  return `static Object ${name}(${PARAMETERS}) { ${type} v = ${initializer}; ${body} }`
}

function inline(source: string, position = source.indexOf('v =')): string {
  const result = planJavaFieldInlining(source, position)
  if ('reason' in result) throw new Error(result.reason)
  return [...result.changes].reverse().reduce((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)
}

const grouping = [
  ['int', 'a + b', 'return c * v;', 'return c * (a + b);'],
  ['int', 'a * b', 'return c + v;', 'return c + a * b;'],
  ['int', 'a - b', 'return c - v;', 'return c - (a - b);'],
  ['int', 'a - b', 'return v - c;', 'return a - b - c;'],
  ['int', 'a + b', 'return arr[v & 3];', 'return arr[(a + b) & 3];'],
  ['int', 'flag ? a : b', 'return v + 1;', 'return (flag ? a : b) + 1;'],
  ['int', 'flag ? a : b', 'return arr[v];', 'return arr[flag ? a : b];'],
  ['boolean', 'a > b', 'return flag && v;', 'return flag && a > b;'],
  ['boolean', 'a > b', 'return !v;', 'return !(a > b);'],
  ['boolean', 'a > b', 'return v ? 1 : 2;', 'return a > b ? 1 : 2;'],
  ['int', '1 << a', 'return c & v;', 'return c & (1 << a);'],
  ['int', 'a & 1', 'return v == 0;', 'return (a & 1) == 0;'],
  ['int', 'a + 1', 'return c << v;', 'return c << (a + 1);'],
  ['int', '-1', 'return a-v;', 'return a-(-1);'],
  ['int', '-1', 'return a * v;', 'return a * -1;'],
  ['int', '-a * 2', 'return c - v;', 'return c - (-a * 2);'],
  // The grammar nests `%` below `+` and `*`, so the tree around it does not show the grouping.
  ['int', 'a + b', 'return v % 10;', 'return (a + b) % 10;'],
  ['int', 'a + b', 'return c + v % 10;', 'return c + (a + b) % 10;'],
  ['int', 'a + b', 'return v % 10 + c;', 'return (a + b) % 10 + c;'],
  ['int', 'a * b', 'return v % 7;', 'return a * b % 7;'],
  ['int', 'a * b', 'return c % v;', 'return c % (a * b);'],
  ['int', 'a % 3', 'return v + b;', 'return a % 3 + b;'],
  ['int', 'a % 3', 'return b + v;', 'return b + a % 3;'],
  ['int', 'a % 3', 'return v * b;', 'return a % 3 * b;'],
  ['int', 'a % 3', 'return b * v;', 'return b * (a % 3);'],
  ['int', 'a % 3', 'return -v;', 'return -(a % 3);'],
  ['int', 'a % 3 + b', 'return v * 2;', 'return (a % 3 + b) * 2;'],
  ['int', 'a % 3 + b', 'return c - v;', 'return c - (a % 3 + b);'],
] as const

const neededCasts = [
  ['long', 'a', 'return v * b;', 'return (long) a * b;'],
  ['long', 'a', 'return v * v;', 'return (long) a * (long) a;'],
  ['long', 'a', 'return b * c + v * v;', 'return b * c + (long) a * (long) a;'],
  ['long', 'a', 'return v << 40;', 'return (long) a << 40;'],
  ['long', 'a', 'return -v;', 'return -(long) a;'],
  ['double', 'a', 'return v / 2;', 'return (double) a / 2;'],
  ['double', 'w', 'return v > e;', 'return (double) w > e;'],
  ['float', 'a', 'return v + d;', 'return (float) a + d;'],
  ['int', 'ch', 'return "" + v;', 'return "" + (int) ch;'],
  // Without the cast, a null would be printed.
  ['int', 'Integer.valueOf(a)', 'return "" + v;', 'return "" + (int) Integer.valueOf(a);'],
  ['int', 'Integer.valueOf(a)', 'String s = ""; s += v; return s;', 'String s = ""; s += (int) Integer.valueOf(a); return s;'],
  ['boolean', 'Boolean.valueOf(flag)', 'return "" + v;', 'return "" + (boolean) Boolean.valueOf(flag);'],
  ['int', 'ch', 'return String.valueOf(v);', 'return String.valueOf((int) ch);'],
  ['int', 'ch', 'return flag ? v : ch;', 'return flag ? (int) ch : ch;'],
  ['long', 'a', 'var x = v; return x << 40;', 'var x = (long) a; return x << 40;'],
  // `1 << (a % 3L)` is an int, although the grammar nests it as `(1 << a) % 3L`.
  ['long', '1 << a % 3L', 'return v << 40;', 'return (long) (1 << a % 3L) << 40;'],
] as const

const redundantCasts = [
  ['long', 'a', 'return v * w;', 'return a * w;'],
  ['long', 'a', 'return w + v;', 'return w + a;'],
  ['long', 'a', 'return v > b;', 'return a > b;'],
  ['long', 'a', 'return w >> v;', 'return w >> a;'],
  ['long', 'a', 'return "" + v;', 'return "" + a;'],
  ['long', 'a', 'long x = v; return x << 40;', 'long x = a; return x << 40;'],
  ['long', 'a', 'long x = w; x += v; return x;', 'long x = w; x += a; return x;'],
  ['long', 'a', 'long x; x = v; return x << 40;', 'long x; x = a; return x << 40;'],
  ['double', 'a', 'return (int) v;', 'return (int) a;'],
  ['int', 'ch', 'return v - 97;', 'return ch - 97;'],
  ['int', 'ch', 'return arr[v];', 'return arr[ch];'],
  ['int', 'ch', 'return new int[v].length;', 'return new int[ch].length;'],
] as const

const cases = [...grouping, ...neededCasts, ...redundantCasts]

describe('Inline replacement text', () => {
  it.each(grouping)('groups %s v = %s by precedence in `%s`', (type, initializer, body, expected) => {
    expect(inline(`class Solution { ${method('f', type, initializer, body)} }`)).toContain(`) { ${expected} }`)
  })

  it.each(neededCasts)('keeps the conversion of %s v = %s in `%s`', (type, initializer, body, expected) => {
    expect(inline(`class Solution { ${method('f', type, initializer, body)} }`)).toContain(`) { ${expected} }`)
  })

  it.each(redundantCasts)('adds no cast for %s v = %s in `%s`', (type, initializer, body, expected) => {
    expect(inline(`class Solution { ${method('f', type, initializer, body)} }`)).toContain(`) { ${expected} }`)
  })

  it('converts a returned value by the method type only outside a lambda', () => {
    expect(inline('class Solution { long f(int a) { long v = a; return v; } }')).toContain('{ return a; }')
    expect(inline('class Solution { Object f(int a) { long v = a; return v; } }')).toContain('{ return (long) a; }')
    expect(inline('class Solution { long f(int a) { long v = a; Supplier<Object> s = () -> { return v; }; return 1; } }'))
      .toContain('return (long) a; }')
  })

  it('returns the same values in compiled Java', (context) => {
    const inputs = ['1, 2, 3, 4L, 5.5, 6.5f, true, \'a\'', '7, -3, 2, 9007199254740993L, -0.5, 9.0071993E15f, false, \'b\'',
      '2147483647, 2147483646, -5, -2147483649L, 1e300, 3.0f, true, \'c\'']
    const source = `class Solution {
      ${cases.map(([type, initializer, body], index) => method(`m${index}`, type, initializer, body)).join('\n')}
      interface Call { Object get(); }
      static void print(Call call) {
        try { Object value = call.get(); System.out.println(value.getClass().getSimpleName() + " " + value); }
        catch (RuntimeException error) { System.out.println(error.getClass().getSimpleName()); }
      }
      public static void main(String[] args) {
        int[] arr = new int[100];
        for (int i = 0; i < arr.length; i++) arr[i] = i * 31;
        ${cases.flatMap((_, index) => inputs.map((input) => `print(() -> m${index}(${input}, arr));`)).join('\n')}
      }
    }`
    let output = source
    for (let index = 0; index < cases.length; index += 1) output = inline(output, output.indexOf('v =', output.indexOf(` m${index}(`)))
    expect(output).not.toContain(' v =')
    const expected = compileAndRun(source)
    if (expected === null) context.skip()
    expect(expected!.trim().split('\n')).toHaveLength(cases.length * inputs.length)
    expect(compileAndRun(output)).toBe(expected)
  }, 60_000)
})

function compileAndRun(source: string): string | null {
  const directory = mkdtempSync(join(tmpdir(), 'leetcoder-inline-printing-'))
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
