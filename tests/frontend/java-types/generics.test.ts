import { describe, expect, it } from 'vitest'
import { at, inMethod, text, typeIn, typeOf } from './helpers'

const LOCALS = `
  Map<Character, Integer> counts = new HashMap<>();
  Map<String, List<Integer>> groups = new TreeMap<>();
  List<Integer> list = new ArrayList<>();
  List<String> words = new ArrayList<>();
  List<? extends Number> numbers = list;
  List raw = list;
  int[] nums = {1};
  int[][] grid = {nums};
  Integer[] boxes = {1};
`

describe('library members', () => {
  it.each([
    ["counts.get('a')", 'Integer'], ["counts.getOrDefault('a', 0)", 'Integer'], ['counts.entrySet()', 'Set<Entry<Character, Integer>>'],
    ['counts.keySet()', 'Set<Character>'], ['counts.values()', 'Collection<Integer>'], ['counts.entrySet().iterator().next().getValue()', 'Integer'],
    ['groups.get("a").get(0)', 'Integer'], ['list.get(0)', 'Integer'], ['list.toArray(new Integer[0])', 'Integer[]'], ['list.subList(0, 1)', 'List<Integer>'],
    ['numbers.get(0)', 'Number'], ['raw.get(0)', 'Object'], ['new ArrayDeque<Integer>().poll()', 'Integer'], ['"a,b".split(",")', 'String[]'],
    ['"ab".toCharArray()', 'char[]'], ['new StringBuilder().append(1).reverse()', 'StringBuilder'], ['Math.max(1, 2L)', 'long'], ['Math.abs(1)', 'int'],
    ['Integer.MAX_VALUE', 'int'], ["Character.getNumericValue('1')", 'int'], ['Long.compare(1, 2)', 'int'],
  ])('types %s', (expression, type) => {
    expect(typeIn(LOCALS, expression)).toBe(type)
  })
})

describe('inferred type arguments', () => {
  it.each([
    ['List.of(1, 2)', 'List<Integer>'], ['Arrays.asList("a", "b")', 'List<String>'], ['Arrays.asList(boxes)', 'List<Integer>'],
    ['Collections.max(list)', 'Integer'], ['Collections.unmodifiableList(words)', 'List<String>'], ['new ArrayList<>(words)', 'ArrayList<String>'],
    ['new ArrayList<>(counts.values())', 'ArrayList<Integer>'], ['Map.of("a", 1)', 'Map<String, Integer>'], ['Map.entry("a", 1)', 'Entry<String, Integer>'],
    ['Optional.of(1).orElse(2)', 'Integer'], ['new int[][]{{1}}.clone()', 'int[][]'], ['Collections.<String>emptyList()', 'List<String>'],
    ['Objects.requireNonNull(words).get(0)', 'String'],
  ])('types %s', (expression, type) => {
    expect(typeIn(LOCALS, expression)).toBe(type)
  })

  it('takes type arguments from the target', () => {
    expect(typeOf(inMethod('Map<String, List<Integer>> map = «new HashMap<>()»;'))).toBe('HashMap<String, List<Integer>>')
    expect(typeOf(inMethod('List<String> list = «Collections.emptyList()»;'))).toBe('List<String>')
    expect(typeOf('class A { List<Long> f() { return «new ArrayList<>()»; } }')).toBe('ArrayList<Long>')
    expect(typeOf('class A { Deque<int[]> f = new ArrayDeque<>(); void g() { f = «new LinkedList<>()»; } }')).toBe('LinkedList<int[]>')
  })
})

