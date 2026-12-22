import { describe, expect, it } from 'vitest'
import { at, inMethod, marked, text } from './helpers'

const MEMBERS = `
  int total; String[] names; Integer[][] boxes;
  enum Color { RED, GREEN }
  void take(int count, String name) { }
  int max(int a, int b) { return a; }
`
const LOCALS = 'List<String> list = new ArrayList<>(); Map<String, Integer> map = new HashMap<>(); int[][] grid = {}; long n = 0; String s = ""; Color color = null; char c = 0;'

function expectedAt(statement: string): string | null {
  const { model, position } = at(inMethod(`${LOCALS}\n${statement}`, MEMBERS))
  return text(model.expectedTypeAt(position))
}

function expectedOf(statement: string): string | null {
  const { model, range } = marked(inMethod(`${LOCALS}\n${statement}`, MEMBERS))
  return text(model.expectedTypeOf(range))
}

describe('the type a place asks for', () => {
  it.each([
    ['int x = ¦;', 'int'], ['int x = ¦', 'int'], ['String t = s¦;', 'String'], ['total = ¦;', 'int'], ['this.total = ¦', 'int'], ['names[0] = ¦', 'String'],
    ['grid[0] = ¦;', 'int[]'], ['grid[0][1] = ¦;', 'int'], ['n += ¦;', 'long'], ['s += ¦;', null], ['var x = ¦;', null],
    ['if (¦) { }', 'boolean'], ['if (¦', 'boolean'], ['while (¦) { }', 'boolean'], ['for (int i = 0; ¦; i++) { }', 'boolean'], ['do { } while (¦);', 'boolean'],
    ['if (!¦) { }', 'boolean'], ['if (true && ¦) { }', 'boolean'], ['if (n < ¦) { }', 'long'], ['if (color == ¦) { }', 'Color'], ['if (c == ¦) { }', 'char'],
    ['int x = grid[¦][0];', 'int'], ['int[] a = new int[¦];', 'int'], ['int[] a = {1, ¦};', 'int'], ['String[][] a = {{¦}};', 'String'], ['var a = new long[]{¦};', 'long'],
    ['int x = true ? ¦ : 0;', 'int'], ['int x = ¦ ? 1 : 0;', 'boolean'], ['var x = true ? "a" : ¦;', 'String'], ['int x = (¦);', 'int'],
    ['take(¦', 'int'], ['take(¦, s);', 'int'], ['take(1, ¦', 'String'], ['take(1, ¦);', 'String'], ['max(1, ¦);', 'int'],
    ['list.add(¦);', 'String'], ['list.remove(¦);', null], ['list.contains(¦);', 'Object'], ['map.put(¦', 'String'], ['map.put(s, ¦', 'Integer'], ['map.put(s, ¦);', 'Integer'], ['Math.max(1, ¦);', 'int'],
    ['System.out.println(¦);', null], ['new ArrayDeque<String>().push(¦);', 'String'],
    ['list.stream().filter(w -> ¦);', 'boolean'], ['list.sort((a, b) -> ¦);', 'int'], ['list.sort((a, b) -> { return ¦; });', 'int'],
    ['Supplier<String> f = () -> ¦;', 'String'], ['Runnable r = () -> ¦;', null],
    ['for (String w : ¦) { }', 'Iterable<? extends String>'], ['switch (color) { case ¦: break; }', 'Color'],
    ['String t = switch (color) { case RED -> ¦; default -> ""; };', 'String'], ['String t = switch (color) { case RED: yield ¦; default: yield ""; };', 'String'],
    ['¦', null], ['s.¦', null], ['int ¦', null], ['int x = "¦";', null], ['// ¦', null], ['int x = 1¦;', null],
  ])('is found in %s', (statement, type) => {
    expect(expectedAt(statement)).toBe(type)
  })

  it('is the return type in a method and nothing in a constructor', () => {
    const at1 = at('class A { List<int[]> f() { return ¦; } }')
    expect(text(at1.model.expectedTypeAt(at1.position))).toBe('List<int[]>')
    const at2 = at('class A { A() { return ¦; } }')
    expect(at2.model.expectedTypeAt(at2.position)).toBeNull()
  })
})

