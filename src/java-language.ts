import { javaLanguage as baseJavaLanguage } from '@codemirror/lang-java'
import { LanguageSupport, syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Tree } from '@lezer/common'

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

let lastParse: { source: string, tree: Tree } | null = null

/** The tree of a whole source, parsed in full. Keeps the last one, since several features read the same text after each edit. */
export function readJavaTree(source: string): Tree {
  if (lastParse?.source !== source) lastParse = { source, tree: javaLanguage.parser.parse(source) }
  return lastParse.tree
}

/** Saves `readJavaTree` the parse of a document that the editor has parsed to its end already. */
export function keepJavaTree(source: string, state: EditorState): void {
  if (syntaxTreeAvailable(state)) lastParse = { source, tree: syntaxTree(state) }
}

export function java(): LanguageSupport {
  return new LanguageSupport(javaLanguage)
}
