import { JAVA_KEYWORDS } from './model'

const IRREGULAR_SINGULARS: Readonly<Record<string, string>> = {
  aliases: 'alias',
  axes: 'axis',
  biases: 'bias',
  caches: 'cache',
  calves: 'calf',
  children: 'child',
  cookies: 'cookie',
  feet: 'foot',
  gases: 'gas',
  geese: 'goose',
  halves: 'half',
  indices: 'index',
  knives: 'knife',
  leaves: 'leaf',
  lives: 'life',
  matrices: 'matrix',
  men: 'man',
  mice: 'mouse',
  movies: 'movie',
  people: 'person',
  quizzes: 'quiz',
  shelves: 'shelf',
  teeth: 'tooth',
  thieves: 'thief',
  vertices: 'vertex',
  wolves: 'wolf',
  women: 'woman',
}

/** Words and usual abbreviations that end in `s` in the singular. */
const NOT_PLURAL = new Set(['alias', 'ans', 'atlas', 'bias', 'canvas', 'gas', 'has', 'pos', 'res', 'series', 'was'])

function singularWord(word: string): string | null {
  const irregular = IRREGULAR_SINGULARS[word]
  if (irregular) return irregular
  if (word.length < 2 || !/[^siu]s$/.test(word) || NOT_PLURAL.has(word)) return null
  // Not `ties`, whose singular keeps its `ie`.
  if (/..[^aeiou]ies$/.test(word)) return `${word.slice(0, -3)}y`
  if (/(?:ss|sh|ch|x|zz|[^aeo]us|..[^aeiou]o)es$/.test(word)) return word.slice(0, -2)
  return word.slice(0, -1)
}

/** `boxes` to `box`, `maxRows` to `maxRow`, `nums1` to `num`; null when the last word is not a plural. */
export function singularName(name: string): string | null {
  const parts = /^(.*?)([A-Z]?[a-z]+)\d*$/.exec(name)
  if (!parts) return null
  const singular = singularWord(parts[2].toLowerCase())
  return singular && `${parts[1]}${parts[2][0]}${singular.slice(1)}`
}

/** `DIRECTIONS` to `directions`, `MAX_VALUES` to `maxValues`; other names are unchanged. */
function constantToCamelCase(name: string): string {
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name)) return name
  return name.toLowerCase().replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase())
}

function decapitalized(name: string): string {
  return `${name[0].toLowerCase()}${name.slice(1)}`
}

/** What a variable, field, or call without arguments at the end of an expression says that it holds. */
function contentName(expression: string): string {
  const [, name = '', call] = /([A-Za-z_$][\w$]*)\s*(\(\s*\))?$/.exec(expression.trim()) ?? []
  if (!call) return constantToCamelCase(name)
  if (name === 'keySet') return 'keys'
  if (name === 'entrySet') return ''
  const property = /^get([A-Z].*)$/.exec(name)
  return property ? decapitalized(property[1]) : name
}

const VALUE_NAMES: Record<string, string> = {
  boolean: 'b',
  byte: 'b',
  char: 'c',
  double: 'd',
  float: 'f',
  int: 'i',
  long: 'l',
  short: 's',
  Boolean: 'b',
  Byte: 'b',
  Character: 'c',
  Double: 'd',
  Float: 'f',
  Integer: 'i',
  Long: 'l',
  Short: 's',
}

/** A short name for a value known only by its type: `int` and `Integer` → `i`, `int[]` → `ints`, `List<Integer>` → `list`. */
export function javaTypeBasedName(type: string): string {
  const normalized = type.replace(/\s+/g, ' ').trim()
  const isArray = normalized.endsWith('[]')
  const simple = normalized.replace(/<.*>/gs, '').replace(/\[\]/g, '').split('.').at(-1)!.trim()
  if (simple === 'String') return isArray ? 'strings' : 's'
  const base = isArray ? simple : VALUE_NAMES[simple] ?? simple
  const name = base ? `${base[0]!.toLowerCase()}${base.slice(1)}` : 'value'
  return isArray ? `${name}s` : name
}

/** What to call one element of an iterated expression: after the expression if it is a plural, or else after the type. */
export function loopVariableName(expression: string, elementType: string): string {
  const typeName = /^(?:Map\.)?Entry\b/.test(elementType) ? 'e' : javaTypeBasedName(elementType)
  // A `word` of `wordList` says more than an `s`, but a `player` more than the `win` of `winList`.
  const held = typeName.length === 1 && /(?:^|\.)([a-z][\w$]*[a-z\d])(?:Dict|List|Set)$/.exec(expression)?.[1]
  return [singularName(contentName(expression)), held, typeName].find((name) => name && !JAVA_KEYWORDS.includes(name)) || 'item'
}
