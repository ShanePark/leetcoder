import type { Tree } from '@lezer/common'
import { importLines, renderImports } from './completions/imports'
import { JAVA_TYPE_IMPORTS, type ImportLine } from './completions/model'
import { maskJavaCommentsAndLiterals } from './completions/source'
import {
  hasUnterminatedText, type JavaFormatOptions, javaWhitespaceEdits, type WhitespaceEdit,
} from './java-format/whitespace'

/** A run of import statements with nothing but blank lines and comments between them. */
export interface ImportBlock {
  /** Offset of the first import line's first character. */
  from: number
  /** Offset just past the last import statement and its comment, excluding the line break. */
  to: number
  /** How many import statements the block contains. */
  count: number
}

const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/[^\n]*/g

/**
 * The contiguous import section at the top of a Java file.
 *
 * `importLines` also matches imports that appear after code, which is invalid
 * Java but possible while editing. Only the leading run is treated as a block
 * so folding and sorting never reach across unrelated source.
 */
export function importBlockRange(source: string): ImportBlock | null {
  const lines = importLines(source)
  const first = lines[0]
  if (!first) {
    return null
  }
  let last = first
  let count = 1
  for (const line of lines.slice(1)) {
    if (source.slice(last.to, line.from).replace(COMMENTS, '').trim() !== '') {
      break
    }
    last = line
    count += 1
  }
  return { from: first.from, to: last.from + source.slice(last.from, last.to).trimEnd().length, count }
}

/** The source with comments, literals, and every import line blanked out. */
function codeOutsideImports(source: string, lines: readonly ImportLine[]): string {
  const masked = maskJavaCommentsAndLiterals(source)
  if (lines.length === 0) return masked

  // Keep the masked source immutable while blanking imports in one assembly
  // pass. Repeated slice/concatenate operations made this O(source length ×
  // import count) for files with a long import block.
  const parts: string[] = []
  let cursor = 0
  for (const line of lines) {
    parts.push(masked.slice(cursor, line.from), ' '.repeat(line.to - line.from))
    cursor = line.to
  }
  parts.push(masked.slice(cursor))
  return parts.join('')
}

const JAVADOC = /\/\*\*[\s\S]*?\*\//g
const JAVADOC_REFERENCE = /(?:\{@(?:link|linkplain|value)|@(?:see|throws|exception))\s+([\w$.#]+(?:\([^)]*\))?)/g

/** The names JavaDoc links to. The compiler ignores them, but the links need their imports. */
function javaDocReferences(source: string): string {
  return [...source.matchAll(JAVADOC)]
    .flatMap(([comment]) => [...comment.matchAll(JAVADOC_REFERENCE)].map((match) => match[1]))
    .join(' ')
}

/** Imports that the auto-import catalog can add back. */
function catalogImports(lines: readonly ImportLine[]): ImportLine[] {
  return lines.filter((line) => !line.static && JAVA_TYPE_IMPORTS[simpleName(line)] === line.name)
}

function simpleName(line: ImportLine): string {
  return line.name.slice(line.name.lastIndexOf('.') + 1)
}

/** The types among the auto-import catalog that `source` imports and uses. */
export function referencedImportTypes(source: string): Set<string> {
  const lines = importLines(source)
  const names = catalogImports(lines).map(simpleName)
  const references = new Set<string>()
  if (names.length === 0) return references

  // One alternation scans the code once for every candidate type.
  const escaped = names
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const code = `${codeOutsideImports(source, lines)}\n${javaDocReferences(source)}`
  for (const match of code.matchAll(new RegExp(`\\b(?:${escaped})\\b`, 'g'))) references.add(match[0])
  return references
}

/** `source` without some of its import lines, and without the blank line below a section that goes with them. */
function withoutImportLines(source: string, lines: readonly ImportLine[]): string {
  let updated = source
  for (const line of [...lines].reverse()) {
    const before = updated.slice(0, line.from)
    const after = updated.slice(line.to)
    const wasFirst = before === '' || /\n\r?\n$/.test(before.slice(-3))
    updated = before + (wasFirst ? after.replace(/^(?:[^\S\n]*\n)+/, '') : after)
  }
  return updated
}

/**
 * Imports of types that nothing uses.
 *
 * Only imports matching the auto-import catalog count. An import the user
 * wrote by hand can be used in ways a regex cannot see, such as nested types,
 * so leaving it alone is the safe default.
 */
function unusedImports(source: string): ImportLine[] {
  // An unclosed comment or string hides the code after it.
  if (hasUnterminatedText(source)) return []
  const referenced = referencedImportTypes(source)
  return catalogImports(importLines(source)).filter((line) => !referenced.has(simpleName(line)))
}

/**
 * Drop imports for types this editor knows how to add back.
 *
 * `isKept` protects a type that has no reference yet, such as the one whose
 * name is being typed.
 */
export function removeUnusedJavaTypeImports(
  source: string, isKept: (typeName: string) => boolean = () => false,
): string {
  return withoutImportLines(source, unusedImports(source).filter((line) => !isKept(simpleName(line))))
}

/** The change that prunes, sorts, and separates the leading import block. */
function importEdit(source: string): WhitespaceEdit | null {
  const block = importBlockRange(source)
  if (!block) return null
  const text = source.slice(block.from, block.to)
  const imports = importLines(text)
  const unusedNames = new Set(unusedImports(source).map((line) => line.name))
  const unused = imports.filter((line) => !line.static && unusedNames.has(line.name))
  // Sorting would separate a comment from the import it is about.
  const hasComments = imports.length !== block.count || withoutImportLines(text, imports).trim() !== ''
    || imports.some((line) => text.slice(line.from, line.to).includes('//'))
  const organized = hasComments
    ? withoutImportLines(text, unused).trimEnd()
    : renderImports(imports.filter((line) => !unused.includes(line)), '\n')
  const to = organized ? block.to : block.to + source.slice(block.to).search(/\S|$/)

  // Leave the imports above the first difference alone, so that a cursor there keeps its place.
  let same = 0
  while (same < organized.length && organized[same] === source[block.from + same]) same += 1
  if (block.from + same === to) return null
  return { from: block.from + same, to, insert: organized.slice(same) }
}

/**
 * Every change that Reformat makes to a Java document with `\n` line breaks,
 * in document order. A range leaves the imports alone.
 */
export function javaFormatEdits(
  source: string, tree: Tree, options: JavaFormatOptions = {},
): WhitespaceEdit[] {
  const edits = javaWhitespaceEdits(source, tree, options)
  const block = options.range ? null : importBlockRange(source)
  if (!block) return edits
  const imports = importEdit(source)
  const to = Math.max(block.to, imports?.to ?? 0)
  return [
    ...edits.filter((edit) => edit.to <= block.from),
    ...(imports ? [imports] : []),
    ...edits.filter((edit) => edit.from >= to),
  ]
}
