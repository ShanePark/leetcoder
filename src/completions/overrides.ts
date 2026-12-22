import type { Completion } from '@codemirror/autocomplete'

import type { JavaClassType, JavaMethod, JavaType, JavaTypeModel } from '../java-types'
import { restOfLine, type Apply } from './accept'
import { rowTypeText } from './members'
import { maskJavaCommentsAndLiterals } from './source'
import { insertJavaTemplate } from './template-insertion'

const OBJECT_METHODS = new Set(['toString', 'equals', 'hashCode'])
const COMMON_SUPERTYPES = new Set(['java.lang.Object', 'java.lang.Record', 'java.lang.Enum'])

/** What is written of a member in front of its name. */
interface MemberHead {
  from: number
  annotations: string
  modifiers: string
  /** Empty while no type is written. */
  type: string
}

/** The beginning of the member whose name starts at `from`, unless it cannot override anything. */
function memberHead(source: string, maskedSource: string, from: number): MemberHead | null {
  const written = /[^;{}]*$/.exec(maskedSource.slice(0, from))![0].trimStart()
  const start = from - written.length
  const [, annotations, modifiers, type] = (
    /^((?:@[\w$.]+(?:\s*\([^()]*\))?\s*)*)((?:(?:public|protected|final|synchronized|strictfp)\s+)*)(.*)$/s.exec(written)!
  )
  if (/\/[/*]/.test(source.slice(start, from)) || /\b(?:private|static|abstract|native|default)\b|@/.test(type)) return null
  const onOneLine = (text: string): string => text.trim().replace(/\s+/g, ' ')
  return {
    from: start,
    annotations: source.slice(start, start + annotations.length).trim().replace(/\n[ \t]*/g, '\n'),
    modifiers: onOneLine(modifiers),
    type: onOneLine(type),
  }
}

/** The access an overriding method needs, or null for a method that cannot be overridden. */
function neededAccess(method: JavaMethod, maskedSource: string, isPublic: (method: JavaMethod) => boolean): string | null {
  if (method.isStatic || method.isConstructor || !method.accessible) return null
  if (!method.declaration) return isPublic(method) ? 'public' : 'protected'
  const written = /[^;{}]*$/.exec(maskedSource.slice(0, method.declaration.from))![0]
  if (/\b(?:private|final)\b/.test(written)) return null
  // Interfaces leave out `public`, and `abstract` as well.
  if (/\b(?:public|default)\b/.test(written) || (method.isAbstract && !/\babstract\b/.test(written))) return 'public'
  return /\bprotected\b/.test(written) ? 'protected' : ''
}

const signature = (model: JavaTypeModel, { name, parameters }: JavaMethod): string => (
  `${name}(${parameters.map(({ type }) => model.format(type)).join()})`
)

function parameterList(method: JavaMethod, typeText: (type: JavaType) => string): string {
  return `(${method.parameters.map(({ name, type }, index) => {
    const isVarargs = method.isVarargs && index === method.parameters.length - 1
    return `${isVarargs ? typeText(type).replace(/\[\]$/, '...') : typeText(type)} ${name ?? `arg${index}`}`
  }).join(', ')})`
}

/** The method up to its body, without what `head` has of it already. */
function declarationText(
  model: JavaTypeModel, method: JavaMethod, access: string, head: MemberHead, position: number,
): string {
  const text = (type: JavaType): string => model.format(type, position)
  const typeParameters = method.typeParameters.map(({ name, bounds }) => {
    const written = bounds.map(text).filter((bound) => bound !== 'Object')
    return written.length > 0 ? `${name} extends ${written.join(' & ')}` : name
  })
  return [
    /\b(?:public|protected)\b/.test(head.modifiers) ? '' : access,
    head.modifiers,
    typeParameters.length > 0 ? `<${typeParameters.join(', ')}>` : '',
    head.type || text(method.returnType),
    method.name + parameterList(method, text),
  ].filter(Boolean).join(' ')
}

