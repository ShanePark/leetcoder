/** Members a solution calls most, most frequent first. */
const COMMON_MEMBERS = [
  'isEqualTo', 'length', 'get', 'add', 'size', 'charAt', 'put', 'max', 'min', 'containsKey', 'contains', 'isEmpty',
  'append', 'containsExactly', 'sort', 'poll', 'offer', 'getOrDefault', 'push', 'pop', 'peek', 'println', 'out', 'of',
  'remove', 'toString', 'equals', 'abs', 'isTrue', 'isFalse', 'toCharArray', 'stream', 'merge', 'substring', 'fill',
  'MAX_VALUE', 'MIN_VALUE', 'valueOf', 'parseInt', 'getKey', 'getValue', 'Entry', 'entrySet', 'keySet', 'values', 'set',
  'computeIfAbsent', 'asList', 'toArray', 'indexOf', 'split', 'reverse', 'compare', 'comparingInt', 'pow', 'sqrt',
  'pollFirst', 'pollLast', 'peekFirst', 'peekLast', 'offerLast', 'offerFirst', 'addLast', 'addFirst', 'removeLast',
  'removeFirst', 'getLast', 'getFirst', 'addAll', 'map', 'filter', 'mapToInt', 'mapToObj', 'sum', 'collect', 'boxed',
  'sorted', 'toList', 'range', 'rangeClosed', 'forEach', 'join', 'joining', 'groupingBy', 'counting', 'copyOf',
  'copyOfRange', 'deepToString', 'isDigit', 'isLetter', 'isLetterOrDigit', 'toLowerCase', 'toUpperCase', 'startsWith',
  'endsWith', 'trim', 'chars', 'compareTo', 'intValue', 'setCharAt', 'deleteCharAt', 'insert', 'setLength', 'floorKey',
  'ceilingKey', 'firstKey', 'lastKey', 'floorEntry', 'ceilingEntry', 'firstEntry', 'lastEntry', 'floor', 'ceil',
  'higher', 'lower', 'ceiling', 'headMap', 'tailMap', 'iterator', 'next', 'hasNext', 'putIfAbsent', 'swap', 'bitCount',
  'toBinaryString', 'getNumericValue', 'comparing', 'thenComparing', 'reverseOrder', 'reversed', 'isNull', 'isNotNull',
  'containsExactlyInAnyOrder', 'hasSize', 'print', 'printf', 'err', 'currentTimeMillis', 'nanoTime', 'clear', 'clone',
]
const MEMBER_WEIGHT = new Map(COMMON_MEMBERS.map((name, index) => [name, 45 * (1 - index / COMMON_MEMBERS.length)]))

/** The same by the type of the receiver, for the types that are used most. */
const COMMON_MEMBERS_BY_TYPE: Readonly<Record<string, string>> = {
  Assertions: 'assertThat assertEquals assertTrue assertFalse assertArrayEquals assertThatThrownBy assertThrows',
  Arrays: 'sort fill stream asList toString copyOf copyOfRange equals deepToString setAll',
  Character: 'isDigit isLetter isLetterOrDigit getNumericValue toLowerCase toUpperCase isUpperCase isLowerCase valueOf',
  Collections: 'sort reverse swap reverseOrder max min emptyList unmodifiableList addAll',
  Collectors: 'toList joining groupingBy counting toSet toMap mapping',
  Deque: 'isEmpty push pop peek offer poll size addLast addFirst pollFirst pollLast peekFirst peekLast offerLast offerFirst',
  Entry: 'getKey getValue comparingByValue comparingByKey',
  IntStream: 'range rangeClosed map filter sum max min boxed mapToObj toArray forEach count average',
  Integer: 'MAX_VALUE MIN_VALUE compare parseInt valueOf bitCount toBinaryString toString sum max min',
  List: 'get add size isEmpty of contains remove set stream sort addAll forEach subList indexOf',
  Map: 'get put getOrDefault containsKey merge entrySet size keySet values computeIfAbsent remove isEmpty of putIfAbsent',
  Math: 'max min abs pow sqrt floorMod ceil floor',
  PrintStream: 'println printf print',
  Queue: 'offer poll isEmpty size peek add',
  Set: 'add contains size remove isEmpty of stream addAll',
  Stack: 'push pop isEmpty peek size',
  Stream: 'map filter mapToInt sorted collect toList forEach of max min count limit distinct toArray anyMatch allMatch',
  String: 'length charAt substring toCharArray equals valueOf split indexOf contains isEmpty join format compareTo startsWith',
  StringBuilder: 'append toString length charAt deleteCharAt insert reverse setCharAt setLength',
  BooleanAssert: 'isTrue isFalse isEqualTo',
  ArrayAssert: 'containsExactly isEqualTo containsExactlyInAnyOrder hasSize isEmpty',
  ListAssert: 'containsExactly isEqualTo containsExactlyInAnyOrder hasSize isEmpty',
}
/** `ArrayList` is used like a `List`, `AbstractIntArrayAssert` like every other array assertion. */
const TYPE_FAMILY = new RegExp(`(?:${Object.keys(COMMON_MEMBERS_BY_TYPE).join('|')})$`)

