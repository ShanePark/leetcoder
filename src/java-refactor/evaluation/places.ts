import type { JavaType, JavaVariable } from '../../java-types'
import type { JavaSyntaxNode } from '../types'
import { enclosingJavaCallable, isMember, isTypeName } from '../scope'
import {
  accessedName, accessOf, argumentsOf, operandsOf, outsideParentheses, receiverOf, withoutParentheses, type JavaCodeIndex,
} from './code-index'

type Node = JavaSyntaxNode
interface Range { from: number; to: number }

const CREATIONS = new Set(['ObjectCreationExpression', 'ArrayCreationExpression', 'ArrayInitializer'])

/** The variable through which code reaches an array or a library object. */
interface Holder {
  declaration: number
  isLocal: boolean
  /** The object was created for this variable, which never holds another one. */
  isNew: boolean
  /** Besides, nothing else refers to it. */
  isOnly: boolean
  /** The code that starts with this object, for a parameter that never holds another one. */
  givenTo: Range | null
}

/** Something that running code can read and change. */
export type Place =
  | { kind: 'variable'; name: string; declaration: number }
  | { kind: 'field'; name: string; isOwn: boolean }
  /**
   * The elements of an array, or what a library object such as a list holds. It has no name outside the method that
   * names it. `root` declares the variable from which the code gets to the object, `grid` for a row of `grid`.
   */
  | { kind: 'contents'; name: string; type: JavaType | null; holder: Holder | null; root: number | null }
  /** Whatever code outside this file can reach. */
  | { kind: 'anything' }
  | { kind: 'time' }

const STATELESS = /^java\.(?:math|time|util\.function|util\.regex)\.|^java\.util\.(?:Optional\w*|Objects|UUID|Locale|Comparator|stream\.Collectors?)$|^java\.lang\.(?:String|Integer|Long|Character|Boolean|Byte|Short|Double|Float|Number|Math|StrictMath|Class|Enum|Void)$/
/** Results that still show the receiver or, for a static method, the first argument. */
const VIEWS = /^(?:keySet|values|entrySet|navigableKeySet|asList|unmodifiable\w+|synchronized\w+|head\w+|tail\w+|sub[LMS]\w+|descending\w+|reversed)$/
/** Results that are an element or an argument, not a new object. */
const ELEMENTS = /^(?:get\w*|peek\w*|first\w*|last\w*|floor\w*|ceiling\w*|higher\w*|lower\w*|element\w*|orElse\w*|next|previous|poll\w*|pop|remove\w*|put\w*|set|compute\w*|merge|max|min|requireNonNull\w*)$/
/** Calls that copy or compare their arguments and do not keep them. */
const KEEPS_NO_ARGUMENT = /^(?:fill|sort|setAll|parallel\w+|reverse|swap|shuffle|addAll|rotate|copy\w*|arraycopy|valueOf|join|max|min|frequency|disjoint|putAll|removeAll|retainAll|containsAll|equals|deep\w+|toString|hashCode|print\w*|append|binarySearch|parse\w+|format\w*|length)$/

export function isLibraryClass(type: JavaType | null, pattern: RegExp): boolean {
  return type?.kind === 'class' && pattern.test(type.name)
}

/** Whether a type has contents that can change without any field of this file changing. */
export function hasContents(type: JavaType | null): boolean {
  if (type?.kind === 'class') return !STATELESS.test(type.name)
  return type?.kind !== 'primitive' && type?.kind !== 'void' && type?.kind !== 'null'
}

/** Whether two variables never hold the same object: one that was created for either is in no other, nor in a parameter from before. */
function areDistinct(left: Holder, right: Holder): boolean {
  const isLater = ({ isNew, declaration }: Holder, { givenTo }: Holder): boolean => isNew && givenTo !== null
    && givenTo.from <= declaration && declaration < givenTo.to
  return (left.isNew && right.isNew) || isLater(left, right) || isLater(right, left)
}

/** Tells which objects expressions stand for and whether two of them can be the same. */
export class JavaPlaces {
  private readonly onlyHolders = new Map<number, boolean>()
  private sharesViews: boolean | null = null

  constructor(private readonly code: JavaCodeIndex) {}

