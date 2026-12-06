function simpleTypeName(type: string): string {
  const withoutGenerics = type.replace(/<.*>/gs, '')
  return withoutGenerics.replace(/\[\]/g, '').split('.').at(-1)?.trim() ?? withoutGenerics
}

function typeArguments(type: string): string[] {
  const normalized = type.replace(/\s+/g, ' ').trim()
  const open = normalized.indexOf('<')
  if (open < 0 || !normalized.endsWith('>')) return []
  const result: string[] = []
  let depth = 0
  let start = open + 1
  for (let index = start; index < normalized.length - 1; index += 1) {
    const char = normalized[index]
    if (char === '<') depth += 1
    else if (char === '>') depth -= 1
    else if (char === ',' && depth === 0) {
      result.push(normalized.slice(start, index).trim())
      start = index + 1
    }
  }
  result.push(normalized.slice(start, -1).trim())
  return result.filter(Boolean)
}

const UNBOXED: Record<string, string> = {
  Boolean: 'boolean',
  Byte: 'byte',
  Character: 'char',
  Double: 'double',
  Float: 'float',
  Integer: 'int',
  Long: 'long',
  Short: 'short',
}

const ELEMENT_METHODS = new Set([
  'get', 'getFirst', 'getLast', 'peek', 'peekFirst', 'peekLast', 'poll', 'pollFirst', 'pollLast',
  'pop', 'element', 'remove', 'removeFirst', 'removeLast', 'first', 'last', 'floor', 'ceiling',
  'higher', 'lower', 'next', 'firstKey', 'lastKey', 'floorKey', 'ceilingKey', 'higherKey', 'lowerKey',
])
const MAP_VALUE_METHODS = new Set(['get', 'getOrDefault', 'remove', 'put', 'putIfAbsent', 'merge'])

/** Whether a call on a receiver reads one element, such as `list.get(0)` or `s.charAt(i)`. */
export function isJavaElementReadMethod(name: string): boolean {
  return name === 'charAt' || ELEMENT_METHODS.has(name) || MAP_VALUE_METHODS.has(name)
}

/** Whether `javaLibraryReturnType` may report a boxed element, such as `map.get(k)`, as its primitive type. */
export function javaLibraryMayUnbox(name: string): boolean {
  return ELEMENT_METHODS.has(name) || MAP_VALUE_METHODS.has(name) || /Key$/.test(name) || name === 'getValue'
}

/**
 * Return types of common JDK calls on a receiver of a known declared type.
 * Boxed elements become primitives because solutions use collection elements
 * as plain numbers.
 */
export function javaLibraryReturnType(receiverType: string, name: string, collector?: 'toSet'): string | null {
  const base = simpleTypeName(receiverType)
  const generics = typeArguments(receiverType)
  const rawType = receiverType.replace(/<.*>/gs, '').trim()
  if (/^(?:java\.util\.)?(?:Collection|List|Set|Queue|Deque|ArrayList|LinkedList|HashSet|LinkedHashSet|TreeSet|Stack|Vector|ArrayDeque|PriorityQueue)$/.test(rawType)
    && (name === 'stream' || name === 'parallelStream')) {
    return generics[0] ? `java.util.stream.Stream<${generics[0]}>` : 'java.util.stream.Stream'
  }
  if (rawType === 'java.util.stream.Stream' && name === 'collect' && collector === 'toSet') {
    const element = generics[0]
    return element && !element.startsWith('?') ? `Set<${element}>` : null
  }
  if (base === 'String') {
    if (name === 'length' || name === 'hashCode' || name === 'indexOf' || name === 'compareTo') return 'int'
    if (name === 'charAt') return 'char'
    if (name === 'substring' || name === 'trim' || name === 'toString') return 'String'
    if (name === 'toCharArray') return 'char[]'
    if (name === 'equals' || name === 'isEmpty' || name === 'contains'
      || name === 'startsWith' || name === 'endsWith') return 'boolean'
    return null
  }
  if (base === 'StringBuilder' || base === 'StringBuffer') {
    if (name === 'length' || name === 'indexOf' || name === 'lastIndexOf' || name === 'compareTo' || name === 'hashCode') return 'int'
    if (name === 'charAt') return 'char'
    if (name === 'substring' || name === 'toString') return 'String'
    if (name === 'isEmpty') return 'boolean'
    return null
  }
  if (name === 'size' || name === 'hashCode') return 'int'
  if (name === 'isEmpty' || name === 'contains' || name === 'containsKey') return 'boolean'
  if (name === 'toString') return 'String'
  let element: string | undefined
  if (base === 'Entry') {
    element = name === 'getKey' ? generics[0] : name === 'getValue' ? generics[1] : undefined
  } else if (/Set$/.test(base) && (name === 'remove' || name === 'add')) {
    return 'boolean'
  } else if (/Map$/.test(base)) {
    if (name === 'values') {
      if (!/^(?:java\.util\.)?(?:Map|HashMap|LinkedHashMap|TreeMap|SortedMap|NavigableMap|WeakHashMap|IdentityHashMap|EnumMap)$/.test(rawType)) return null
      return generics[1] ? `Collection<${generics[1]}>` : 'Collection'
    }
    if (MAP_VALUE_METHODS.has(name)) element = generics[1]
    else if (/Key$/.test(name)) element = generics[0]
  } else if (ELEMENT_METHODS.has(name)) {
    element = generics[0]
  }
  if (!element || element.startsWith('?')) return null
  return UNBOXED[element] ?? element
}

const PRIMITIVE_NAMES: Record<string, string> = {
  boolean: 'b',
  byte: 'b',
  char: 'c',
  double: 'd',
  float: 'f',
  int: 'i',
  long: 'l',
  short: 's',
}

/** A short name for a value known only by its type: `int` → `i`, `int[]` → `ints`, `List<Integer>` → `list`. */
export function javaTypeBasedName(type: string): string {
  const normalized = type.replace(/\s+/g, ' ').trim()
  const isArray = normalized.endsWith('[]')
  const simple = simpleTypeName(normalized)
  if (simple === 'String') return isArray ? 'strings' : 's'
  const base = isArray ? simple : PRIMITIVE_NAMES[simple] ?? simple
  const name = base ? `${base[0]!.toLowerCase()}${base.slice(1)}` : 'value'
  return isArray ? `${name}s` : name
}