describe('lambdas and streams', () => {
  it.each([
    ['list.stream().filter(x -> x > 1).collect(Collectors.toList())', 'List<Integer>'],
    ['words.stream().map(String::length).toList()', 'List<Integer>'],
    ['words.stream().mapToInt(String::length).sum()', 'int'],
    ['Arrays.stream(nums).max().getAsInt()', 'int'],
    ['Arrays.stream(nums).boxed().collect(Collectors.toSet())', 'Set<Integer>'],
    ['Arrays.stream(boxes).map(x -> "" + x).toArray(String[]::new)', 'String[]'],
    ['Arrays.stream(grid).map(row -> row[0]).toList()', 'List<Integer>'],
    ['"abc".chars().mapToObj(c -> (char) c).toList()', 'List<Character>'],
    ['counts.entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).map(e -> e.getKey()).collect(Collectors.toList())', 'List<Character>'],
    ['counts.entrySet().stream().map(Map.Entry::getKey).toList()', 'List<Character>'],
    ['words.stream().collect(Collectors.groupingBy(String::length))', 'Map<Integer, List<String>>'],
    ['words.stream().collect(Collectors.groupingBy(w -> w.charAt(0), Collectors.counting()))', 'Map<Character, Long>'],
    ['words.stream().collect(Collectors.toMap(w -> w, w -> w.length()))', 'Map<String, Integer>'],
    ['words.stream().collect(Collectors.joining(","))', 'String'],
    ['words.stream().flatMap(w -> Arrays.stream(w.split(""))).toList()', 'List<String>'],
    ['list.stream().reduce(0, (a, b) -> a + b)', 'Integer'],
    ['list.stream().reduce(Integer::sum).get()', 'Integer'],
    ['groups.computeIfAbsent("a", k -> new ArrayList<>())', 'List<Integer>'],
    ['counts.merge(\'a\', 1, Integer::sum)', 'Integer'],
    ['IntStream.range(0, 3).mapToObj(i -> words.get(i)).toList()', 'List<String>'],
    ['Stream.iterate(1, x -> x * 2).limit(3).toList()', 'List<Integer>'],
    ['list.stream().map(x -> x > 0 ? x : 2L).toList()', 'List<Long>'],
    ['list.stream().map(x -> { return x > 0 ? (x > 1 ? 1 : 2) : 2.5; }).toList()', 'List<Double>'],
    ["words.stream().map(w -> w.isEmpty() ? 0 : w.charAt(0)).toList()", 'List<Character>'],
    ['list.stream().map(x -> x > 0 ? x : null).toList()', 'List<Integer>'],
    ['list.stream().map(x -> x > 0 ? 1L : (x < 0 ? x : null)).toList()', 'List<Long>'],
    ['list.stream().map(x -> x > 0 ? 1L : Collections.max(list)).toList()', 'List<Number>'],
    ['Collections.asLifoQueue(list.isEmpty() ? new ArrayDeque<Integer>() : new LinkedList<Integer>())', 'Queue<Integer>'],
    // Neither an `int` nor a `Character` is an object that `Integer.toString()` can be called on.
    ['Arrays.stream(nums).mapToObj(Integer::toString).toList()', 'List<String>'],
    ["Stream.of('a').map(Integer::toString).toList()", 'List<String>'],
    ['words.stream().map("abc"::indexOf).toList()', 'List<Integer>'],
    ['groups.values().stream().map(ArrayList::new).toList()', 'List<ArrayList<Integer>>'],
    ['Executors.newCachedThreadPool().submit(() -> { list.clear(); })', 'Future<?>'],
    ['Executors.newCachedThreadPool().submit(() -> { return 1; })', 'Future<Integer>'],
  ])('types %s', (expression, type) => {
    expect(typeIn(LOCALS, expression)).toBe(type)
  })

  it.each([
    ['list.stream().filter(x -> «x» > 1);', 'Integer'],
    ['counts.entrySet().stream().sorted((a, b) -> «b».getValue() - a.getValue());', 'Entry<Character, Integer>'],
    ['PriorityQueue<int[]> queue = new PriorityQueue<>((a, b) -> «a»[0] - b[0]);', 'int[]'],
    ['PriorityQueue<int[]> queue = new PriorityQueue<>(Comparator.comparingInt(a -> «a»[0]));', 'int[]'],
    ['Arrays.sort(grid, (a, b) -> «a»[0] - b[0]);', 'int[]'],
    ['Arrays.sort(boxes, (a, b) -> «b» - a);', 'Integer'],
    ['words.sort(Comparator.comparing(w -> «w».length()));', 'String'],
    ['words.sort(Comparator.comparing(String::length).thenComparing(w -> «w».charAt(0)));', 'String'],
    ['words.sort(Comparator.comparing((String w) -> w.length()).thenComparing((a, b) -> «a».compareTo(b)));', 'String'],
    ['words.stream().collect(Collectors.toMap(w -> «w», w -> 1, (a, b) -> a));', 'String'],
    ['words.stream().collect(Collectors.toMap(w -> w, w -> 1, (a, b) -> «a» + b));', 'Integer'],
    ['words.stream().collect(Collectors.groupingBy(w -> w.length())).forEach((k, v) -> «v».size());', 'List<String>'],
    ['Runnable r = () -> { int x = 1; Object o = «x»; };', 'int'],
    ['BiFunction<String, Integer, Long> f = (a, b) -> { return (long) «b»; };', 'Integer'],
    ['Function<String, Function<Integer, String>> f = a -> b -> a + «b»;', 'Integer'],
    ['new Thread(() -> { var y = 1L; Object o = «y»; });', 'long'],
    ['list.stream().map(list.isEmpty() ? x -> 0 : x -> «x»);', 'Integer'],
  ])('types a name in %s', (statement, type) => {
    expect(typeOf(inMethod(`${LOCALS}\n${statement}`))).toBe(type)
  })

  it('passes a lambda to a method of the file', () => {
    const members = '<T, R> List<R> each(List<T> in, Function<? super T, ? extends R> f) { return null; }'
    expect(typeOf(inMethod(`${LOCALS} var out = «each(words, w -> w.length())»;`, members))).toBe('List<Integer>')
  })
})