  /** The object that a view, or a chained call such as `sb.append(x)`, still stands for. */
  private viewedBy(call: Node): Node | null {
    if (call.name !== 'MethodInvocation') return null
    const { code } = this
    const receiver = receiverOf(call)
    const isView = VIEWS.test(code.nameOf(call)) && code.isLibraryCall(call)
    if (receiver && isTypeName(code, receiver)) return isView ? argumentsOf(call)[0] ?? null : null
    return isView || isLibraryClass(code.types.typeOf(call), /^java\.lang\.StringBu/) ? receiver : null
  }

  contentsOf(expression: Node): Place {
    const { code } = this
    let object = withoutParentheses(expression)
    for (let viewed = this.viewedBy(object); viewed; viewed = this.viewedBy(object)) object = withoutParentheses(viewed)
    const name = accessedName(object)
    const variable = name && code.variable(name)
    const isFixed = Boolean(variable?.declaration && !code.isWritten(variable))
    const value = variable && isFixed ? code.initializerOf(variable) : null
    const isNew = value !== null && CREATIONS.has(value.name)
    return {
      kind: 'contents',
      name: code.text(object).replace(/^this\./, ''),
      // `Map<K, V> map = new HashMap<>()` is no view of another map.
      type: (value?.name === 'ObjectCreationExpression' ? code.types.typeOf(value) : null) ?? code.types.typeOf(object),
      root: this.rootOf(object),
      holder: variable?.declaration
        ? {
          declaration: variable.declaration.from,
          isLocal: !isMember(variable),
          isNew,
          isOnly: isNew && this.isOnlyHolder(variable),
          givenTo: isFixed && /arameter$/.test(variable.kind) ? enclosingJavaCallable(code.definitionAt(variable.declaration.from)!) : null,
        }
        : null,
    }
  }

  /** The declaration of the variable from which an expression gets to its object, through elements, views, and other variables. */
  rootOf(expression: Node, before = Infinity): number | null {
    const { code } = this
    const object = withoutParentheses(expression)
    const name = accessedName(object)
    if (!name) {
      const isElement = object.name === 'MethodInvocation' && ELEMENTS.test(code.nameOf(object)) && code.isLibraryCall(object)
      const from = object.name === 'ArrayAccess' ? operandsOf(object)[0] : this.viewedBy(object) ?? (isElement ? receiverOf(object) : null)
      return from && this.rootOf(from, before)
    }
    const variable = code.variable(name)
    if (!variable?.declaration) return null
    const { from } = variable.declaration
    if (isMember(variable) || from >= before || code.isWritten(variable)) return from
    const parent = code.definitionAt(from)?.parent
    const source = parent?.name === 'ForSpec' ? operandsOf(parent).at(-1) : code.initializerOf(variable)
    return (source && this.rootOf(source, from)) ?? from
  }

  private isOnlyHolder(variable: JavaVariable): boolean {
    const { from } = variable.declaration!
    let result = this.onlyHolders.get(from)
    if (result === undefined) {
      const callable = enclosingJavaCallable(this.code.definitionAt(from)!)
      result = this.code.references(variable).every((name) => (isMember(variable) || enclosingJavaCallable(name)?.from === callable?.from)
        && !this.isShared(accessOf(name), isMember(variable)))
      this.onlyHolders.set(from, result)
    }
    return result
  }

  /** Whether something else can keep the object that an expression stands for. */
  private isShared(expression: Node, outlivesMethod: boolean): boolean {
    const inner = outsideParentheses(expression)
    const parent = inner.parent!
    switch (parent.name) {
      case 'MethodInvocation': return this.viewedBy(parent) !== null && this.isShared(parent, outlivesMethod)
      case 'ArgumentList': {
        const call = parent.parent!
        if (!this.code.isLibraryCall(call)) return true
        if (this.viewedBy(call)?.from === inner.from) return this.isShared(call, outlivesMethod)
        // `new ArrayList<>(list)` copies.
        return call.name === 'MethodInvocation' && !KEEPS_NO_ARGUMENT.test(this.code.nameOf(call))
      }
      case 'ReturnStatement': return outlivesMethod
      case 'ArrayAccess':
      case 'FieldAccess':
      case 'BinaryExpression':
      case 'InstanceofExpression':
      case 'ForSpec':
      case 'ExpressionStatement': return false
      default: return true
    }
  }