function weightsOf(typeName: string): Map<string, number> {
  const names = COMMON_MEMBERS_BY_TYPE[TYPE_FAMILY.exec(typeName)?.[0] ?? '']?.split(' ') ?? []
  return new Map(names.map((name, index) => [name, 45 - 2 * index]))
}

/** Members that hardly any call site wants, even where their whole name is the beginning of another one's. */
const RARE_MEMBERS = new Set([
  'getClass', 'hashCode', 'notify', 'notifyAll', 'wait', 'finalize', 'spliterator', 'describeConstable', 'is', 'has',
])

/** Methods that solutions hardly ever call without arguments, although an overload takes none. */
export const USUALLY_WITH_ARGUMENTS: ReadonlySet<string> = new Set(['println', 'of', 'remove', 'toArray', 'nextInt'])

/** Rates a member by its name; one that every class inherits counts for less, unless it is common on the type. */
export type MemberWeight = (name: string, isInheritedByAll?: boolean, isUseless?: boolean) => number

/**
 * Rank the members of a type by how often solutions use them, those already used in this file above the others.
 * What the code at the position has no use for gains nothing by an earlier use, as a question that was just asked.
 */
export function memberBoosts(maskedSource: string, position: number, typeName: string): MemberWeight {
  const used = new Set<string>()
  for (const match of maskedSource.slice(0, position).matchAll(/\.\s*([A-Za-z_$][\w$]*)(?![\w$])/g)) {
    if (match.index + match[0].length < position) used.add(match[1])
  }
  const own = weightsOf(typeName)
  const common = own.size > 0 ? 0.3 : 1
  const weight = (name: string): number => own.get(name) ?? common * (MEMBER_WEIGHT.get(name) ?? 0)
  // A call of `addAll` does not make `add` any rarer.
  const isUsed = (name: string): boolean => used.has(name)
    || [...used].some((longer) => longer.startsWith(name) && weight(longer) < weight(name))
  return (name, isInheritedByAll = false, isUseless = false) => (isUsed(name) && !isUseless ? 48 : 0)
    + (own.get(name) ?? weight(name) - (isInheritedByAll ? 50 : 0))
    - (RARE_MEMBERS.has(name) ? 10 : 0)
}

const COMMON_TYPES = [
  'String', 'Integer', 'List', 'Map', 'ArrayList', 'HashMap', 'Math', 'Arrays', 'Set', 'HashSet', 'Queue', 'Character',
  'Long', 'Deque', 'ArrayDeque', 'StringBuilder', 'PriorityQueue', 'TreeNode', 'ListNode', 'LinkedList', 'Stack',
  'Object', 'Collections', 'TreeMap', 'System', 'Boolean', 'Entry', 'Comparator', 'Collectors', 'IntStream', 'TreeSet',
  'Assertions', 'Double', 'IllegalArgumentException', 'RuntimeException', 'Exception', 'Comparable', 'Stream',
  'IllegalStateException', 'LinkedHashMap', 'LinkedHashSet', 'IOException', 'Collection', 'Iterator', 'Objects',
  'Function', 'BigInteger', 'BigDecimal', 'Optional', 'Random', 'Ps', 'Runnable',
]
const TYPE_WEIGHT = new Map(COMMON_TYPES.map((name, index) => [name, 20 * (1 - index / COMMON_TYPES.length)]))

/** Rank catalog types by how often solutions use them. */
export function typeBoost(name: string): number {
  return TYPE_WEIGHT.get(name) ?? -5
}
