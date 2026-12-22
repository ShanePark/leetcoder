import { javaLanguage as baseJavaLanguage } from '@codemirror/lang-java'
import { LanguageSupport } from '@codemirror/language'

/** Words the grammar reserves everywhere although Java reserves them only in `module-info.java`. */
const MODULE_WORDS: ReadonlySet<string> = new Set([
  'exports', 'module', 'open', 'opens', 'provides', 'requires', 'to', 'transitive', 'uses', 'with',
])

type Specializer = (value: string, stack: unknown) => number

/**
 * The Java language every feature parses with. The stock parser breaks the tree
 * around ordinary names such as `int to`, so module words stay identifiers here.
 */
export const javaLanguage = baseJavaLanguage.configure({})

// The parser has no public option to drop a keyword. `configure` returned a
// fresh copy, so replacing its keyword lookup leaves the stock parser alone.
const parser = javaLanguage.parser as unknown as { specializers: Specializer[] }
parser.specializers = parser.specializers.map((specialize): Specializer => (
  (value, stack) => MODULE_WORDS.has(value) ? -1 : specialize(value, stack)
))

export function java(): LanguageSupport {
  return new LanguageSupport(javaLanguage)
}
