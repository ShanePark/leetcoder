import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { planJavaMethodInlining } from '../../src/java-refactor/inline-method'
import { createJavaTypeModel } from '../../src/java-types'

const IMPORTS = 'import java.util.*;\nimport java.util.stream.*;\n\n'

/** The members start on line 5 of the file. */
const wrap = (members: string): string => `${IMPORTS}class Solution {${members}\n}\n`

/** Inline the method at `¦`. In the result, `¦` is where the cursor goes. */
function inline(members: string): string {
  const marked = wrap(members)
  const position = marked.indexOf('¦')
  const source = marked.replace('¦', '')
  const plan = planJavaMethodInlining(createJavaTypeModel(source), position)
  if (!plan) return 'not a method'
  if ('reason' in plan) return `refused: ${plan.reason}`
  const output = [...plan.changes].reverse().reduce((text, change) => text.slice(0, change.from) + change.insert + text.slice(change.to), source)
  return `${output.slice(0, plan.position)}¦${output.slice(plan.position)}`
}

/** What `run()` of every class returns; null without a JDK. */
function run(bodies: string[]): string | null {
  const program = `${IMPORTS}class Program {
    ${bodies.map((body, index) => `static class Case${index} {${body.replace('¦', '')}\n}`).join('\n')}
    public static void main(String[] args) {
      ${bodies.map((_body, index) => `System.out.println(new Case${index}().run());`).join('\n')}
    }
  }`
  const directory = mkdtempSync(join(tmpdir(), 'leetcoder-inline-method-'))
  try {
    const file = join(directory, 'Program.java')
    writeFileSync(file, program)
    try { execFileSync('javac', ['-d', directory, file], { stdio: 'pipe' }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
    return execFileSync('java', ['-cp', directory, 'Program'], { encoding: 'utf8' })
  } finally { rmSync(directory, { recursive: true, force: true }) }
}

const cases: [string, string, string][] = [
  ['a returned expression', `
    Object run() {
        return twice(3) + twice(2 + 1);
    }

    private int ¦twice(int k) {
        return k * 2;
    }`, `
    Object run() {
        return ¦3 * 2 + (2 + 1) * 2;
    }`],
  ['statements before the result', `
    Object run() {
        int[] a = {1, 2, 3};
        int total = 1 + sum(a, 2);
        return total;
    }

    // Adds the first values.
    private int ¦sum(int[] values, int count) {
        int s = 0;
        for (int i = 0; i < count; i++) {
            s += values[i]; // one
        }
        // done
        return s;
    }

    int other;`, `
    Object run() {
        int[] a = {1, 2, 3};
        ¦int s = 0;
        for (int i = 0; i < 2; i++) {
            s += a[i]; // one
        }
        // done
        int total = 1 + s;
        return total;
    }

    int other;`],
  ['a void body', `
    int c;

    Object run() {
        add(2);
        if (c > 1)
            add(c);
        else
            c--;
        return c;
    }

    void ¦add(int k) {
        c += k;
        c++;
    }`, `
    int c;

    Object run() {
        ¦c += 2;
        c++;
        if (c > 1) {
            c += c;
            c++;
        } else
            c--;
        return c;
    }`],
  ['an assignment, a condition and an argument', `
    Object run() {
        int r = 1;
        r = next(r);
        r += next(r);
        if (next(r) > 9) r++;
        return Math.max(next(r), 3);
    }

    static int ¦next(int k) {
        int n = k * 3;
        n++;
        return n;
    }`, `
    Object run() {
        int r = 1;
        ¦int n = r * 3;
        n++;
        r = n;
        int n2 = r * 3;
        n2++;
        r += n2;
        int n3 = r * 3;
        n3++;
        if (n3 > 9) r++;
        int n4 = r * 3;
        n4++;
        return Math.max(n4, 3);
    }`],
  ['early returns of a returned call', `
    Object run() {
        List<Integer> list = List.of(3, 4);
        return find(list, 4);
    }

    int ¦find(List<Integer> list, int value) {
        for (int i = 0; i < list.size(); i++) {
            if (list.get(i) == value) return i;
        }
        return -1;
    }`, `
    Object run() {
        List<Integer> list = List.of(3, 4);
        ¦for (int i = 0; i < list.size(); i++) {
            if (list.get(i) == 4) return i;
        }
        return -1;
    }`],
  ['early returns of a call that ends a method', `
    int c;

    Object run() {
        up(1);
        return c;
    }

    void up(int k) {
        c += k;
        if (c > 0) {
            add(k);
        }
    }

    void ¦add(int k) {
        if (k > 5) return;
        c += k;
    }`, `
    int c;

    Object run() {
        up(1);
        return c;
    }

    void up(int k) {
        c += k;
        if (c > 0) {
            ¦if (k > 5) return;
            c += k;
        }
    }`],
  ['a parameter that changes', `
    Object run() {
        int a = 12, b = 18;
        return gcd(a, b) + a;
    }

    int ¦gcd(int a, int b) {
        while (b != 0) {
            int t = a % b;
            a = b;
            b = t;
        }
        return a;
    }`, `
    Object run() {
        int a = 12, b = 18;
        ¦int a2 = a;
        int b2 = b;
        while (b2 != 0) {
            int t = a2 % b2;
            a2 = b2;
            b2 = t;
        }
        return a2 + a;
    }`],
  ['arguments that must run once and in order', `
    int c = 1;

    Object run() {
        return mix(c++, c++, c++);
    }

    int ¦mix(int a, int b, int unused) {
        return b * 10 + a + b;
    }`, `
    int c = 1;

    Object run() {
        ¦int a = c++;
        int b = c++;
        c++;
        return b * 10 + a + b;
    }`],
  ['a conversion by the parameter and the result', `
    Object run() {
        int k = 1 << 30;
        return "" + times(k, 4) + half(3) + letter(1);
    }

    long ¦times(long a, int b) {
        return a * b;
    }

    double half(double v) {
        return v / 2;
    }

    char letter(int k) {
        return (char) ('a' + k);
    }`, `
    Object run() {
        int k = 1 << 30;
        return "" + ¦(long) k * 4 + half(3) + letter(1);
    }

    double half(double v) {
        return v / 2;
    }

    char letter(int k) {
        return (char) ('a' + k);
    }`],
  ['names that the caller uses as well', `
    int n = 5;

    Object run() {
        int n = 1, t = 2;
        int r = add(t);
        return n + t + r;
    }

    int ¦add(int k) {
        int t = n;
        t += k;
        return t;
    }`, `
    int n = 5;

    Object run() {
        int n = 1, t = 2;
        ¦int t2 = this.n;
        t2 += t;
        int r = t2;
        return n + t + r;
    }`],
  ['the fields of another object', `
    static class Node {
        int value;
        Node next;

        void ¦push(int k) {
            Node node = new Node();
            node.value = k;
            node.next = next;
            next = node;
        }
    }

    Object run() {
        Node head = new Node();
        head.push(4);
        head.push(5);
        return head.next.value + head.next.next.value;
    }`, `
    static class Node {
        int value;
        Node next;
    }

    Object run() {
        Node head = new Node();
        ¦Node node = new Node();
        node.value = 4;
        node.next = head.next;
        head.next = node;
        Node node2 = new Node();
        node2.value = 5;
        node2.next = head.next;
        head.next = node2;
        return head.next.value + head.next.next.value;
    }`],
  ['the type arguments of another object', `
    static class Box<T> {
        T value;

        T ¦swap(T other) {
            T old = value;
            value = other;
            return old;
        }
    }

    Object run() {
        Box<String> box = new Box<>();
        box.value = "a";
        String old = box.swap("b");
        return old + box.value;
    }`, `
    static class Box<T> {
        T value;
    }

    Object run() {
        Box<String> box = new Box<>();
        box.value = "a";
        ¦String old2 = box.value;
        box.value = "b";
        String old = old2;
        return old + box.value;
    }`],
  ['a variable number of arguments', `
    Object run() {
        return total(1, 2) + total();
    }

    int ¦total(int... values) {
        int s = 0;
        for (int v : values) s += v;
        return s;
    }`, `
    Object run() {
        ¦int s = 0;
        for (int v : new int[] {1, 2}) s += v;
        int s2 = 0;
        for (int v : new int[] {}) s2 += v;
        return s + s2;
    }`],
  ['lambdas as arguments and around the call', `
    Object run() {
        List<Integer> list = new ArrayList<>(List.of(3, 1, 2));
        sort(list, (a, b) -> b - a);
        list.replaceAll(x -> twice(x));
        return list;
    }

    void ¦sort(List<Integer> list, Comparator<Integer> order) {
        list.sort(order);
    }

    int twice(int k) {
        return k * 2;
    }`, `
    Object run() {
        List<Integer> list = new ArrayList<>(List.of(3, 1, 2));
        ¦list.sort((a, b) -> b - a);
        list.replaceAll(x -> twice(x));
        return list;
    }

    int twice(int k) {
        return k * 2;
    }`],
  ['a call in a case', `
    int c;

    Object run() {
        switch (c) {
            case 0:
                add(1);
                break;
            default:
                add(2);
        }
        return c;
    }

    void ¦add(int k) {
        int d = k * 2;
        c += d * d;
    }`, `
    int c;

    Object run() {
        switch (c) {
            case 0:
                ¦int d = 1 * 2;
                c += d * d;
                break;
            default:
                int d2 = 2 * 2;
                c += d2 * d2;
        }
        return c;
    }`],
  ['a null that must still fail', `
    Object run() {
        Map<Integer, Integer> map = new HashMap<>();
        try {
            Object value = get(map, 1);
            return "" + value;
        } catch (NullPointerException e) {
            return "missing";
        }
    }

    int ¦get(Map<Integer, Integer> map, int key) {
        return map.get(key);
    }`, `
    Object run() {
        Map<Integer, Integer> map = new HashMap<>();
        try {
            Object value = ¦(int) map.get(1);
            return "" + value;
        } catch (NullPointerException e) {
            return "missing";
        }
    }`],
  ['a result that nobody uses', `
    Set<Integer> seen = new HashSet<>();

    Object run() {
        mark(4);
        mark(4);
        return seen;
    }

    boolean ¦mark(int k) {
        return seen.add(k);
    }`, `
    Set<Integer> seen = new HashSet<>();

    Object run() {
        ¦seen.add(4);
        seen.add(4);
        return seen;
    }`],
]

describe('Inline method', () => {
  it.each(cases)('writes %s', (_label, before, after) => {
    expect(inline(before)).toBe(wrap(after))
  })

  it('computes the same in compiled Java', (context) => {
    const before = run(cases.map(([, members]) => members))
    if (before === null) context.skip()
    expect(before).toContain('missing')
    expect(run(cases.map(([, , members]) => members))).toBe(before)
  }, 20_000)

  it.each([
    'int x =', 'count +=', 'int x = k +', 'String t = "ab', 'if (count > ', 'twice(', 'int[] a = {1, ', 'int x = k > 1 ? ', 'for (int j = 0; ',
  ])('leaves %s above the call as it is', (line) => {
    expect(inline(`
    int run(int k) {
        ${line}
        for (int i = 0; i < 2; i++) {
            use(i);
        }
        return next(k);
    }

    int ¦next(int k) {
        int sum = k + 1;
        return sum * 2;
    }`)).toBe(wrap(`
    int run(int k) {
        ${line}
        for (int i = 0; i < 2; i++) {
            use(i);
        }
        ¦int sum = k + 1;
        return sum * 2;
    }`))
  })

  it('does the same from a call and puts the cursor there', () => {
    const members = `
    Object run() {
        return twice(1) + twi¦ce(2);
    }

    int twice(int k) {
        return k * 2;
    }`
    expect(inline(members)).toBe(wrap(`
    Object run() {
        return 1 * 2 + ¦2 * 2;
    }`))
  })

  it('keeps the comments of a returned expression', () => {
    expect(inline(`
    Object run() {
        int a = 1;
        return ¦next(a);
    }

    int next(int k) {
        // One more.
        return k + 1; // not two
    }`)).toBe(wrap(`
    Object run() {
        int a = 1;
        // One more.
        // not two
        return ¦a + 1;
    }`))
  })

  it('keeps a comment behind a statement on its line', () => {
    expect(inline(`
    Object run() {
        ¦step(1);
        return 0;
    }

    void step(int k) {
        print(k); // first
        print(2);
    }`)).toBe(wrap(`
    Object run() {
        ¦print(1); // first
        print(2);
        return 0;
    }`))
  })

  it.each([
    ['a variable', 'int va¦lue = 1; int f() { return value; }'],
    ['a class', 'class Inn¦er { }'],
    ['a constructor', 'Sol¦ution() { }'],
  ])('leaves %s to the inlining of variables', (_label, members) => {
    expect(inline(members)).toBe('not a method')
  })

  it.each<[string, string, string]>([
    ['a call of itself', `
    Object run() { return f(3); }
    int ¦f(int k) {
        return k == 0 ? 0 : f(k - 1);
    }`, 'f calls itself on line 7.'],
    ['an early return of a value that is used', `
    Object run() {
        int r = f(3);
        return r;
    }
    int ¦f(int k) {
        if (k > 2) return 1;
        return 0;
    }`, 'f returns early on line 10. Only a call that is returned or that ends a method can be replaced then, not the one on line 6.'],
    ['an early return with code after the call', `
    int c;
    Object run() {
        f(3);
        return c;
    }
    void ¦f(int k) {
        if (k > 2) return;
        c++;
    }`, 'f returns early on line 11. Only a call that is returned or that ends a method can be replaced then, not the one on line 7.'],
    ['several results that are converted', `
    Object run() { return f(3); }
    long ¦f(int k) {
        if (k > 2) return 1;
        return 0;
    }`, 'f has several results, and line 5 converts them to another type.'],
    ['code that never ends', `
    Object run() {
        f();
        return 1;
    }
    void ¦f() { throw new IllegalStateException(); }`, 'f never ends normally, so the code after the call on line 6 could not follow it.'],
    ['a method reference', `
    Object run() { return Stream.of(1).map(this::f).count() + f(1); }
    int ¦f(int k) { return k; }`, 'f is used as a method reference on line 5.'],
    ['a method that is overridden', `
    class A { int ¦f() { return 1; } }
    class B extends A { int f() { return 2; } }
    Object run() { return new A().f(); }`, 'f is overridden on line 6.'],
    ['a method that overrides another one', `
    class A implements Comparable<A> { public int ¦compareTo(A other) { return 0; } }
    Object run() { return new A().compareTo(new A()); }`, 'compareTo overrides a method of Comparable.'],
    ['a class that is not known', `
    class A extends Unknown { int ¦f() { return 1; } }
    Object run() { return new A().f(); }`, 'f may override a method of a class that is not known.'],
    ['a test', `
    @Test void ¦f() { }
    void run() { f(); }`, 'f has the annotation @Test, so other code may run it.'],
    ['the start of the program', `
    public static void ¦main(String[] args) { }
    void run() { main(null); }`, 'main is where the program starts.'],
    ['type parameters', `
    Object run() { return f(1); }
    <T> T ¦f(T k) { return k; }`, 'f has type parameters of its own.'],
    ['a lock', `
    int c;
    void run() { f(); }
    synchronized void ¦f() { c++; }`, 'f is synchronized, and its code would run without the lock.'],
    ['a method without calls', `
    int ¦f() { return 1; }`, 'f is never called.'],
    ['a method of a library', `
    Object run() { return "a".¦length(); }`, 'length is not declared in this file.'],
    ['the condition of a loop', `
    int i;
    void run() {
        while (f()) i--;
    }
    boolean ¦f() {
        i++;
        return i < 5;
    }`, 'The code of f needs a statement of its own, and the call on line 7 is in the condition of a loop.'],
    ['the header of a loop', `
    int i;
    void run() {
        for (int k = 0; k < 3; f()) k++;
    }
    void ¦f() {
        i++;
        i++;
    }`, "The code of f needs a statement of its own, and the call on line 7 is in the header of a 'for' loop."],
    ['the right side of a condition', `
    int i;
    void run() {
        if (i > 2 && f()) i--;
    }
    boolean ¦f() {
        i++;
        return i < 5;
    }`, "The code of f needs a statement of its own, and the call on line 7 is on the right side of '&&'."],
    ['a branch of a conditional', `
    int i;
    Object run() { return i > 2 ? f() : 0; }
    int ¦f() {
        i++;
        return i;
    }`, "The code of f needs a statement of its own, and the call on line 6 is in one branch of '?:'."],
    ['the result of a lambda', `
    Object run() { return Stream.of(1).map(x -> f(x)).count(); }
    int ¦f(int k) {
        k++;
        return k;
    }`, 'The code of f needs a statement of its own, and the call on line 5 is the result of a lambda expression.'],
    ['the result of a case', `
    Object run() {
        int r = switch (2) { case 2 -> f(1); default -> 0; };
        return r;
    }
    int ¦f(int k) { return k; }`, "The code of f needs a statement of its own, and the call on line 6 is the only statement after '->'."],
    ['the value of a field', `
    int i = f(1);
    int ¦f(int k) {
        k++;
        return k;
    }`, 'The code of f needs a statement of its own, and the call on line 5 is not inside a method.'],
    ['another order', `
    int i;
    Object run() { return i++ * f(); }
    int ¦f() {
        i *= 2;
        return i;
    }`, "The code of f cannot run before line 6. 'i++' changes the value of the expression before it is evaluated."],
    ['a null object that the code does not use', `
    class A { int ¦f() { return 1; } }
    Object run(A a) { return a.f(); }`, 'The call on line 6 fails when a is null, but the code of f does not.'],
    ['a field of another object', `
    int i;
    int ¦f() { return i; }
    class A { int i; int g() { return f(); } }`, 'i means something else where f is called on line 7.'],
    ['a private field outside of the class', `
    static class A { private int i; int ¦f() { return i; } }
}
class Other {
    Object run() { return new Solution.A().f(); }`, 'i is private, so line 8 cannot use it.'],
    ['a call that does not fit', `
    Object run() { return f(unknown) + f(1); }
    int ¦f(int k) { return k; }
    int f(String k) { return 1; }`, 'Could not tell which method the call of f on line 5 runs.'],
    ['broken code at the call', `
    Object run() { return f(1) + ; }
    int ¦f(int k) { return k; }`, 'Fix the syntax error on line 5 first.'],
    ['broken code in the method', `
    Object run() { return f(1); }
    int ¦f(int k) { int x = ; return k; }`, 'Fix the syntax error on line 6 first.'],
    ['a call without a value below an assignment that is still being written', `
    void run(int k) {
        k +=
        f(1);
    }
    void ¦f(int k) { System.out.println(k); }`, 'f does not return the value that line 7 uses.'],
    ['a label twice', `
    int c;
    void run() {
        outer: for (int i = 0; i < 3; i++) { f(); }
    }
    void ¦f() {
        outer: while (true) { c++; break outer; }
        c++;
    }`, 'The label outer of f is already in use on line 7.'],
    ['an exception that is caught', `
    void run() {
        try { f(); } catch (java.io.IOException e) { }
    }
    void ¦f() throws java.io.IOException { }`, 'f declares java.io.IOException, which its code may not throw, and line 6 catches it.'],
    ['a field that is not set yet', `
    final int a;
    Solution() { a = f(); }
    int ¦f() { return a + 1; }`, 'Java does not allow a on line 6, where it may not be set yet.'],
  ])('refuses %s', (_label, members, reason) => {
    expect(inline(members)).toBe(`refused: ${reason}`)
  })
})
