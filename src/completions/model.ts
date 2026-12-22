/** Source-level Java metadata shared by the completion and analysis modules. */

export interface JavaSymbol {
  name: string
  /** All useful views of a value. For example, List initialized with an ArrayList has both bases. */
  bases: string[]
  /** The source declaration type, used to avoid treating an Object as iterable. */
  declaredType?: string
  /** The declared element type when this value is an array or generic iterable. */
  elementType?: string
  kind: 'field' | 'parameter' | 'local'
  declaredAt: number
  scopeStart: number
  scopeEnd: number
}

export interface JavaMethod {
  name: string
  parameters: string[]
  declaredAt: number
  /** Exact source range of the method name, used by definition navigation. */
  nameStart: number
  nameEnd: number
}

export interface JavaIdentifier {
  name: string
  from: number
  to: number
}

export interface JavaDefinition {
  name: string
  /** Exact source range of the declaration name. */
  from: number
  to: number
  parameters: string[]
  declaredAt: number
}

export interface ImportLine {
  name: string
  static: boolean
  from: number
  to: number
}

export type JavaPrintTemplateKind = 'sout' | 'soutv' | 'serr' | 'serrv'

export interface JavaIterableCandidate {
  name: string
  elementType?: string
  variableName: string
}

/** Words that cannot name anything, plus the contextual `record` and `var`. */
export const JAVA_KEYWORDS = [
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float',
  'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'new', 'null',
  'package', 'private', 'protected', 'public', 'record', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'try', 'var', 'void',
  'volatile', 'while',
]

/** Java types with completion entries and the small source resolver's type model. */
export const JAVA_TYPES = [
  'ArrayDeque', 'ArrayList', 'Arrays', 'BigDecimal', 'BigInteger', 'Boolean', 'Byte', 'Character',
  'Collections', 'Comparator', 'Deque', 'Double', 'Float', 'HashMap', 'HashSet', 'Integer',
  'InputStream', 'Iterable', 'Iterator', 'LinkedHashMap', 'LinkedHashSet', 'LinkedList', 'List', 'Long', 'Map',
  'Math', 'Object', 'PrintStream', 'PriorityQueue', 'Ps', 'Queue', 'Set', 'Short', 'Stack', 'String', 'StringBuilder',
  'StringBuffer', 'System', 'TreeMap', 'TreeSet',
]

/** Types every file can name without an import. */
export const JAVA_LANG_TYPES: ReadonlySet<string> = new Set([
  'Appendable', 'ArithmeticException', 'ArrayIndexOutOfBoundsException', 'AssertionError', 'AutoCloseable',
  'Boolean', 'Byte', 'Character', 'CharSequence', 'Class', 'ClassCastException', 'ClassLoader',
  'CloneNotSupportedException', 'Cloneable', 'Comparable', 'Double', 'Enum', 'EnumConstantNotPresentException',
  'Error', 'Exception', 'Float', 'IllegalArgumentException', 'IllegalMonitorStateException',
  'IllegalStateException', 'IndexOutOfBoundsException', 'InheritableThreadLocal', 'Integer',
  'InterruptedException', 'Iterable', 'LinkageError', 'Long', 'Math', 'NegativeArraySizeException',
  'NoClassDefFoundError', 'NoSuchFieldError', 'NoSuchMethodError', 'NullPointerException', 'Number',
  'NumberFormatException', 'Object', 'OutOfMemoryError', 'Process', 'ProcessBuilder', 'Readable',
  'Record', 'ReflectiveOperationException', 'Runnable', 'Runtime', 'RuntimeException', 'SecurityException',
  'Short', 'StackOverflowError', 'StackTraceElement', 'StrictMath', 'String', 'StringBuffer', 'StringBuilder',
  'StringIndexOutOfBoundsException', 'System', 'Thread', 'ThreadDeath', 'ThreadGroup',
  'ThreadLocal', 'Throwable', 'UnsupportedOperationException', 'VerifyError', 'VirtualMachineError', 'Void',
])

function packageTypes(packageName: string, typeNames: string): Array<[string, string]> {
  return typeNames.split(' ').map((typeName) => [typeName, `${packageName}.${typeName}`])
}

/**
 * Types the editor imports by itself. A simple name that several packages
 * share, such as `List`, stands for the one a solution is likely to want.
 */