describe('variables declared without a type', () => {
  it.each([
    ['for (var e : counts.entrySet()) { Object o = «e»; }', 'Entry<Character, Integer>'],
    ['for (var row : grid) { Object o = «row»; }', 'int[]'],
    ['var it = list.iterator(); Object o = «it.next()»;', 'Integer'],
    ['Object v = 1; if (v instanceof Integer n && «n» > 1) { }', 'Integer'],
    ['Object v = 1; if (!(v instanceof String s)) return; Object o = «s»;', 'String'],
    ['try { } catch (IllegalStateException | IllegalArgumentException e) { Object o = «e»; }', 'RuntimeException'],
    ['try (var in = new Scanner("")) { Object o = «in»; }', 'Scanner'],
    ['Object v = 1; String s = switch (v) { case Integer n when «n» > 1 -> "big"; default -> ""; };', 'Integer'],
  ])('types a name in %s', (statement, type) => {
    expect(typeOf(inMethod(`${LOCALS}\n${statement}`))).toBe(type)
  })

  it('reads the components of a record pattern', () => {
    expect(typeOf(`record Point(int x, String y) {} ${inMethod('Object p = null; if (p instanceof Point(var x, var y)) { Object o = «y»; }')}`)).toBe('String')
  })
})

describe('a raw argument for a parameterized type', () => {
  const MEMBERS = `static List<String> plain(List<String> l) { return l; }
    static <T> T pick(T first, List<String> l) { return first; }
    static <T> List<T> all(List<T>[] l) { return null; }
    static <T> List<T> any(T first, List<?> l) { return null; }`

  it.each([
    ['plain(raw)', 'List'], ['pick("a", raw)', 'String'], ['all(new List[1])', 'List'], ['new ArrayList<>(raw)', 'ArrayList'], ['Collections.unmodifiableList(raw)', 'List'],
    ['List.copyOf(new HashSet(raw))', 'List'], ['any("a", raw)', 'List<String>'], ['List.of(raw)', 'List<List>'], ['List.of(plain(raw), raw)', 'List<List>'],
    ['new ArrayList<String>(raw)', 'ArrayList<String>'],
  ])('erases the result where it is unchecked in %s', (expression, type) => {
    expect(typeIn('List raw = null;', expression, MEMBERS)).toBe(type)
  })
})

