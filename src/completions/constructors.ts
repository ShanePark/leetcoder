import type { Completion } from '@codemirror/autocomplete'

import { erasure, type JavaType, type JavaTypeModel } from '../java-types'
import { applyJavaConstructor } from './accept'
import { applyJavaTypeText } from './imports'
import { isCatalogType, JAVA_HELPER_NODE_TYPES, JAVA_TYPE_IMPORTS } from './model'
import { isSubclass } from './type-options'

/**
 * Catalog types that can follow `new`, most commonly instantiated first. The
 * order ranks assignable implementations for a known expected type, so for
 * example `List` offers ArrayList before LinkedList and `Queue` offers
 * ArrayDeque before LinkedList and PriorityQueue.
 */
const INSTANTIABLE_TYPES = [
  'ArrayList', 'ArrayDeque', 'LinkedList', 'PriorityQueue', 'Stack',
  'HashMap', 'TreeMap', 'LinkedHashMap', 'HashSet', 'TreeSet', 'LinkedHashSet',
  'StringBuilder', 'String', 'BigInteger', 'BigDecimal', 'StringBuffer', 'Object',
  'Scanner', 'BufferedReader', 'InputStreamReader', 'StringTokenizer', 'Random', 'BitSet', 'StringJoiner', 'Thread',
  'EnumMap', 'ConcurrentHashMap', 'AtomicInteger', 'AtomicLong', 'AtomicBoolean', 'ReentrantLock', 'Semaphore',
  'CountDownLatch', 'FileReader', 'PrintWriter', 'BufferedWriter', 'OutputStreamWriter', 'File', 'URL', 'DecimalFormat',
  'IllegalArgumentException', 'IllegalStateException', 'RuntimeException', 'Exception', 'UnsupportedOperationException',
  'IndexOutOfBoundsException', 'NullPointerException', 'ArithmeticException', 'NumberFormatException',
  'NoSuchElementException', 'IOException', 'UncheckedIOException', 'AssertionError', 'Error',
]
/**
 * Wrapper types are offered for array creation (`new Integer[n]`), so they
 * insert only the name rather than a deprecated constructor call.
 */
const BOXED_TYPES = ['Integer', 'Long', 'Character', 'Double', 'Boolean', 'Byte', 'Short', 'Float']
const GENERIC_TYPES = new Set([
  'ArrayList', 'ArrayDeque', 'LinkedList', 'PriorityQueue', 'Stack',
  'HashMap', 'TreeMap', 'LinkedHashMap', 'HashSet', 'TreeSet', 'LinkedHashSet', 'EnumMap', 'ConcurrentHashMap',
])
/** Array creation (`new int[n]`) is the only use of a primitive after `new`. */
const PRIMITIVE_TYPES = ['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short']

/** Whether a class of the catalog is one that can be created or extended, rather than an interface. */
export function isConcreteCatalogClass(name: string): boolean {
  return INSTANTIABLE_TYPES.includes(name) || BOXED_TYPES.includes(name)
}

interface ConstructorType {
  name: string
  generic: boolean
  qualifiedName: string
  detail?: string
  /** Only valid in array creation, so no constructor call is inserted. */
  arrayOnly?: boolean
}

/**
 * The import a completion adds itself. A helper type's is left to `javaAutoImports`,
 * which runs on the completion's transaction and knows whether the library exists.
 */
function directImport(typeName: string): string | undefined {
  return JAVA_HELPER_NODE_TYPES.has(typeName) ? undefined : JAVA_TYPE_IMPORTS[typeName]
}

function constructorCompletion(type: ConstructorType, boost: number): Completion {
  return {
    label: type.name,
    ...(type.generic ? { displayLabel: `${type.name}<>` } : {}),
    type: 'class',
    detail: type.detail,
    boost,
    apply: type.arrayOnly
      ? applyJavaTypeText(directImport(type.name))
      : applyJavaConstructor(directImport(type.name), type.name, type.generic),
  }
}

/** Options for the type name after `new`: only types that can be instantiated. */
export function javaConstructorCompletions(model: JavaTypeModel, position: number): Completion[] {
  const expected = model.expectedTypeAt(position)
  const wanted = expected?.kind === 'class' && expected.name !== 'java.lang.Object' ? expected : null
  const visible = model.visibleTypes(position)
  const types: ConstructorType[] = visible
    .filter((type) => (type.kind === 'class' || type.kind === 'record') && !type.isAbstract)
    .map(({ name, qualifiedName, isGeneric }) => ({ name, qualifiedName, generic: isGeneric }))
  const visibleNames = new Set(visible.map((type) => type.name))
  const addCatalogType = (name: string, details: Partial<ConstructorType>): void => {
    if (visibleNames.has(name)) return
    const qualifiedName = JAVA_TYPE_IMPORTS[name] ?? `java.lang.${name}`
    types.push({ name, qualifiedName, generic: false, detail: qualifiedName.replace(/\.[^.]+$/, ''), ...details })
  }
  for (const name of INSTANTIABLE_TYPES) addCatalogType(name, { generic: GENERIC_TYPES.has(name) })
  for (const name of BOXED_TYPES) addCatalogType(name, { arrayOnly: true })
  // A class the catalog does not know about, for example a node type defined in
  // another file, is still the most likely thing to construct. A qualified name
  // such as `Map.Entry` would lose its qualifier, so skip it.
  const wantedName = wanted ? model.format(erasure(wanted), position) : ''
  if (wanted && /^[A-Z][\w$]*$/.test(wantedName) && !visibleNames.has(wantedName)
    && (JAVA_HELPER_NODE_TYPES.has(wantedName) || !isCatalogType(wantedName))
    && !types.some((type) => type.name === wantedName)) {
    types.push({ name: wantedName, qualifiedName: wanted.name, generic: wanted.args.length > 0 })
  }

  const options = types.map((type, index) => {
    const fits = wanted && isSubclass(model, type.qualifiedName, wanted.name)
    const boost = !fits ? -index : type.qualifiedName === wanted.name ? 50 : 49 - 48 * index / types.length
    return constructorCompletion(type, boost)
  })
  options.push(...PRIMITIVE_TYPES.map((label) => ({ label, type: 'keyword' as const })))
  if (expected?.kind !== 'array') return options
  const { name, forms } = arrayForms(model, expected, position)
  // Typed in full, the element type would be listed above the array that is asked for.
  return [...options.map((option) => option.label === name ? { ...option, boost: -99 } : option), ...forms]
}

/**
 * `new int[n]` and `new int[]{…}` with the cursor in the brackets or braces. A variable
 * mostly gets an array of a size; an argument, a result, or an element is written out.
 */
function arrayForms(model: JavaTypeModel, array: JavaType, position: number): { name: string, forms: Completion[] } {
  let element = array
  let brackets = ''
  while (element.kind === 'array') {
    element = element.element
    brackets += '[]'
  }
  // Arrays of a parameterized type can only be created raw.
  const name = model.format(erasure(element), position)
  const form = (label: string, text: string, boost: number): Completion => ({
    label, type: 'class', boost, apply: applyJavaTypeText(directImport(name), text, text.length - 1),
  })
  const isAssigned = /=\s*new\s+[\w$]*$/.test(model.source.slice(0, position))
  return {
    name,
    forms: [
      // Only the first pair: another one would be in the way of `n][m]`, whose `[` brings its own closing bracket.
      form(`${name}${brackets}`, `${name}[]`, 60),
      form(`${name}${brackets}{…}`, `${name}${brackets}{}`, isAssigned ? 59 : 61),
    ],
  }
}
