import { JAVA_KEYWORDS } from './model'
import { baseType, simpleTypeName, splitTopLevel } from './source/type-text'

/** Names people give to types whose own name is a keyword or a mouthful. */
const USUAL_NAMES: Readonly<Record<string, readonly string[]>> = {
  boolean: ['b'], byte: ['b'], char: ['c', 'ch'], double: ['d'], float: ['f'], int: ['i'], long: ['l'], short: ['s'],
  Boolean: ['b'], Byte: ['b'], Character: ['c', 'ch'], Double: ['d'], Float: ['f'], Integer: ['i'], Long: ['l'],
  Short: ['s'], String: ['s', 'str'], StringBuilder: ['sb'], StringBuffer: ['sb'], PriorityQueue: ['pq'], Class: ['clazz'],
  Entry: ['entry', 'e'], Object: ['o', 'obj'], BufferedReader: ['br'], StringTokenizer: ['st'], Scanner: ['sc'],
}
const COLLECTIONS = /(?:List|Set|Queue|Deque|Stack|Collection|Iterable|Stream|Vector)$/

function uncapitalized(name: string): string {
  return /^[A-Z]+$/.test(name) ? name.toLowerCase() : name[0].toLowerCase() + name.slice(1)
}

function plural(name: string): string {
  if (/(?:s|x|z|ch|sh)$/.test(name)) return `${name}es`
  return /[^aeiou]y$/.test(name) ? `${name.slice(0, -1)}ies` : `${name}s`
}

/** `PriorityQueue` gives `priorityQueue` and `queue`. */
function wordNames(typeName: string): string[] {
  const words = typeName.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z\d$_]+/g) ?? [typeName]
  return words.map((_, index) => uncapitalized(words.slice(index).join('')))
}

function elementNames(type: string): string[] {
  const base = simpleTypeName(baseType(type))
  if (!/^[A-Za-z][\w$]+$/.test(base)) return []
  return [plural(uncapitalized(base))]
}

/** Names for a new variable of the type, most likely first, that no visible variable has yet. */
export function javaVariableNames(type: string, taken: ReadonlySet<string>): string[] {
  const clean = type.replace(/@[\w$.]+\s*/g, '').replace(/\s+/g, '').replace(/\.\.\.$/, '[]')
  const base = simpleTypeName(baseType(clean))
  if (!base || base === 'var') return []
  const names: string[] = []
  if (clean.endsWith('[]')) {
    names.push(...base === 'int' ? ['nums'] : [], ...elementNames(clean), 'arr')
  } else {
    if (/(?:Exception|Error|Throwable)$/.test(base)) names.push('e')
    names.push(...USUAL_NAMES[base] ?? [], ...wordNames(base))
    const argument = /<(.*)>$/.exec(clean)?.[1]
    if (argument && COLLECTIONS.test(base)) names.push(...elementNames(splitTopLevel(argument)[0] ?? ''))
  }
  const usable = [...new Set(names)].filter((name) => /^[a-z_$][\w$]*$/.test(name) && !JAVA_KEYWORDS.includes(name))
  return usable.map((name) => {
    if (!taken.has(name)) return name
    let suffix = 1
    while (taken.has(`${name}${suffix}`)) suffix += 1
    return `${name}${suffix}`
  })
}