  /** Whether a `keySet()` or `asList(...)` lives on under a name that does not tell what it belongs to. */
  private hasSharedViews(): boolean {
    return this.sharesViews ??= this.code.nodes.some((node) => node.name === 'MethodInvocation' && VIEWS.test(this.code.nameOf(node))
      && this.viewedBy(node) !== null && this.isShared(node, true))
  }

  private isMap(type: JavaType): boolean {
    return this.code.types.asSuper(type, 'java.util.Map') !== null
  }

  private isCollection(type: JavaType): boolean {
    return this.isMap(type) || this.code.types.asSuper(type, 'java.util.Collection') !== null
  }

  private mayBeSameObject(left: JavaType | null, right: JavaType | null): boolean {
    const { types } = this.code
    if (!left || !right || [left, right].some((type) => type.kind === 'typeVariable' || isLibraryClass(type, /^java\.lang\.Object$/))) return true
    if (left.kind === 'array' && right.kind === 'array') {
      return left.element.kind === 'primitive' || right.element.kind === 'primitive' ? types.format(left) === types.format(right)
        : this.mayBeSameObject(left.element, right.element)
    }
    // An entry, iterator, or stream shows changes of the collection it came from.
    const isPart = (part: JavaType, whole: JavaType): boolean => (whole.kind === 'array' || this.isCollection(whole))
      && ((isLibraryClass(part, /^java\.util\.Map\.Entry$/) && this.isMap(whole))
        || isLibraryClass(part, /^java\.util\.(?:(?:List)?Iterator|stream\.\w+)$/)
        || (this.isCollection(part) && this.hasSharedViews()))
    if (isPart(left, right) || isPart(right, left)) return true
    if (left.kind !== 'class' || right.kind !== 'class') return false
    if (types.isAssignable(left, right) !== false || types.isAssignable(right, left) !== false) return true
    // The one library class that is two otherwise unrelated kinds of collection.
    const linkedList: JavaType = { kind: 'class', name: 'java.util.LinkedList', args: left.args }
    return [left, right].every((type) => types.isAssignable(linkedList, type) !== false)
  }

  /** Whether two places can be the same one. `sure` when they always are. */
  overlap(left: Place, right: Place): 'sure' | 'maybe' | null {
    if (left.kind === 'time' || right.kind === 'time') return 'maybe'
    if (left.kind === 'variable' || right.kind === 'variable') {
      return left.kind === 'variable' && right.kind === 'variable' && left.declaration === right.declaration ? 'sure' : null
    }
    const [ours, theirs] = [left, right].map((place) => place.kind === 'contents' ? place.holder : null)
    if (left.kind === 'anything' || right.kind === 'anything') return [ours, theirs].some((holder) => holder?.isOnly && holder.isLocal) ? null : 'maybe'
    if (left.kind === 'field' && right.kind === 'field') return left.name !== right.name ? null : left.isOwn && right.isOwn ? 'sure' : 'maybe'
    if (left.kind === 'field' || right.kind === 'field') return null
    if (ours && ours.declaration === theirs?.declaration) return ours.isLocal || left.name === right.name ? 'sure' : 'maybe'
    if (ours?.isOnly || theirs?.isOnly || (ours && theirs && areDistinct(ours, theirs))) return null
    return this.mayBeSameObject(left.type, right.type) ? 'maybe' : null
  }

  /** Whether evaluating an expression again gives another object, which `==` and later changes would tell apart. */
  creates(expression: Node): boolean {
    const { code } = this
    const node = withoutParentheses(expression)
    switch (node.name) {
      case 'ObjectCreationExpression':
      case 'ArrayCreationExpression':
      case 'ArrayInitializer': return hasContents(code.types.typeOf(node))
      case 'CastExpression': return this.creates(operandsOf(node).at(-1)!)
      case 'TernaryExpression': return operandsOf(node).slice(1).some((branch) => this.creates(branch))
      case 'MethodInvocation': {
        if (!hasContents(code.types.typeOf(node))) return false
        const receiver = receiverOf(node)
        const isExisting = code.methodsRunBy(node).length === 0 && (this.viewedBy(node) !== null
          || (ELEMENTS.test(code.nameOf(node)) && !(receiver && isLibraryClass(code.types.typeOf(receiver), /^java\.util\.stream\./))))
        return !isExisting || argumentsOf(node).some((argument) => this.creates(argument))
      }
      default: return false
    }
  }
}
