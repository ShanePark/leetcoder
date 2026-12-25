import {
  pickedCompletion,
  type Completion,
} from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'

import { JAVA_TYPE_IMPORTS, type ImportLine } from './model'
import { maskJavaCommentsAndLiterals } from './source'

export { JAVA_TYPE_IMPORTS }
export type { ImportLine }

export function importLines(source: string): ImportLine[] {
  const lines: ImportLine[] = []
  const pattern = /^[\t ]*import[\t ]+(static[\t ]+)?([\w.*]+)[\t ]*;[^\S\r\n]*(?:\/\/[^\r\n]*)?(?:\r?\n|$)/gm
  let match: RegExpExecArray | null
  while ((match = pattern.exec(source)) !== null) {
    lines.push({
      name: match[2],
      static: Boolean(match[1]),
      from: match.index,
      to: match.index + match[0].length,
    })
  }
  return lines
}

function localTypeDeclared(source: string, typeName: string): boolean {
  const escaped = typeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b(?:class|interface|enum|record)\\s+${escaped}\\b`).test(maskJavaCommentsAndLiterals(source))
}

type ImportName = Pick<ImportLine, 'name' | 'static'>

/** Import sections in file order, with a blank line between them: other packages, the JDK, static imports. */
function importSection(line: ImportName): number {
  if (line.static) return 2
  return /^javax?\./.test(line.name) ? 1 : 0
}

/** Order inside and across sections. `javax` stands before `java`. */
function compareImports(left: ImportName, right: ImportName): number {
  const isJava = (line: ImportName): number => (line.name.startsWith('java.') ? 1 : 0)
  const order = importSection(left) - importSection(right)
    || (left.static ? 0 : isJava(left) - isJava(right))
  if (order !== 0) return order
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

/** Sorted import statements without duplicates, one section per paragraph. */
export function renderImports(lines: readonly ImportName[], newline: string): string {
  const sections: string[][] = [[], [], []]
  for (const line of [...lines].sort(compareImports)) {
    const statement = `import ${line.static ? 'static ' : ''}${line.name};`
    const section = sections[importSection(line)]
    if (section.at(-1) !== statement) section.push(statement)
  }
  return sections.filter((section) => section.length > 0)
    .map((section) => section.join(newline))
    .join(newline + newline)
}

/** The import statement a file still needs for a name, null when it has one or uses the simple name otherwise. */
export function importInsertion(
  source: string, fullyQualifiedName: string, isStatic = false,
): { from: number, insert: string } | null {
  const packageName = fullyQualifiedName.slice(0, fullyQualifiedName.lastIndexOf('.'))
  const typeName = fullyQualifiedName.slice(fullyQualifiedName.lastIndexOf('.') + 1)
  const imports = importLines(source)
  if (imports.some((line) => line.static === isStatic && (line.name === fullyQualifiedName || line.name === `${packageName}.*`))) {
    return null
  }
  if (imports.some((line) => line.static === isStatic && !line.name.endsWith('.*') && line.name.split('.').at(-1) === typeName)) {
    return null
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const added: ImportName = { name: fullyQualifiedName, static: isStatic }
  const statement = `import ${isStatic ? 'static ' : ''}${fullyQualifiedName};${newline}`
  const section = imports.filter((line) => importSection(line) === importSection(added))
  const following = section.find((line) => compareImports(line, added) > 0)
  if (following) return { from: following.from, insert: statement }

  const laterSection = imports.find((line) => importSection(line) > importSection(added))
  if (section.length === 0 && laterSection) return { from: laterSection.from, insert: statement + newline }
  const previous = section.at(-1) ?? imports.at(-1)
  if (previous) {
    const endOfLine = source.slice(previous.from, previous.to).endsWith('\n') ? '' : newline
    const blankLine = section.length === 0 ? newline : ''
    return { from: previous.to, insert: endOfLine + blankLine + statement }
  }

  const header = packageEnd(source) ?? fileCommentEnd(source)
  let firstCode = header
  while (firstCode < source.length && /\s/.test(source[firstCode])) firstCode += 1
  if (header === 0) return { from: 0, insert: statement + newline }
  const separator = source.slice(header, firstCode).includes('\n') ? '' : newline
  return { from: firstCode, insert: separator + statement + newline }
}

/** Offset after the line of the package statement. */
function packageEnd(source: string): number | null {
  const match = /^[\t ]*package[\t ]+[\w.]+[\t ]*;[^\S\r\n]*(?:\r?\n|$)/m.exec(source)
  return match ? match.index + match[0].length : null
}

/**
 * Offset after a comment about the whole file, such as a licence. JavaDoc and
 * line comments right above the class are about the class instead.
 */
function fileCommentEnd(source: string): number {
  return /^\s*(?:\/\*(?!\*)[\s\S]*?\*\/|(?:\/\/[^\n]*\n)+(?=[^\S\n]*\n))/.exec(source)?.[0].length ?? 0
}

export function addJavaTypeImports(source: string, typeNames: Iterable<string>): string {
  const imports = [...new Set(typeNames)]
    .map((typeName) => ({ typeName, fullyQualifiedName: JAVA_TYPE_IMPORTS[typeName] }))
    .filter((candidate): candidate is { typeName: string; fullyQualifiedName: string } => Boolean(candidate.fullyQualifiedName))

  let updated = source
  for (const { typeName, fullyQualifiedName } of imports) {
    if (localTypeDeclared(updated, typeName)) continue
    const insertion = importInsertion(updated, fullyQualifiedName)
    if (!insertion) continue
    updated = `${updated.slice(0, insertion.from)}${insertion.insert}${updated.slice(insertion.from)}`
  }
  return updated
}

export function applyJavaType(fullyQualifiedName: string): Completion['apply'] {
  return applyJavaTypeText(fullyQualifiedName)
}

/**
 * Insert `text` (the completion label by default), importing the type when it
 * has a known package, and leave the cursor `cursorOffset` characters in.
 */
export function applyJavaTypeText(
  fullyQualifiedName: string | undefined,
  text?: string,
  cursorOffset?: number,
): Completion['apply'] {
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    const source = view.state.doc.toString()
    const insert = text ?? completion.label
    const typeName = fullyQualifiedName?.slice(fullyQualifiedName.lastIndexOf('.') + 1)
    const maskedSelection = maskJavaCommentsAndLiterals(source).slice(from, to)
    const selectionIsCode = maskedSelection === source.slice(from, to)
    const insertion = fullyQualifiedName && typeName && selectionIsCode && !localTypeDeclared(source, typeName)
      ? importInsertion(source, fullyQualifiedName)
      : null
    const changes = insertion
      ? [{ from: insertion.from, insert: insertion.insert }, { from, to, insert }]
      : [{ from, to, insert }]
    const importOffset = insertion && insertion.from <= from ? insertion.insert.length : 0
    view.dispatch({
      changes,
      selection: { anchor: from + (cursorOffset ?? insert.length) + importOffset },
      annotations: pickedCompletion.of(completion),
      scrollIntoView: true,
      userEvent: 'input.complete',
    })
  }
}