describe('calls nested in calls', () => {
  const nested = (start: string, value: string, end: string): string => `${start.repeat(18)}${value}${end.repeat(18)}`

  // Looking at an argument twice on each level took seconds here.
  it.each([
    ['List.of(', '1', ')', `${'List<'.repeat(18)}Integer${'>'.repeat(18)}`],
    ['new ArrayList<>(', 'List.of(1)', ')', 'ArrayList<Integer>'],
    ['Optional.of(a).map(x -> ', '1', ').get()', 'Integer'],
  ])('are typed in good time in %s', (start, value, end, type) => {
    expect(typeIn('int a = 1;', nested(start, value, end))).toBe(type)
  })
})

describe('what cannot be known', () => {
  it('has no type when a type argument depends on something unknown', () => {
    expect(typeIn(LOCALS, 'list.stream().map(x -> missing(x)).toList()')).toBeNull()
    expect(typeIn(LOCALS, 'List.of(missing())')).toBeNull()
  })

  it.each([
    'list.stream().map(x -> missing(x)).collect(Collectors.toList())', 'list.stream().map(this::missing).collect(Collectors.toList())',
    'list.stream().map(missing.field::get).collect(Collectors.toList())', 'list.stream().map(x -> { return missing(x); }).collect(Collectors.toList())',
    'list.stream().map(x -> { int half = x / 2; }).collect(Collectors.toList())', 'Stream.of(1, missing()).collect(Collectors.toSet())',
    'list.stream().collect(Collectors.groupingBy(x -> missing(x), TreeMap::new, Collectors.counting()))',
    'list.stream().collect(Collectors.groupingBy(x -> x, Collectors.mapping(x -> missing(x), Collectors.toList())))',
    'Collections.synchronizedList(list.stream().map(x -> missing(x)).toList())', 'Optional.of(list.clear())', 'narrow(missing())',
  ])('does not take the unknown for an Object in %s', (expression) => {
    expect(typeIn(LOCALS, expression, '<T extends K, K> T narrow(K value) { return null; }')).toBeNull()
  })

  it('has no type for an argument that depends on an unknown parameter', () => {
    expect(typeOf(inMethod(`${LOCALS} list.stream().map(x -> missing(x)).toList().add(«new ArrayList<>()»);`))).toBeNull()
  })

  it('knows the type arguments that do not depend on the unknown', () => {
    expect(typeIn(LOCALS, 'list.stream().sorted(Comparator.comparing(x -> missing(x))).collect(Collectors.toList())')).toBe('List<Integer>')
    expect(typeIn(LOCALS, 'list.stream().map(x -> new ArrayList<>()).collect(Collectors.toList())')).toBe('List<ArrayList<Object>>')
    expect(typeIn(LOCALS, 'list.stream().map(x -> { throw new RuntimeException(); }).collect(Collectors.toList())')).toBe('List<Object>')
  })

  it('still offers the members of such a value', () => {
    const { model, position } = at(inMethod(`${LOCALS} list.stream().map(x -> missing(x)).toList().¦`))
    expect(text(model.receiverBefore(position)!.type)).toBe('List<_>')
  })

  it('does not choose between the static and the other method that a reference can mean', () => {
    expect(typeIn(LOCALS, 'list.stream().map(Integer::toString).toList()')).toBeNull()
  })

  it('does not call the method of a reference without an object', () => {
    expect(typeIn(LOCALS, 'Stream.generate(Integer::toString).toList()')).toBeNull()
  })

  it('does not choose between overloads for an argument it cannot type', () => {
    expect(typeIn('', 'size(missing())', 'int size(int x) { return x; } long size(String x) { return 0; }')).toBeNull()
    expect(typeIn('', 'size(missing())', 'int size(int x) { return x; } int size(String x) { return 0; }')).toBe('int')
  })
})
