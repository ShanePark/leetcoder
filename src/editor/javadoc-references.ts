import { erasure, simpleTypeName, type JavaType, type JavaTypeModel } from '../java-types'
import type { JavaNameRange, JavaSymbol } from './java-symbols'

const REFERENCE = /(?:\{@(?:link|linkplain|value)|@(?:see|throws|exception))\s+([\w$.]*)(?:#([\w$]+)(?:\(([^)]*)\))?)?/g
const DOCUMENTS_TYPE = /^\s*(?:@\w+(?:\([^)]*\))?\s+|[a-z-]+\s+)*(?:class|interface|enum|record)\s/

/** Whether the name in `range` within a comment is a JavaDoc reference to `symbol`. */
export function javadocNames(model: JavaTypeModel, comment: JavaNameRange, range: JavaNameRange, symbol: JavaSymbol): boolean {
  const { source } = model
  const text = source.slice(comment.from, comment.to)
  if (!text.startsWith('/**') || !symbol.declaration) return false
  if (/@param\s+<?$/.test(source.slice(comment.from, range.from))) return isDocumentedParameter(source, comment, symbol)
  for (const match of text.matchAll(REFERENCE)) {
    const [whole, path, member, parameters] = match
    const typeFrom = comment.from + match.index + /^\{?@\w+\s+/.exec(whole)![0].length
    const memberFrom = typeFrom + path.length + 1
    if (typeFrom <= range.from && range.to <= typeFrom + path.length) {
      return symbol.kind === 'type' && symbol.type.qualifiedName === className(model, source.slice(typeFrom, range.to), comment.from)
    }
    if (member && memberFrom === range.from) return isReferencedMember(model, comment, path, parameters ?? null, symbol)
  }
  return false
}

function className(model: JavaTypeModel, path: string, position: number): string | null {
  const type = model.resolveType(path, position)
  return type?.kind === 'class' ? type.name : null
}

/** A comment documents the parameters of the declaration that follows it. */
function isDocumentedParameter(source: string, comment: JavaNameRange, symbol: JavaSymbol): boolean {
  const isParameter = symbol.kind === 'variable'
    ? symbol.variable.kind === 'parameter' || symbol.variable.kind === 'recordComponent'
    : symbol.kind === 'type' && symbol.type.kind === 'typeParameter'
  const { from } = symbol.declaration!
  const between = source.slice(comment.to, from).replace(/@[\w.]+\s*\([^)]*\)/g, '')
  return isParameter && comment.to <= from && !/[{};]/.test(between)
}

function isReferencedMember(
  model: JavaTypeModel, comment: JavaNameRange, path: string, parameters: string | null, symbol: JavaSymbol,
): boolean {
  if (symbol.kind !== 'method' && symbol.kind !== 'variable') return false
  const { source } = model
  // The comment of a class stands outside it, but speaks about its members.
  const position = DOCUMENTS_TYPE.test(source.slice(comment.to, comment.to + 500))
    ? source.indexOf('{', comment.to) + 1 : comment.from
  const owner = path ? className(model, path, position) : null
  if (path && !owner) return false
  const members = owner ? model.membersOf({ kind: 'class', name: owner, args: [] }) : null
  const isSymbol = (member: { declaration: JavaNameRange | null } | undefined): boolean => member?.declaration?.from === symbol.declaration!.from
  const field = parameters === null
    ? (members?.fields ?? model.visibleVariables(position)).find(({ name, declaringType }) => name === symbol.name && declaringType !== null)
    : undefined
  if (symbol.kind === 'variable' || field) return isSymbol(field)
  const types = parameters?.trim() ? parameters.split(/,(?![^<]*>)/).map((parameter) => (
    model.resolveType(parameter.trim().replace(/\s+[\w$]+$/, '').replace('...', '[]'), position)
  )) : []
  const overloads = (members?.methods ?? model.methodsVisibleAt(position)).filter((method) => method.name === symbol.name
    && (parameters === null || (method.parameters.length === types.length
      && method.parameters.every(({ type }, index) => isSameErasure(type, types[index])))))
  // Without parameters the reference means the overload that is declared first.
  return isSymbol([...overloads].sort((left, right) => (left.declaration?.from ?? 0) - (right.declaration?.from ?? 0))[0])
}

function isSameErasure(left: JavaType, right: JavaType | null): boolean {
  return right !== null && simpleTypeName(erasure(left)) === simpleTypeName(erasure(right))
}