export const JAVA_TYPE_IMPORTS: Readonly<Record<string, string>> = Object.fromEntries([
  ...packageTypes('java.util', 'AbstractMap ArrayDeque ArrayList Arrays BitSet Collection Collections Comparator '
    + 'Deque DoubleSummaryStatistics EmptyStackException EnumMap EnumSet HashMap HashSet IdentityHashMap '
    + 'IntSummaryStatistics Iterator LinkedHashMap LinkedHashSet LinkedList List ListIterator Locale '
    + 'LongSummaryStatistics Map NavigableMap NavigableSet NoSuchElementException Objects Optional OptionalDouble '
    + 'OptionalInt OptionalLong PriorityQueue Queue Random Scanner Set SortedMap SortedSet Stack StringJoiner '
    + 'StringTokenizer TreeMap TreeSet UUID Vector'),
  ...packageTypes('java.util.function', 'BiConsumer BiFunction BiPredicate BinaryOperator BooleanSupplier Consumer '
    + 'DoubleUnaryOperator Function IntBinaryOperator IntConsumer IntFunction IntPredicate IntSupplier '
    + 'IntUnaryOperator LongBinaryOperator LongFunction LongPredicate LongUnaryOperator Predicate Supplier '
    + 'ToDoubleFunction ToIntBiFunction ToIntFunction ToLongFunction UnaryOperator'),
  ...packageTypes('java.util.stream', 'Collector Collectors DoubleStream IntStream LongStream Stream'),
  ...packageTypes('java.util.regex', 'Matcher Pattern'),
  ...packageTypes('java.util.concurrent', 'Callable CompletableFuture ConcurrentHashMap CountDownLatch '
    + 'ExecutorService Executors Semaphore ThreadLocalRandom TimeUnit'),
  ...packageTypes('java.util.concurrent.atomic', 'AtomicBoolean AtomicInteger AtomicLong'),
  ...packageTypes('java.util.concurrent.locks', 'ReentrantLock'),
  ...packageTypes('java.math', 'BigDecimal BigInteger MathContext RoundingMode'),
  ...packageTypes('java.io', 'BufferedReader BufferedWriter File FileReader IOException InputStream '
    + 'InputStreamReader OutputStreamWriter PrintStream PrintWriter UncheckedIOException'),
  ...packageTypes('java.net', 'URL'),
  ...packageTypes('java.nio.charset', 'StandardCharsets'),
  ...packageTypes('java.nio.file', 'Files Path Paths'),
  ...packageTypes('java.text', 'DecimalFormat'),
  ...packageTypes('java.time', 'Duration LocalDate LocalDateTime LocalTime'),
  ...packageTypes('java.time.format', 'DateTimeFormatter'),
  ...packageTypes('java.time.temporal', 'ChronoUnit'),
  ...packageTypes('org.assertj.core.api', 'Assertions'),
  ...packageTypes('org.assertj.core.data', 'Offset'),
  ...packageTypes('io.github.shanepark', 'Ps'),
  ...packageTypes('io.github.shanepark.leetcode', 'ListNode TreeNode'),
])

/** Whether the name stands for a `java.lang` type or one with a known import. */
export function isCatalogType(name: string): boolean {
  return JAVA_LANG_TYPES.has(name) || Object.hasOwn(JAVA_TYPE_IMPORTS, name)
}

/** Annotations offered after `@`, the ones a solution uses most first. An empty package needs no import. */
export const JAVA_ANNOTATIONS: ReadonlyArray<readonly [name: string, packageName: string]> = [
  ['Override', ''], ['Test', 'org.junit.jupiter.api'], ['SuppressWarnings', ''], ['DisplayName', 'org.junit.jupiter.api'],
  ['BeforeEach', 'org.junit.jupiter.api'], ['AfterEach', 'org.junit.jupiter.api'], ['BeforeAll', 'org.junit.jupiter.api'],
  ['AfterAll', 'org.junit.jupiter.api'], ['Disabled', 'org.junit.jupiter.api'], ['Nested', 'org.junit.jupiter.api'],
  ['RepeatedTest', 'org.junit.jupiter.api'], ['Timeout', 'org.junit.jupiter.api'],
  ['FunctionalInterface', ''], ['Deprecated', ''], ['SafeVarargs', ''],
]

/**
 * Helper-library types that the source-only resolver must not assume. Solutions
 * often declare their own, and it has no way to tell whether the library exists,
 * so these count as the helper's only once the file imports them.
 */
export const JAVA_HELPER_NODE_TYPES: ReadonlySet<string> = new Set(['ListNode', 'TreeNode'])

/** Inheritance groups used by the lightweight receiver resolver. */
export const TYPE_GROUPS: Record<string, string[]> = {
  Collection: ['Collection', 'Iterable'], Iterable: ['Iterable'],
  ArrayList: ['ArrayList', 'List', 'Collection', 'Iterable'],
  LinkedList: ['LinkedList', 'List', 'Deque', 'Queue', 'Collection', 'Iterable'],
  Stack: ['Stack', 'List', 'Collection', 'Iterable'],
  HashMap: ['HashMap', 'Map'], LinkedHashMap: ['LinkedHashMap', 'HashMap', 'Map'], TreeMap: ['TreeMap', 'Map'],
  HashSet: ['HashSet', 'Set', 'Collection', 'Iterable'], LinkedHashSet: ['LinkedHashSet', 'HashSet', 'Set', 'Collection', 'Iterable'],
  TreeSet: ['TreeSet', 'Set', 'Collection', 'Iterable'],
  ArrayDeque: ['ArrayDeque', 'Deque', 'Queue', 'Collection', 'Iterable'], PriorityQueue: ['PriorityQueue', 'Queue', 'Collection', 'Iterable'],
  List: ['List', 'Collection', 'Iterable'], Set: ['Set', 'Collection', 'Iterable'], Queue: ['Queue', 'Collection', 'Iterable'],
  Deque: ['Deque', 'Queue', 'Collection', 'Iterable'],
}
