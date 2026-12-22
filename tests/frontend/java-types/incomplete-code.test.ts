import { describe, expect, it } from 'vitest'
import { at, inMethod, text, typeOf } from './helpers'

const LOCALS = `
  Map<String, Integer> map = new HashMap<>();
  List<Integer> answer = new ArrayList<>();
  List<String> words = new ArrayList<>();
  int[][] grid = {};
  String s = "";
  String k = "";
`

/** The receiver before the cursor: `static` marks a class name. */
function receiver(source: string): string | null {
  const { model, position } = at(source)
  const result = model.receiverBefore(position)
  return result && `${result.isStatic ? 'static ' : ''}${result.isSuper ? 'super ' : ''}${text(result.type)}`
}

describe('the receiver of a member that is not typed yet', () => {
  it.each([
    ['answer.¦\n        return answer;', 'List<Integer>'],
    ['s.¦\n        int k2 = 3;', 'String'],
    ['s.¦\n        k = s;', 'String'],
    ['s.¦\n        answer.add(1);', 'String'],
    ['s.¦\n        for (int i = 0; i < 3; i++) { }', 'String'],
    ['s.¦\n        if (s.isEmpty()) return;', 'String'],
    ['s.¦\n        String t = s;', 'String'],
    ['s.¦;', 'String'],
    ['// the first word\n        s.¦', 'String'],
    ['/* the first word */ s.¦', 'String'],
    ['s. /* what */ ¦', 'String'],
    ['s\n            .¦', 'String'],
    ['map.put(k, map.¦', 'Map<String, Integer>'],
    ['map.put(k, map.¦\n        return;', 'Map<String, Integer>'],
    ['map.put(k, map.¦);', 'Map<String, Integer>'],
    ['map.get(k).¦\n        int n = 1;', 'Integer'],
    ['words.get(answer.¦)', 'List<Integer>'],
    ['int n = s.¦', 'String'],
    ['int n = s.¦\n        int m = 1;', 'String'],
    ['int n = 1 + s.¦;', 'String'],
    ['if (s.¦) { }', 'String'],
    ['if (s.¦', 'String'],
    ['if (!s.isEmpty() && s.¦', 'String'],
    ['while (!answer.¦', 'List<Integer>'],
    ['for (int i = 0; i < s.¦; i++) { }', 'String'],
    ['for (int i = 0; i < s.¦', 'String'],
    ['for (int[] row : grid) { row.¦ }', 'int[]'],
    ['for (String w : words) w.¦', 'String'],
    ['for (var e : map.entrySet()) { e.¦', 'Entry<String, Integer>'],
    ['for (var e : map.¦) { }', 'Map<String, Integer>'],
    ['grid[0].¦', 'int[]'],
    ['grid[s.¦]', 'String'],
    ['new StringBuilder().¦', 'StringBuilder'],
    ['new ArrayList<String>().¦', 'ArrayList<String>'],
    ['"abc".¦', 'String'],
    ['(s + k).¦', 'String'],
    ['((String) null).¦', 'String'],
    ['s.substring(1).trim().¦', 'String'],
    ['char c = true ? s.¦', 'String'],
    ['int[] a = { s.¦ };', 'String'],
    ['Object o = (Object) s.¦', 'String'],
    ['switch (s) { case "a": s.¦\n case "b": break; }', 'String'],
    ['switch (s) { case "a" -> s.¦\n default -> { } }', 'String'],
    ['this.¦', 'Solution'],
    ['super.¦', 'super Object'],
    ['Math.¦', 'static Math'],
    ['Map.Entry.¦', 'static Entry'],
    ['java.util.List.¦', 'static List'],
    ['int n = Integer.¦', 'static Integer'],
    ['Solution.¦', 'static Solution'],
  ])('finds it in %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })

  it.each([
    ['words.stream().¦', 'Stream<String>'],
    ['words.stream().filter(w -> w.¦', 'String'],
    ['words.stream().filter(w -> w.¦)', 'String'],
    ['words.stream().filter(w -> w.¦)\n            .toList();', 'String'],
    ['words.stream().filter(w -> !w.isEmpty() && w.¦\n        return;', 'String'],
    ['words.stream().map(w -> { return w.¦ })', 'String'],
    ['words.stream().map(w -> { String t = w; t.¦\n return t; });', 'String'],
    ['words.stream().map(w -> w.length()).¦', 'Stream<Integer>'],
    ['map.entrySet().stream().sorted((a, b) -> b.getValue() - a.¦', 'Entry<String, Integer>'],
    ['map.entrySet().stream().map(e -> e.getValue().¦', 'Integer'],
    ['words.stream().collect(Collectors.toMap(w -> w.¦', 'String'],
    ['words.stream().collect(Collectors.toMap(w -> w, w -> w.¦', 'String'],
    ['words.stream().collect(Collectors.groupingBy(w -> w.¦', 'String'],
    ['words.stream().collect(Collectors.¦', 'static Collectors'],
    ['new PriorityQueue<String>((a, b) -> a.¦', 'String'],
    ['PriorityQueue<String> queue = new PriorityQueue<>((a, b) -> a.¦', 'String'],
    ['PriorityQueue<String> queue = new PriorityQueue<>((a, b) -> a.¦\n        int n = 1;', 'String'],
    ['words.sort((a, b) -> a.¦', 'String'],
    ['words.sort(Comparator.comparing(w -> w.¦', 'String'],
    ['words.sort(Comparator.comparing((String w) -> w.length()).¦', 'Comparator<String>'],
    ['Collections.sort(words, (a, b) -> b.¦', 'String'],
    ['Map<String, List<Integer>> groups = new HashMap<>(); groups.computeIfAbsent(s, x -> new ArrayList<>()).¦', 'List<Integer>'],
    ['Map<String, List<Integer>> groups = new HashMap<>(); groups.computeIfAbsent(s, x -> new ArrayList<>()).¦\n        return;', 'List<Integer>'],
    ['Runnable r = () -> s.¦', 'String'],
  ])('finds it in the chain %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })

  it.each([
    ['words.stream().map(String::¦', 'static String'],
    ['words.stream().map(String::¦)', 'static String'],
    ['words.forEach(answer::¦', 'List<Integer>'],
    ['words.forEach(System.out::¦);', 'PrintStream'],
    ['words.forEach(this::¦);', 'Solution'],
  ])('finds what a method reference applies to in %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })

  it('works where the file ends at the cursor', () => {
    expect(receiver('class A { void f(String s) { s.¦')).toBe('String')
    expect(receiver('class A { void f(String s) { int n = Math.max(1, s.¦')).toBe('String')
    expect(receiver('class A { String s; int n = s.¦')).toBe('String')
  })

  it('sees members declared after the cursor', () => {
    expect(receiver('class A { void f() { next().¦\n } String next() { return ""; } }')).toBe('String')
    expect(receiver('class A { void f() { if (name.¦\n } String name; }')).toBe('String')
    expect(receiver('class A { void f(Node node) { node.next.¦\n } static class Node { Node next; } }')).toBe('Node')
  })

  it('works in a field initializer and in a nested class', () => {
    expect(receiver('class A { String s; int n = s.¦\n int m; }')).toBe('String')
    expect(receiver('class A { String s; class B { int f() { return s.¦ } } }')).toBe('String')
  })
})

describe('the receiver of a member being typed', () => {
  it.each([
    ['s.le¦ngth();', 'String'], ['s.¦length();', 'String'], ['s.length¦();', 'String'], ['s.le¦\n        return;', 'String'],
    ['s.re¦\n        k = s;', 'String'], ['Math.ma¦', 'static Math'], ['words::si¦', 'List<String>'], ['s.is¦\n        for (;;) { }', 'String'],
    ['Map.Ent¦ e = null;', 'static Map'],
  ])('finds it in %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })

  it('reports where the receiver and the typed name are', () => {
    const { model, source, position } = at(inMethod(`${LOCALS} k.trim().sub¦string(1);`))
    const result = model.receiverBefore(position)!
    expect(source.slice(result.range.from, result.range.to)).toBe('k.trim()')
    expect(source.slice(result.nameFrom, position)).toBe('sub')
  })

  it('reports ranges of the source when a name had to be assumed', () => {
    const { model, source, position } = at(inMethod(`${LOCALS} k.trim().¦\n        return;`))
    const result = model.receiverBefore(position)!
    expect(source.slice(result.range.from, result.range.to)).toBe('k.trim()')
    expect(result.nameFrom).toBe(position)
  })
})

describe('places without a receiver', () => {
  it.each(['¦', 's¦', '1.¦', '"s.¦"', "'.¦'", '// s.¦', '/* s.¦ */', 'java.util.¦', 'missing.¦', 'missing().¦', 'int n = 3; n.length().¦', 'foo(¦'])('answers null in %s', (statement) => {
    expect(receiver(inMethod(LOCALS + statement))).toBeNull()
  })
})

describe('a lambda whose body does not return its value yet', () => {
  it.each([
    ['map.compute("a", (key, v) -> { v.¦ });', 'Integer'], ['map.compute("a", (key, v) -> { v.¦', 'Integer'], ['map.compute("a", (key, v) -> { key.¦', 'String'],
    ['answer.stream().map(x -> { int n = 1; x.¦ });', 'Integer'], ['new TreeMap<String, Integer>((a, b) -> { b.¦ });', 'String'],
    ['answer.sort((a, b) -> { if (a > b) return 1; b.¦', 'Integer'],
  ])('still types its parameters in %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })
})

describe('a block that is not closed', () => {
  it.each([
    'public int next(String word) {', 'static int next(String word) {', 'void next(String word) {', 'int next(String word) {', 'Node next(String word) {',
    'final int[][] next(String word) {', 'Map.Entry<String, List<Integer>> next(String word) throws Exception {', '@Deprecated T[] next(String word) {',
  ])('ends before the method %s', (header) => {
    expect(typeOf(`class A<T> {\n    void f(int n) {\n        while (n > 0) {\n            n--;\n    }\n\n    ${header}\n        return «word».length();\n    }\n}`)).toBe('String')
  })

  it.each(['record Pair(int a, int b) { }', 'final record Pair(int a, int b) { }', 'Object o = make(n);', 'Runnable r = () -> { };', 'wor make(n);'])('goes on after %s', (statement) => {
    expect(typeOf(`class A { void f(String word, int n) { while (n > 0) { ${statement} «word».trim(); } } }`)).toBe('String')
  })
})

describe('a literal that is not closed', () => {
  it.each(['"abc', "'a", '"abc\\', "'\\", '"a\\"'])('ends with its line: %s', (literal) => {
    expect(typeOf(inMethod(`String t = ${literal}\n        int n = 1;\n        return «n»;`))).toBe('int')
    expect(typeOf(inMethod(`String t = ${literal}\r\n        int n = 1;\r\n        return «n»;`))).toBe('int')
  })
})

describe('an argument list that is not closed', () => {
  // A word that starts no expression used to be read again and again.
  it.each([
    ['List<int[]> ways = new ArrayList<>(List.¦\n        List<int[]> points = new ArrayList<>();', 'static List'],
    ['print(s.¦ int[] a = {1};', 'String'], ['print(s.¦ instanceof', 'String'], ['print(s.¦, int[ 1', 'String'],
  ])('ends before %s', (statement, type) => {
    expect(receiver(inMethod(LOCALS + statement))).toBe(type)
  })
})

it('knows the members of a class after a method of it without a name was asked for', () => {
  const { model, position } = at(inMethod(`${LOCALS} map.merge(k, 1, Integer::¦);`))
  expect(model.callAt(position)?.name).toBe('merge')
  const { type } = model.receiverBefore(position)!
  expect(model.membersOf(type, { position }).methods.map(({ name }) => name)).toContain('sum')
})

describe('an assertion', () => {
  const file = (statement: string): string => `
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.*;
class ATest {
  static class Node { }
  void test(Map<String, Integer> map, int[][] grid, Node node) { ${statement} }
}`

  it.each([
    ['assertThat(1).¦', 'AbstractIntegerAssert<?>'], ['assertThat("a").¦', 'AbstractStringAssert<?>'], ['assertThat(new int[0]).¦', 'AbstractIntArrayAssert<?>'],
    ['assertThat(grid).¦', 'Int2DArrayAssert'], ['assertThat(map).¦', 'MapAssert<String, Integer>'], ['assertThat(List.of(1)).¦', 'ListAssert<Integer>'],
    ['assertThat(true).¦', 'AbstractBooleanAssert<?>'], ['assertThat(1.5).¦', 'AbstractDoubleAssert<?>'], ['assertThat(node).¦', 'ObjectAssert<Node>'],
    ['assertThat(1).isEqualTo(1).¦', 'AbstractIntegerAssert<?>'], ['assertThat(List.of(1)).hasSize(1).¦', 'ListAssert<Integer>'],
  ])('is typed by its subject in %s', (statement, type) => {
    expect(receiver(file(statement))).toBe(type)
  })

  it('sees the methods that a static import brings', () => {
    const { model, position } = at(file('¦'))
    const names = model.methodsVisibleAt(position).map((method) => method.name)
    expect(names).toEqual(expect.arrayContaining(['test', 'hashCode', 'assertThat', 'assertEquals', 'assertThrows']))
    expect(names).not.toContain('assertThatThrownBy')
  })
})
