import type { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { JavaMethod, JavaTypeModel, JavaTypeName, JavaVariable } from '../java-types'
import { javadocNames } from './javadoc-references'
import { javaTypeModel } from './type-model'

export interface JavaNameRange {
  from: number
  to: number
}

type JavaTree = ReturnType<typeof syntaxTree>

/** What a name stands for. */
export type JavaSymbol = {
  readonly name: string
  /** The name where it is declared; null for a declaration outside this file. */
  readonly declaration: JavaNameRange | null
} & (
  | { readonly kind: 'variable'; readonly variable: JavaVariable }
  | { readonly kind: 'method'; readonly method: JavaMethod }
  | { readonly kind: 'type'; readonly type: JavaTypeName }
  | { readonly kind: 'label' }
)

/** A place in the file that has the name of a symbol, and what it stands for there. */
export interface JavaNamedPlace {
  readonly range: JavaNameRange
  readonly symbol: JavaSymbol | null
}

const NAME_CHARACTERS = '\\w$\\u00a1-\\uffff'
const NAME_CHARACTER = new RegExp(`[${NAME_CHARACTERS}]`)
const CLASS_BODIES = ['ClassBody', 'InterfaceBody', 'EnumBody']
const NOT_CODE = ['BlockComment', 'LineComment', 'StringLiteral', 'TextBlock', 'CharacterLiteral']

/** The word that `position` is in or next to. */
export function javaNameAt(state: EditorState, position: number): JavaNameRange | null {
  const { from: start, text } = state.doc.lineAt(position)
  let from = position - start
  let to = from
  while (from > 0 && NAME_CHARACTER.test(text[from - 1])) from -= 1
  while (to < text.length && NAME_CHARACTER.test(text[to])) to += 1
  return from === to || /\d/.test(text[from]) ? null : { from: start + from, to: start + to }
}

function isSameRange(left: JavaNameRange | null, right: JavaNameRange | null): boolean {
  return left !== null && left.from === right?.from && left.to === right.to
}

/** Tells declarations outside the file apart. */
function libraryKey(symbol: JavaSymbol): string {
  if (symbol.kind === 'variable') return `${symbol.variable.declaringType}.${symbol.name}`
  if (symbol.kind === 'method') return `${symbol.method.declaringType}.${symbol.name}(${symbol.method.parameters.length})`
  return symbol.kind === 'type' ? symbol.type.qualifiedName : ''
}

export function isSameSymbol(left: JavaSymbol | null, right: JavaSymbol | null): boolean {
  if (!left || !right || left.kind !== right.kind) return false
  if (left.declaration || right.declaration) return isSameRange(left.declaration, right.declaration)
  return libraryKey(left) === libraryKey(right)
}

/** Resolves the names in one version of a document. */
export class JavaSymbols {
  readonly model: JavaTypeModel
  private readonly source: string

  /** Without a complete `tree`, names in the rest of the file may be missed. */
  constructor(private readonly state: EditorState, private readonly tree: JavaTree) {
    this.model = javaTypeModel(state)
    this.source = this.model.source
  }

  // --- single names ----------------------------------------------------------

  /**
   * What the name in `range` stands for, or null when it is no name, its
   * declaration is not known, or it is in a comment or an import.
   */
  resolve(range: JavaNameRange): JavaSymbol | null {
    const { model } = this
    const name = this.source.slice(range.from, range.to)
    const variable = model.variableOf(range)
    if (variable) return { kind: 'variable', name, declaration: variable.declaration, variable }
    const type = model.typeNameOf(range) ?? this.annotationType(range, name)
    if (type) return { kind: 'type', name, declaration: type.declaration, type }
    const method = this.isElementName(range) ? this.annotationElement(range, name) : this.method(range, name)
    if (method) {
      const component = this.recordComponent(method)
      return component ? { kind: 'variable', name, declaration: component.declaration, variable: component }
        : { kind: 'method', name, declaration: method.declaration, method }
    }
    const label = this.labelDeclaration(range, name)
    return label && { kind: 'label', name, declaration: label }
  }

  private method(range: JavaNameRange, name: string): JavaMethod | null {
    const { model } = this
    let method = model.methodOf(range)
    if (!method) {
      // While its arguments do not fit, a call still means the only method there is.
      const open = /^\s*\(/.exec(this.source.slice(range.to, range.to + 80))
      const call = open && model.callAt(range.to + open[0].length)
      if (call && call.name === name && call.argumentList.from === range.to + open[0].length - 1 && call.candidates.length === 1) {
        method = call.candidates[0]
      }
    }
    return method && !method.isConstructor ? method : null
  }

  /** The component that an accessor of a record reads. */
  private recordComponent(method: JavaMethod): JavaVariable | null {
    if (method.parameters.length > 0 || !/\brecord\b/.test(this.source)) return null
    const { fields } = this.model.membersOf({ kind: 'class', name: method.declaringType, args: [] })
    return fields.find((field) => field.name === method.name && field.kind === 'recordComponent') ?? null
  }

  private annotationType(range: JavaNameRange, name: string): JavaTypeName | null {
    if (!/@\s*$/.test(this.source.slice(Math.max(0, range.from - 20), range.from))) return null
    const type = this.model.resolveType(name, range.from)
    return type?.kind === 'class'
      ? { kind: 'class', qualifiedName: type.name, declaration: this.classDeclaration(type.name, range.from) }
      : null
  }

  /** Whether the name is what an argument of an annotation sets. */
  private isElementName(range: JavaNameRange): boolean {
    const { parent } = this.tree.resolveInner(range.from, 1)
    return parent?.name === 'ElementValuePair' && parent.from === range.from
  }

  private annotationElement(range: JavaNameRange, name: string): JavaMethod | null {
    let annotation = this.tree.resolveInner(range.from, 1).parent
    while (annotation && annotation.name !== 'Annotation') annotation = annotation.parent
    const typeName = annotation?.getChild('Identifier') ?? annotation?.getChild('ScopedIdentifier')
    const type = typeName ? this.model.resolveType(this.source.slice(typeName.from, typeName.to), range.from) : null
    return type ? this.model.membersOf(type).methods.find((method) => method.name === name) ?? null : null
  }

  private classDeclaration(qualifiedName: string, position: number): JavaNameRange | null {
    return this.model.visibleTypes(position).find((type) => type.qualifiedName === qualifiedName)?.declaration ?? null
  }

  private labelDeclaration(range: JavaNameRange, name: string): JavaNameRange | null {
    const label = this.tree.resolveInner(range.from, 1)
    if (label.name !== 'Label' || label.from !== range.from) return null
    for (let node = label.parent; node && node.name !== 'LambdaExpression' && !node.name.endsWith('Body'); node = node.parent) {
      const declared = node.name === 'LabeledStatement' ? node.firstChild : null
      if (declared && this.source.slice(declared.from, declared.to) === name) return { from: declared.from, to: declared.to }
    }
    return null
  }

  /** What the name in `range` stands for, also in JavaDoc and imports. */
  symbolAt(range: JavaNameRange): JavaSymbol | null {
    const symbol = this.resolve(range)
    if (symbol) return symbol
    if (!this.isInText(range.from) && this.importedPath(range) === null) return null
    const name = this.source.slice(range.from, range.to)
    return this.places(name).find((place) => place.symbol && this.mentions(range, place.symbol))?.symbol ?? null
  }

  /** Where the class body around `position` starts, or -1 outside of one. */
  classBodyAt(position: number): number {
    let node: ReturnType<JavaTree['resolveInner']> | null = this.tree.resolveInner(position, 1)
    while (node && !CLASS_BODIES.includes(node.name)) node = node.parent
    return node?.from ?? -1
  }

  /** Whether `position` is in a comment or a literal. */
  isInText(position: number): boolean {
    return NOT_CODE.includes(this.tree.resolveInner(position, 1).name)
  }

  /**
   * Whether the name in `range` is declared as the body of a statement like
   * `if (x)`. Java has no such declaration: the statement is still being typed
   * and hides the name from the lines below.
   */
  isStatementBody(range: JavaNameRange): boolean {
    const name = this.tree.resolveInner(range.from, 1)
    if (name.name !== 'Definition') return false
    const declaration = name.parent?.name === 'VariableDeclarator' ? name.parent.parent : name.parent
    return Boolean(declaration?.name.endsWith('Declaration') && declaration.parent?.name.endsWith('Statement'))
  }

  // --- all places ------------------------------------------------------------

  /** Every place with this name, in the order of the file. */
  places(name: string): JavaNamedPlace[] {
    const word = new RegExp(`(?<![${NAME_CHARACTERS}])${name.replace(/\$/g, '\\$&')}(?![${NAME_CHARACTERS}])`, 'g')
    return Array.from(this.source.matchAll(word), ({ index }) => {
      const range = { from: index, to: index + name.length }
      return { range, symbol: this.resolve(range) }
    })
  }

  /** The symbol itself and, for a method, the ones in this file that it overrides or that override it. */
  family(symbol: JavaSymbol, places: readonly JavaNamedPlace[]): JavaSymbol[] {
    if (symbol.kind !== 'method') return [symbol]
    const family = [symbol as JavaSymbol]
    const declared = places.flatMap((place) => (
      place.symbol?.kind === 'method' && isSameRange(place.symbol.declaration, place.range) ? [place.symbol] : []
    ))
    const related = declared.map((method) => {
      const above = this.model.superMethods(method.method)
      return [method, ...declared.filter((other) => above.some(({ declaration }) => isSameRange(declaration, other.declaration)))]
    })
    for (let size = 0; size < family.length;) {
      size = family.length
      for (const group of related) {
        if (!group.some((member) => family.some((known) => isSameSymbol(known, member)))) continue
        family.push(...group.filter((member) => !family.some((known) => isSameSymbol(known, member))))
      }
    }
    return family
  }

  /** The places that name one of `family`, including references in JavaDoc and imports. */
  occurrences(family: readonly JavaSymbol[], places: readonly JavaNamedPlace[]): JavaNameRange[] {
    return places.filter(({ range, symbol }) => symbol
      ? family.some((member) => isSameSymbol(member, symbol))
      : family.some((member) => this.mentions(range, member))).map(({ range }) => range)
  }

  /** Whether a name outside the code, in JavaDoc or an import, means `symbol`. */
  private mentions(range: JavaNameRange, symbol: JavaSymbol): boolean {
    const node = this.tree.resolveInner(range.from, 1)
    if (node.name === 'BlockComment') return javadocNames(this.model, node, range, symbol)
    const path = this.importedPath(range)
    if (path === null) return false
    if (symbol.kind === 'type') return symbol.type.kind === 'class' && path === symbol.type.qualifiedName
    const owner = symbol.kind === 'variable' ? symbol.variable.declaringType : symbol.kind === 'method' ? symbol.method.declaringType : null
    return owner !== null && path === `${owner}.${symbol.name}`
  }

  /** The qualified name that an import has up to the end of `range`; empty in a package declaration. */
  private importedPath(range: JavaNameRange): string | null {
    for (let node = this.tree.resolveInner(range.from, 1).parent; node; node = node.parent) {
      if (node.name === 'PackageDeclaration') return ''
      if (node.name === 'ImportDeclaration') {
        return this.source.slice(node.from, range.to).replace(/^import\s+(?:static\s+)?/, '').replace(/\s+/g, '')
      }
    }
    return null
  }

  /** Whether it is not certain that a place means one of `family`, or that it does not. */
  isUnclear({ range, symbol: found }: JavaNamedPlace, family: readonly JavaSymbol[]): boolean {
    if (found) return family.some((symbol) => isSameSymbol(symbol, found)) && this.mayBeInherited(range, found)
    if (this.isInText(range.from) || this.isElementName(range) || this.importedPath(range) !== null) return false
    const before = this.source.slice(0, range.from).trimEnd()
    const isCreated = /\bnew\s+(?:[\w$]+\s*\.\s*)*$/.test(this.source.slice(Math.max(0, range.from - 200), range.from))
    const isCalled = !isCreated && (before.endsWith('::') || /^\s*\(/.test(this.source.slice(range.to)))
    return family.some((symbol) => {
      const isMethod = symbol.kind === 'method' || (symbol.kind === 'variable' && symbol.variable.kind === 'recordComponent')
      if (symbol.kind === 'label' || (isCalled ? !isMethod : symbol.kind === 'method')) return false
      if (before.endsWith('.') || before.endsWith('::')) {
        const isMember = symbol.kind !== 'variable' || symbol.variable.declaringType !== null
        return isMember && this.model.receiverBefore(range.to) === null
      }
      return this.isVisible(symbol, range.from)
    })
  }

  /** Whether a class around the use has a superclass that is not known and could declare the name. */
  private mayBeInherited(range: JavaNameRange, { kind, name, declaration }: JavaSymbol): boolean {
    if ((kind !== 'variable' && kind !== 'method') || !declaration) return false
    if (/\.\s*$/.test(this.source.slice(Math.max(0, range.from - 200), range.from))) return false
    const declaringBody = this.classBodyAt(declaration.from)
    return declaringBody !== this.classBodyAt(range.from)
      && this.model.mayInheritUnknown(range.from, name) && !this.model.mayInheritUnknown(declaringBody + 1, name)
  }

  private isVisible(symbol: JavaSymbol, position: number): boolean {
    const { model } = this
    const isDeclaredHere = (other: { readonly declaration: JavaNameRange | null }): boolean => (
      isSameRange(other.declaration, symbol.declaration)
    )
    if (symbol.kind === 'method') return model.methodsVisibleAt(position).some(isDeclaredHere)
    if (symbol.kind === 'variable') return model.visibleVariables(position).some(isDeclaredHere)
    return model.resolveType(symbol.name, position) !== null
  }
}
