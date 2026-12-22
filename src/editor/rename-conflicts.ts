import { ensureSyntaxTree } from '@codemirror/language'
import type { ChangeSet, EditorState } from '@codemirror/state'
import { erasure, sameType, type JavaMethod, type JavaTypeModel, type JavaVariable } from '../java-types'
import { JavaSymbols, isSameSymbol, javaNameAt, type JavaNamedPlace, type JavaNameRange, type JavaSymbol } from './java-symbols'
import { javaTypeNameProblem } from './rename-names'

export interface JavaRenameCheck {
  /** Why the new name would break the program or change what it does, or null. */
  problem: string | null
  /** Java does not allow the name at all, so the user cannot insist on it. */
  isInvalidName?: boolean
  /** Qualifiers for fields that a variable hides now, as changes to the renamed document. */
  qualifiers: { from: number, insert: string }[]
}

/** A place that has the new name after the rename, and where it is then. */
interface RenamedPlace extends JavaNamedPlace {
  readonly now: JavaNameRange
  readonly hadName: boolean
}

function symbolsOf(state: EditorState): JavaSymbols | null {
  const tree = ensureSyntaxTree(state, state.doc.length, 1000)
  return tree && new JavaSymbols(state, tree)
}

function isDeclaration({ range, symbol }: JavaNamedPlace): boolean {
  return symbol?.declaration?.from === range.from
}

/** What has to stand before a field's name at `position` where a variable hides it. */
function fieldQualifier(model: JavaTypeModel, field: JavaVariable, position: number): string | null {
  const { name, declaringType, isStatic } = field
  if (!declaringType || /\.\s*$/.test(model.source.slice(0, position))) return null
  if (isStatic) {
    const className = declaringType.slice(declaringType.lastIndexOf('.') + 1)
    const type = model.resolveType(className, position)
    return type?.kind === 'class' && type.name === declaringType ? className : null
  }
  const instances = ['this', ...model.visibleTypes(position).map((type) => `${type.name}.this`)]
  return instances.find((instance) => {
    const type = model.typeOfExpression(instance, position)
    return type && model.membersOf(type, { position }).fields
      .some((other) => other.name === name && other.declaringType === declaringType)
  }) ?? null
}

function hasSameParameters(left: JavaMethod, right: JavaMethod): boolean {
  return left.parameters.length === right.parameters.length
    && left.parameters.every(({ type }, index) => sameType(erasure(type), erasure(right.parameters[index].type)))
}

/** Whether Java forbids two declarations to have the same name. */
function excludeEachOther(symbols: JavaSymbols, left: JavaSymbol, right: JavaSymbol): boolean {
  if (left.kind === 'method' && right.kind === 'method') {
    return left.method.declaringType === right.method.declaringType && hasSameParameters(left.method, right.method)
  }
  if (left.kind === 'type' && right.kind === 'type') {
    if (left.type.kind !== 'class' || right.type.kind !== 'class') return false
    const [outer, inner] = [left.type.qualifiedName, right.type.qualifiedName].sort((a, b) => a.length - b.length)
    const parent = (name: string): string => name.slice(0, name.lastIndexOf('.') + 1)
    return parent(outer) === parent(inner) || inner.startsWith(`${outer}.`)
  }
  if (left.kind !== 'variable' || right.kind !== 'variable') return false
  const [one, other] = [left.variable, right.variable]
  if (one.declaringType || other.declaringType) return one.declaringType === other.declaringType
  // How far a pattern variable reaches depends on the condition around it.
  if (one.kind === 'pattern' || other.kind === 'pattern' || !one.scope || !other.scope) return false
  return one.scope.from < other.scope.to && other.scope.from < one.scope.to
    && symbols.classBodyAt(one.scope.from) === symbols.classBodyAt(other.scope.from)
}

/**
 * Compare what every name stands for before and after a rename. `changes` lead
 * from `before` to `after`, where `newName` has replaced `oldName`.
 */
export function checkJavaRename(
  before: EditorState, after: EditorState, changes: ChangeSet, oldName: string, newName: string,
): JavaRenameCheck {
  if (oldName === newName) return { problem: null, qualifiers: [] }
  const old = symbolsOf(before)
  const renamed = symbolsOf(after)
  if (!old || !renamed) return { problem: 'Could not parse the Java source safely.', qualifiers: [] }

  const position = (from: number): number => changes.mapPos(from, -1)
  const line = ({ now }: RenamedPlace): number => after.doc.lineAt(now.from).number
  const places = [oldName, newName].flatMap((name) => old.places(name).flatMap((place): RenamedPlace[] => {
    const now = javaNameAt(after, position(place.range.from))
    return now && after.sliceDoc(now.from, now.to) === newName ? [{ ...place, now, hadName: name === newName }] : []
  }))
  const declarations = places.filter(isDeclaration)
  const report = (problem: string): JavaRenameCheck => ({ problem, qualifiers: [] })
  if (declarations.some(({ hadName, symbol }) => !hadName && symbol?.kind === 'type')) {
    const problem = javaTypeNameProblem(newName)
    if (problem) return { ...report(problem), isInvalidName: true }
  }

  for (const ours of declarations.filter(({ hadName }) => !hadName)) {
    const other = declarations.find(({ hadName, symbol }) => hadName && excludeEachOther(old, ours.symbol!, symbol!))
    if (other) return report(`'${newName}' is already declared in line ${line(other)}.`)
  }

  for (const place of declarations) {
    const now = place.symbol?.kind === 'method' ? renamed.resolve(place.now) : null
    if (place.symbol?.kind !== 'method' || now?.kind !== 'method') continue
    const known = old.model.superMethods(place.symbol.method)
    const added = renamed.model.superMethods(now.method).find((method) => !known.some((other) => (
      method.declaration ? other.declaration && position(other.declaration.from) === method.declaration.from
        : !other.declaration && other.declaringType === method.declaringType
    )))
    if (added) {
      const owner = added.declaringType.slice(added.declaringType.lastIndexOf('.') + 1)
      return report(`'${newName}' in line ${line(place)} would override a method of ${owner}.`)
    }
  }

  const renamedFrom = new Set(declarations.filter(({ hadName }) => !hadName).map(({ now }) => now.from))
  const changedMeaning = (symbols: JavaSymbols, moved: (from: number) => number): RenamedPlace[] => {
    return places.filter(({ symbol, now }) => {
      const current = symbols.resolve({ from: moved(now.from), to: moved(now.from) + newName.length })
      const declaration = current?.declaration?.from
      // A name without a known meaning must not become a use of what is renamed.
      if (!symbol) return declaration !== undefined && [...renamedFrom].some((from) => moved(from) === declaration)
      return symbol.declaration
        ? current?.kind !== symbol.kind || declaration !== moved(position(symbol.declaration.from))
        : !isSameSymbol(symbol, current)
    })
  }
  let changed = changedMeaning(renamed, (from) => from)
  const qualifiers = changed.flatMap(({ range, symbol, now }) => {
    const qualifier = symbol?.kind === 'variable' ? fieldQualifier(old.model, symbol.variable, range.from) : null
    return qualifier ? [{ from: now.from, insert: `${qualifier}.` }] : []
  }).sort((left, right) => left.from - right.from)
  if (qualifiers.length > 0) {
    const qualified = after.update({ changes: qualifiers, filter: false })
    const symbols = symbolsOf(qualified.state)
    if (symbols) changed = changedMeaning(symbols, (from) => qualified.changes.mapPos(from, 1))
  }
  return {
    problem: changed.length > 0 ? `'${newName}' in line ${line(changed[0])} would stand for something else.` : null,
    qualifiers,
  }
}
