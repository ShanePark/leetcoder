import type { JavaCall, JavaMembers, JavaMethod, JavaRange, JavaReceiver, JavaTypeName, JavaVariable, JavaVisibleType } from './api'
import { Attribution } from './attribution'
import type { ClassTableOptions } from './classes'
import { Descriptions, rangeOf } from './descriptions'
import { expectedType } from './expected'
import { TypeNames } from './names'
import { parseJava, parseJavaExpression, parseJavaType } from './parser'
import { Positions } from './positions'
import { solved } from './relations'
import { Symbols } from './symbols'
import { isExpression, type CallNode, type ExpressionNode, type JavaNode, type NewNode, type TypeNode } from './syntax'
import { PLACEHOLDER, TOKEN_KEYWORD, TOKEN_NAME, TOKEN_OPERATOR, type JavaTokens } from './tokens'
import { isComplete, withoutCaptures, type JavaType } from './types'
import { Visibility } from './visibility'

export type JavaTypeModelOptions = ClassTableOptions

/** Answers type questions about one version of a source file. */
export class JavaTypeModel {
  private readonly attribution: Attribution
  private readonly names: TypeNames
  private readonly tokens: JavaTokens
  private readonly positions: Positions
  private readonly descriptions: Descriptions
  private readonly symbols: Symbols
  private readonly visibility: Visibility
  private hasMetNames = false
  private probed: { position: number; model: JavaTypeModel } | null = null
  private readonly options: JavaTypeModelOptions

  constructor(readonly source: string, options: JavaTypeModelOptions = {}) {
    // Models of other texts read the library again, which an iterator such as `map.values()` allows only once.
    this.options = { ...options, library: [...options.library ?? []] }
    const { unit, tokens } = parseJava(source)
    this.tokens = tokens
    this.attribution = new Attribution(unit, this.options)
    this.names = new TypeNames(this.attribution.classes)
    this.positions = new Positions(source, tokens, unit)
    this.descriptions = new Descriptions(this.attribution)
    this.symbols = new Symbols(this.attribution, this.positions, this.descriptions)
    this.visibility = new Visibility(this.attribution, this.positions, this.descriptions)
  }

  // --- expressions -----------------------------------------------------------

  /** The type of an expression, or null when it is unknown or the range is not a value. */
  typeOf(node: JavaRange): JavaType | null {
    const expression = this.positions.expressionAt(node.from, node.to)
    if (expression) return this.typeOfNode(expression)
    return this.typeOfText(node.from, node.to)
  }

  /** The type of a selection, which may cover only some of the operands of a longer expression. */
  typeAt(from: number, to: number): JavaType | null {
    const text = this.source.slice(from, to)
    const start = from + text.length - text.trimStart().length
    return this.typeOf({ from: start, to: Math.max(start, from + text.trimEnd().length) })
  }

  private typeOfText(from: number, to: number): JavaType | null {
    // Text that starts or ends inside a token is not an expression of this file.
    const { tokens } = this
    const first = this.positions.tokenAfter(from)
    const last = this.positions.tokenBefore(to)
    if (first > last || tokens.from[first] !== from || tokens.to[last] !== to || first === last) return null
    return this.typeOfExpression(this.source.slice(from, to), from)
  }

  private typeOfNode(node: ExpressionNode): JavaType | null {
    return this.attribution.presentable(this.attribution.typeOf(node), node)
  }

  /** The type that expression text would have at `position`. */
  typeOfExpression(text: string, position: number): JavaType | null {
    const node = this.detached(text, position)
    return node && this.typeOfNode(node)
  }

  private detached(text: string, position: number): ExpressionNode | null {
    const node = parseJavaExpression(text)
    if (!node) return null
    node.parent = this.positions.nodeAt(position)
    this.attribution.hosts.set(node, position)
    return node
  }

