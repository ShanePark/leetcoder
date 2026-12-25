import { JAVA_KEYWORDS } from '../java-refactor/names'

const NAME_START = '\\p{L}\\p{Nl}\\p{Sc}\\p{Pc}'
const NAME_PART = `${NAME_START}\\p{Nd}\\p{Mn}\\p{Mc}`
const JAVA_NAME = new RegExp(`^[${NAME_START}][${NAME_PART}]*$`, 'u')
/** Text that can be part of a name. */
export const JAVA_NAME_TEXT = new RegExp(`^[${NAME_PART}]+$`, 'u')
/** Words the grammar gives a meaning in some places but still allows as names. */
const CONTEXTUAL_WORDS = new Set(['record', 'var', 'yield'])
/** The words that name anything but a type. */
const NO_TYPE_NAMES = new Set([...CONTEXTUAL_WORDS, 'permits', 'sealed'])

/** Why `name` cannot name anything in Java, or null when it can. */
export function javaNameProblem(name: string): string | null {
  if (!name) return 'Enter a name.'
  if (name === '_' || name === 'goto' || (JAVA_KEYWORDS.has(name) && !CONTEXTUAL_WORDS.has(name))) {
    return `'${name}' is a Java keyword.`
  }
  return JAVA_NAME.test(name) ? null : `'${name}' is not a valid Java name.`
}

/** Why `name` cannot name a class or another type in Java, or null when it can. */
export function javaTypeNameProblem(name: string): string | null {
  return NO_TYPE_NAMES.has(name) ? `A type cannot be named '${name}'.` : javaNameProblem(name)
}