/** Writes the method over the beginning of it, on lines of its own even in a body that is on one line. */
function applyOverride(head: MemberHead, declaration: string): Apply {
  return (view, completion, _from, to) => {
    const { state } = view
    const line = state.doc.lineAt(head.from)
    const before = maskJavaCommentsAndLiterals(state.doc.toString()).slice(line.from, head.from)
    const startsLine = before.trim() === ''
    const isInBraces = before.split('{').length > before.split('}').length
    const indent = !startsLine && isInBraces ? '\t' : ''
    const lines = [
      ...head.annotations.split('\n').filter(Boolean),
      ...(/@Override\b/.test(head.annotations) ? [] : ['@Override']),
      `${declaration} {`, '\t${}', '}',
    ].map((text, index, all) => indent + (index < all.length - 2 ? text.replace(/[{}]/g, '\\$&') : text))
    const closing = /^[ \t]*(?=\})/.exec(restOfLine(state, to))
    insertJavaTemplate(
      view, completion, `${startsLine ? '' : '\n'}${lines.join('\n')}${closing ? '\n' : ''}`,
      startsLine ? head.from : line.from + before.trimEnd().length, to + (closing?.[0].length ?? 0),
    )
  }
}

/**
 * The methods that a class can still implement or override where its member is being written: first those that it
 * must have, then what every object has, then the other ones it inherits.
 */
export function overrideCompletions(model: JavaTypeModel, from: number, position: number): Completion[] {
  const { source } = model
  if (!/^[\w$]*[ \t]*(?:\r?\n|\}|$)/.test(source.slice(position))) return []
  const type = model.typeOfExpression('this', position)
  if (type?.kind !== 'class') return []
  const declared = model.visibleTypes(position)
  const own = declared.find(({ qualifiedName }) => qualifiedName === type.name)
  if (own?.kind === 'interface') return []
  const maskedSource = maskJavaCommentsAndLiterals(source)
  const head = memberHead(source, maskedSource, from)
  if (!head) return []

  const superclass = model.typeOfExpression('super', position) as JavaClassType | null
  const inherited = superclass ? model.membersOf(superclass, { position: 0 }).methods : []
  // The library's table leaves out that a class implements what its interfaces declare.
  const isLibrary = superclass !== null && !declared.some(({ qualifiedName }) => qualifiedName === superclass.name)
  const implemented = new Set(isLibrary ? inherited.map((method) => signature(model, method)) : [])
  const isEnum = model.asSuper(type, 'java.lang.Enum') !== null
  const restricted = new Set(inherited.filter(({ accessible }) => !accessible).map((method) => signature(model, method)))
  const compact = (text: string): string => text.replace(/\s+/g, '')

  return model.membersOf(type, { static: false, position }).methods.flatMap((method): Completion[] => {
    if (method.declaringType === type.name) return []
    const isCommon = COMMON_SUPERTYPES.has(method.declaringType)
    // Everything but `toString` is final in an enum.
    if (isEnum && !method.declaration ? method.name !== 'toString' : isCommon && !OBJECT_METHODS.has(method.name)) return []
    const access = neededAccess(method, maskedSource, (other) => !restricted.has(signature(model, other)))
    if (access === null || (access === 'public' && /\bprotected\b/.test(head.modifiers))) return []
    const returnType = model.format(method.returnType, position)
    if (head.type && (method.typeParameters.length > 0 || compact(head.type) !== compact(returnType))) return []
    const isRequired = method.isAbstract && !implemented.has(signature(model, method))
    return [{
      label: method.name,
      displayLabel: `${method.name}${parameterList(method, (parameter) => rowTypeText(model, parameter, position))} {…}`,
      type: 'method',
      detail: rowTypeText(model, method.returnType, position),
      // Between the keywords that begin most members and the ones that hardly any begins with.
      boost: isRequired ? 52 : isCommon ? 51 : -30,
      apply: applyOverride(head, declarationText(model, method, access, head, position)),
    }]
  })
}