  /** The type the code around `position` asks for, or null when it asks for nothing in particular. */
  expectedTypeAt(position: number): JavaType | null {
    const index = this.positions.tokenBefore(position, true)
    if (index >= 0 && this.positions.isInsideToken(index, position)) return null
    const isTyped = index >= 0 && this.tokens.to[index] >= position && this.tokens.kind[index] === TOKEN_NAME
    if (!isTyped) return this.positions.isInComment(position) ? null : this.probe(position).expectedTypeAt(position + PLACEHOLDER.length)
    let node = this.positions.nodeAt(position)
    if (node.kind === 'Type') node = node.parent
    if (!isExpression(node)) return null
    return this.expectedTypeOfNode(node)
  }

  /** The type the place of an expression asks for, whatever the expression itself is. */
  expectedTypeOf(node: JavaRange): JavaType | null {
    const expression = this.positions.expressionAt(node.from, node.to)
    return expression && this.expectedTypeOfNode(expression)
  }

  private expectedTypeOfNode(node: ExpressionNode): JavaType | null {
    return this.attribution.presentable(expectedType(this.attribution, node), node)
  }

  // --- completion ------------------------------------------------------------

  /** What stands before the dot at `position`, which may be right after it or in the name being typed. */
  receiverBefore(position: number): JavaReceiver | null {
    const { tokens } = this
    if (this.positions.isInComment(position)) return null
    let index = this.positions.tokenBefore(position, true)
    if (index < 0 || this.positions.isInsideToken(index, position)) return null
    const isNamed = tokens.to[index] >= position && (tokens.kind[index] === TOKEN_NAME || tokens.kind[index] === TOKEN_KEYWORD)
    const nameFrom = isNamed ? tokens.from[index] : position
    if (isNamed) index -= 1
    if (index < 0 || tokens.kind[index] !== TOKEN_OPERATOR || (tokens.text[index] !== '.' && tokens.text[index] !== '::')) return null
    // What follows the dot must not be taken for the member's name.
    if (!isNamed || tokens.kind[index + 1] === TOKEN_KEYWORD) {
      const inserted = isNamed ? this.probe(nameFrom) : this.probe(position)
      const receiver = inserted.receiverBefore(nameFrom + PLACEHOLDER.length)
      return receiver && { ...receiver, nameFrom }
    }
    return this.receiverOfName(nameFrom)
  }

  private receiverOfName(nameFrom: number): JavaReceiver | null {
    const { attribution } = this
    let target: ExpressionNode | null = null
    for (let node: JavaNode | null = this.positions.nodeAt(nameFrom, true); node; node = node.parent) {
      if (node.kind === 'Type') return this.receiverOfType(node, nameFrom)
      if ((node.kind === 'Select' || node.kind === 'Call') && node.nameFrom === nameFrom) target = node.target
      else if (node.kind === 'MethodRef' && node.nameFrom === nameFrom) {
        if (node.target.kind === 'Type') return this.receiverOfType(node.target, nameFrom)
        target = node.target
      } else if (node.from < nameFrom && !target) continue
      break
    }
    if (!target) return null
    attribution.ensureAttributed(target)
    const qualifier = attribution.qualifier(target)
    if (!qualifier || qualifier.kind === 'package') return null
    const type = attribution.withoutForeignVariables(withoutCaptures(solved(qualifier.type)), target)
    if (type.kind === 'unknown' || type.kind === 'void' || type.kind === 'null') return null
    return { type, isStatic: qualifier.kind === 'type', isSuper: target.kind === 'Super', range: rangeOf(target), nameFrom }
  }

  /** `Map.Ent|` where a type is being written. */
  private receiverOfType(node: TypeNode, nameFrom: number): JavaReceiver | null {
    const index = node.segments.findIndex((segment) => segment.from === nameFrom)
    if (index === 0) return null
    const segments = index < 0 ? node.segments : node.segments.slice(0, index)
    const type = this.attribution.classes.resolveQualified(segments.map((segment) => segment.name), node)
    return type && { type, isStatic: true, isSuper: false, range: { from: node.from, to: segments.at(-1)!.to }, nameFrom }
  }