describe('the type asked of a call that nothing declares', () => {
  it.each([
    ['int x = «h()»;', 'int'], ['int x = true ? «h()» : 1;', 'int'], ['var x = true ? 1 : «h()»;', 'int'], ['if («h()») { }', 'boolean'], ['int x = «h()» ? 1 : 0;', 'boolean'],
    ['«h()».run();', null], ['int x = «h()».size();', null], ['«h()»;', null], ['list.stream().filter(w -> «h(w)»);', 'boolean'], ['list.stream().map(w -> «h(w)»);', null],
    ['list.add(«h()»);', 'String'], ['list.addAll(«h()»);', 'Collection<? extends String>'], ['map.put(s, «h()»);', 'Integer'], ['grid[0][1] = «h()»;', 'int'], ['this.total = «h()»;', 'int'],
    ['this.boxes[0] = «h()»;', 'Integer[]'], ['boolean b = n > «h()»;', 'long'], ['boolean b = «h()» == c;', 'char'], ['long m = n * «h()»;', 'long'], ['String t = s + «h()»;', null],
    ['for (int x : «h()») { }', 'Iterable<? extends Integer>'], ['int[] a = {«h()»};', 'int'], ['take(«h()», s);', 'int'], ['throw «h()»;', 'Throwable'],
    ['System.out.println(«h()»);', null], ['int x = (int) «h()»;', null],
  ])('is found in %s', (statement, type) => {
    expect(expectedOf(statement)).toBe(type)
  })

  it.each([
    ['assertThat(«h()»).isEqualTo(3);', 'int'], ['assertThat(«h()»).as("count").isEqualTo(3L);', 'long'], ['assertThat(«h()»).isTrue();', 'boolean'],
    ['assertThat(«h()»).isEqualTo(new int[]{1});', 'int[]'], ['assertThat(«h()»).isNotNull();', null], ['assertThat(1L).isEqualTo(«h()»);', 'long'],
    ['assertEquals(3, «h()»);', 'int'], ['assertEquals(«h()», "a");', 'String'], ['assertTrue(«h()»);', 'boolean'], ['assertArrayEquals(new int[0], «h()»);', 'int[]'],
  ])('is read from the assertion %s', (statement, type) => {
    const file = `import static org.assertj.core.api.Assertions.assertThat;\nimport static org.junit.jupiter.api.Assertions.*;\n${inMethod(statement)}`
    const { model, range } = marked(file)
    expect(text(model.expectedTypeOf(range))).toBe(type)
  })
})

describe('the call around a position', () => {
  it.each([
    ['take(¦', 'take', 0], ['take(1, ¦);', 'take', 1], ['take(max(1, ¦2), s);', 'max', 1], ['take(max(1, 2)¦, s);', 'take', 0], ['take(new int[]{1, 2}.length, ¦);', 'take', 1],
    ['map.put(s, ¦\n        return;', 'put', 1], ['take(new HashMap<String, Integer>().size(), ¦', 'take', 1], ['list.sort((a, b) -> ¦);', 'sort', 0], ['new ArrayList<>(¦);', 'ArrayList', 0],
  ])('is found in %s', (statement, name, index) => {
    const { model, source, position } = at(inMethod(`${LOCALS}\n${statement}`, MEMBERS))
    const call = model.callAt(position)!
    expect([call.name, call.argumentIndex]).toEqual([name, index])
    expect(source[call.argumentList.from]).toBe('(')
  })

  it.each(['take¦(1, s);', 'take(1, s)¦;', 'int x = ¦;', 'Runnable r = () -> { ¦ };'])('is null in %s', (statement) => {
    const { model, position } = at(inMethod(`${LOCALS}\n${statement}`, MEMBERS))
    expect(model.callAt(position)).toBeNull()
  })

  it('lists every overload and points at the one that fits', () => {
    const members = 'void f(int a) { } void f(String a, int b) { } void f(String a, String b) { }'
    const { model, position } = at(inMethod('f("a", 1¦);', members))
    const call = model.callAt(position)!
    expect(call.candidates.map((method) => method.parameters.map((parameter) => text(parameter.type)))).toEqual([['int'], ['String', 'int'], ['String', 'String']])
    expect(call.selected!.parameters.map((parameter) => parameter.name)).toEqual(['a', 'b'])
    expect(text(call.selected!.parameters[1].type)).toBe('int')
  })

  it('points at an overload that still lacks arguments', () => {
    const { model, position } = at(inMethod('f("a", ¦', 'void f(int a) { } void f(String a, int b, int c) { }'))
    expect(model.callAt(position)!.selected!.parameters).toHaveLength(3)
  })

  it('fills in the type arguments of the receiver', () => {
    const { model, position } = at(inMethod(`${LOCALS} map.getOrDefault(¦);`, MEMBERS))
    expect(model.callAt(position)!.candidates[0].parameters.map((parameter) => text(parameter.type))).toEqual(['Object', 'Integer'])
  })
})