  /**
   * Members of a type with its type arguments filled in. `static` keeps only
   * static or only instance members; `position` decides about protected ones.
   */
  membersOf(type: JavaType, options: { static?: boolean; position?: number } = {}): JavaMembers {
    return this.visibility.membersOf(type, options)
  }

  /** Variables that can be named at `position`, the innermost first and shadowed ones left out. */
  visibleVariables(position: number): JavaVariable[] {
    return this.visibility.variables(position)
  }

  /** Methods that can be called at `position` without a receiver, those of the innermost class first. */
  methodsVisibleAt(position: number): JavaMethod[] {
    return this.visibility.methods(position)
  }

  /** Classes of this file that a simple name can mean at `position`, the innermost first. */
  visibleTypes(position: number): JavaVisibleType[] {
    return this.visibility.types(position)
  }

  /**
   * Whether a method or variable `name` that nothing here declares may still exist at `position`, inherited from or
   * statically imported from a class whose members are not known.
   */
  mayInheritUnknown(position: number, name: string): boolean {
    return this.visibility.mayInheritUnknown(position, name)
  }

  /** The innermost call whose argument list contains `position`. */
  callAt(position: number): JavaCall | null {
    const { attribution, tokens } = this
    const index = this.positions.tokenBefore(position, true)
    const start = index < 0 ? position : Math.min(position, tokens.to[index])
    for (let node: JavaNode | null = this.positions.nodeAt(start); node && node.kind !== 'Block' && node.kind !== 'Class'; node = node.parent) {
      if ((node.kind !== 'Call' && node.kind !== 'New') || node.argsTo === node.argsFrom || position <= node.argsFrom) continue
      if (position >= node.argsTo && this.isClosed(node)) continue
      attribution.ensureAttributed(node)
      const call = attribution.records.call(node)
      let argumentIndex = 0
      let depth = 0
      for (let index = this.positions.tokenAfter(node.argsFrom + 1); tokens.kind[index] !== 0 && tokens.to[index] <= position; index += 1) {
        if (tokens.kind[index] !== TOKEN_OPERATOR) continue
        const text = tokens.text[index]
        if (text === '(' || text === '[' || text === '{') depth += 1
        else if (text === ')' || text === ']' || text === '}') depth -= 1
        else if (text === ',' && depth === 0 && !this.isInTypeArguments(node, tokens.from[index])) argumentIndex += 1
      }
      return {
        name: node.kind === 'Call' ? node.name : node.type.segments.map((segment) => segment.name).join('.'),
        argumentList: { from: node.argsFrom, to: node.argsTo },
        argumentIndex,
        candidates: (call?.candidates ?? []).map((callable) => this.descriptions.method(callable, true)),
        selected: call?.likely ? this.descriptions.method(call.likely, true) : null,
      }
    }
    return null
  }

  private isClosed(node: CallNode | NewNode): boolean {
    let depth = 0
    for (let index = this.positions.tokenAfter(node.argsFrom); this.tokens.kind[index] !== 0 && this.tokens.to[index] <= node.argsTo; index += 1) {
      if (this.tokens.kind[index] !== TOKEN_OPERATOR) continue
      if (this.tokens.text[index] === '(') depth += 1
      else if (this.tokens.text[index] === ')') depth -= 1
    }
    return depth === 0
  }

  /** The comma of `new HashMap<K, V>()` or `(a, b) -> ...` does not separate arguments of the outer call. */
  private isInTypeArguments(call: CallNode | NewNode, position: number): boolean {
    for (let node: JavaNode | null = this.positions.nodeAt(position); node && node !== call; node = node.parent) {
      if (node.kind === 'Type') return true
    }
    return false
  }

  // --- symbols ---------------------------------------------------------------

  /** The variable that a name declares or refers to. */
  variableOf(node: JavaRange): JavaVariable | null {
    return this.symbols.variable(node)
  }

  /**
   * The method that a declaration's name, a call, a creation, a method reference, or the name of either stands for;
   * null for the constructor a class of this file has without declaring it.
   */
  methodOf(node: JavaRange): JavaMethod | null {
    return this.symbols.method(node)
  }

  /** What a type name refers to, wherever one can stand; null for other names and for undeclared ones. */
  typeNameOf(node: JavaRange): JavaTypeName | null {
    return this.symbols.typeName(node)
  }

  /** Methods of all supertypes that a method overrides or implements, those of nearer classes first. */
  superMethods(method: JavaMethod): JavaMethod[] {
    return this.symbols.superMethods(method)
  }

  /** What type text would mean at `position`; null when it is not a type. */
  resolveType(text: string, position: number): JavaType | null {
    const node = parseJavaType(text)
    return node && this.attribution.classes.readType(node, this.positions.nodeAt(position))
  }

  // --- types -----------------------------------------------------------------

  /** Source text for a declaration at `position`; a type argument that is not known leaves the type raw. */
  format(type: JavaType, position?: number): string {
    return this.names.format(type, position === undefined ? this.attribution.unit : this.positions.nodeAt(position))
  }

  /** Qualified names that have to be imported for the text that `format` gives at the same position. */
  importsFor(type: JavaType, position?: number): string[] {
    return this.names.imports(type, position === undefined ? this.attribution.unit : this.positions.nodeAt(position))
  }

  /** Whether a value converts to `to` without a cast; null when that depends on a class that is not known. */
  isAssignable(from: JavaType, to: JavaType): boolean | null {
    const { relations } = this.attribution
    const before = relations.assumptions
    if (!relations.compatible(from, to)) return false
    return relations.assumptions > before || !isComplete(from) || !isComplete(to) ? null : true
  }

  /** `ArrayList<Integer>` seen as `java.util.Collection` is `Collection<Integer>`; null when it is no such type. */
  asSuper(type: JavaType, qualifiedName: string): JavaType | null {
    return this.attribution.relations.asSuper(type, qualifiedName)
  }

  /** The type of the elements that a `for` loop over an array or an `Iterable` sees. */
  iterableElement(type: JavaType): JavaType | null {
    const element = this.attribution.iterableElement(type)
    return element && element.kind !== 'unknown' ? withoutCaptures(element) : null
  }

  /** What the method of a functional interface takes and returns; null for any other type. */
  functionalSignature(type: JavaType): { parameters: JavaType[]; returnType: JavaType } | null {
    const functionType = this.attribution.relations.functionType(type)
    return functionType && { parameters: functionType.parameters, returnType: functionType.returnType }
  }

  /**
   * Qualified names of classes that the file mentions, or that earlier questions led to, whose members would have to be
   * supplied through `library`, the likeliest first. A bare name that nothing declares stands for every class it may
   * turn out to be.
   */
  missingTypes(): string[] {
    if (!this.hasMetNames) {
      this.hasMetNames = true
      this.attribution.meetNamedClasses()
    }
    const missing = new Map([...this.probed?.model.attribution.classes.missing ?? [], ...this.attribution.classes.missing])
    return [...missing.keys()].sort((left, right) => missing.get(left)! - missing.get(right)!)
  }

  // --- places ----------------------------------------------------------------

  /** A model of another text, an edited version of this one for example, that knows the same library. */
  withSource(source: string): JavaTypeModel {
    return new JavaTypeModel(source, this.options)
  }

  /** The same file with a name typed at `position`. */
  private probe(position: number): JavaTypeModel {
    if (this.probed?.position !== position) {
      const text = `${this.source.slice(0, position)}${PLACEHOLDER}${this.source.slice(position)}`
      this.probed = { position, model: this.withSource(text) }
    }
    return this.probed.model
  }
}
