import { boxed, isNumeric, isPrimitive, sameType, unboxed, type JavaMethod, type JavaType, type JavaTypeModel } from '../java-types'
import type { JavaRefactorChange, JavaSyntaxNode } from './types'
import { children, descendants, nearestAncestor, TYPE_NODES } from './syntax'
import { argumentsOf, hasValue, operandsOf, outsideParentheses, type JavaCodeIndex } from './evaluation/code-index'
import { inlinedText, type InlinedValue } from './inline-text'
import { InliningRefusal } from './inlining-refusal'
import { groupJavaOperands, JAVA_PRECEDENCE, javaExpressionPrecedence, javaOperandRun, type JavaOperandGroup } from './operators'

type Node = JavaSyntaxNode

const INTEGRAL = /^(?:byte|short|char|int|long)$/
/** Arithmetic turns these into `int`. */
const PROMOTED_TO_INT = /^(?:byte|short|char|int)$/

/** Whether a value means the same without the conversion to the type of its variable; `null` when the calls around it decide. */
type Fit = boolean | null

function numberOf(type: JavaType | null): string | null {
  const primitive = type && unboxed(type)
  return isNumeric(primitive) ? primitive.name : null
}

function isString(type: JavaType | null): boolean {
  return type?.kind === 'class' && type.name === 'java.lang.String'
}

function promoted(left: string, right: string): string {
  return ['double', 'float', 'long'].find((type) => left === type || right === type) ?? 'int'
}

/** An implicit conversion that keeps the exact value: a widening one, or a constant that fits a narrower type. */
function convertsExactly(from: string, to: string): boolean {
  if (from === to) return true
  if (INTEGRAL.test(to)) return INTEGRAL.test(from)
  if (from === 'float' || from === 'double') return to === 'double'
  return to === 'double' ? from !== 'long' : from !== 'int' && from !== 'long'
}

/** The operation `node` is a direct operand of, as Java groups it. */
function operationOf(source: string, node: Node): { operator: string; left: boolean; other: JavaOperandGroup } | null {
  const run = javaOperandRun(source, node)
  let group = run && groupJavaOperands(run)
  while (group && 'operator' in group) {
    const left = node.to <= group.left.to
    const side: JavaOperandGroup = left ? group.left : group.right
    if (!('operator' in side)) return { operator: group.operator.text, left, other: left ? group.right : group.left }
    group = side
  }
  return null
}

/** How the values of a variable of type `declared` behave when they are written as a `value` expression. */
class InlinedConversion {
  private readonly from: string | null
  private readonly to: string | null
  private readonly isSame: boolean

  constructor(private readonly code: JavaCodeIndex, private readonly name: string, private readonly value: JavaType, private readonly declared: JavaType) {
    this.from = numberOf(value)
    this.to = numberOf(declared)
    this.isSame = sameType(value, declared)
  }

  /** Whether the place of `access` converts the value as the declaration did. */
  fits(access: Node): Fit {
    if (this.isSame) return true
    const { code, from, to } = this
    const expression = outsideParentheses(access)
    const parent = expression.parent!
    const isFirst = children(parent).find(hasValue)?.from === expression.from
    const isTruth = isPrimitive(unboxed(this.value), 'boolean') && isPrimitive(unboxed(this.declared), 'boolean')
    const isExact = from !== null && to !== null && convertsExactly(from, to)
    const bothPromoted = from !== null && to !== null && (from === to || (PROMOTED_TO_INT.test(from) && PROMOTED_TO_INT.test(to)))
    switch (parent.name) {
      case 'IfStatement':
      case 'WhileStatement':
      case 'DoStatement':
      case 'AssertStatement': return true
      case 'ForSpec': {
        if (isTruth) return true
        const [ours, theirs] = [this.value, this.declared].map((type) => code.types.iterableElement(type))
        return ours !== null && theirs !== null && sameType(ours, theirs)
      }
      case 'SwitchStatement': return from !== null && from === to
      case 'Dimension': return true
      case 'ArrayAccess': return isFirst ? null : true
      case 'UnaryExpression': return isTruth || bothPromoted
      case 'CastExpression': {
        const target = numberOf(code.types.typeOf(parent))
        if (![this.value, this.declared, code.types.typeOf(parent)].some((type) => isPrimitive(type))) return this.castsAlike(code.types.typeOf(parent))
        // `(char) list.get(0)` unboxes but does not narrow.
        return isExact && target !== null && isPrimitive(code.types.typeOf(parent)) && (isPrimitive(this.value) || from === target || convertsExactly(from, target))
      }
      case 'TernaryExpression': return isFirst ? true : null
      case 'VariableDeclarator':
      case 'ReturnStatement':
      case 'LambdaExpression':
      case 'ArrayInitializer': return this.isAssignedAlike(code.types.expectedTypeOf(access))
      case 'AssignmentExpression': {
        const operator = code.text(parent.getChild('AssignOp')!).slice(0, -1)
        const target = code.types.typeOf(parent.firstChild!)
        if (!operator) return this.isAssignedAlike(target)
        if (this.printsNull(operator, target)) return false
        return isTruth || (isExact && /[<>]/.test(operator)) || this.operatesAlike(operator, target)
      }
      case 'BinaryExpression': {
        const operation = operationOf(code.source, expression)
        if (!operation || this.printsNull(operation.operator, this.otherType(operation.other))) return false
        if (isTruth) return !/^[=!]=$|^\+$/.test(operation.operator) || isPrimitive(this.otherType(operation.other)) || isString(this.otherType(operation.other))
        if (/^(?:<<|>>>?)$/.test(operation.operator)) return isExact && (!operation.left || bothPromoted)
        return this.operatesAlike(operation.operator, this.otherType(operation.other))
      }
      case 'InstanceofExpression': return false
      default: return from !== null && to !== null && !isExact ? false : null
    }
  }

  /** Between related classes a cast through the declared one checks nothing more. */
  private castsAlike(target: JavaType | null): boolean {
    const { types } = this.code
    return target !== null && (types.isAssignable(this.value, target) === true || types.isAssignable(target, this.value) === true)
  }

  /** Two uses in one operation must not both drop the conversion that the other one relies on. */
  private otherType(group: JavaOperandGroup): JavaType | null {
    const { code } = this
    const mentions = code.nodes.some((node) => node.name === 'Identifier' && group.from <= node.from && node.to <= group.to && code.text(node) === this.name)
    return mentions ? null : code.types.typeAt(group.from, group.to)
  }

  /** Whether adding the value to a string prints a null that the declaration would have failed on. */
  private printsNull(operator: string, other: JavaType | null): boolean {
    return operator === '+' && isString(other) && isPrimitive(this.declared) && !isPrimitive(this.value)
  }

  private isAssignedAlike(target: JavaType | null): boolean {
    const { code, declared, from, to, value } = this
    if (!target || this.value.kind === 'null') return target !== null
    if (sameType(target, declared)) return true
    const isSamePrimitive = sameType(boxed(value), boxed(declared))
    if (isPrimitive(target)) return isSamePrimitive || (from !== null && to !== null && convertsExactly(from, to))
    // As an object, a null would no longer fail.
    if (isSamePrimitive && isPrimitive(declared) && !isPrimitive(value)) return false
    if (isSamePrimitive || (isPrimitive(value) && !isPrimitive(declared))) return isSamePrimitive
    return !isPrimitive(value) && !isPrimitive(declared) && code.types.isAssignable(value, target) === true
  }

  /** Whether `value operator other` computes the same with and without the conversion. */
  private operatesAlike(operator: string, other: JavaType | null): boolean {
    const { code, declared, from, to, value } = this
    if (operator === '+' && isString(other)) {
      if (from && to) return from === to || [from, to].every((type) => INTEGRAL.test(type) && type !== 'char')
      return !isPrimitive(declared) && !(value.kind === 'array')
    }
    if (/^[=!]=$/.test(operator)) {
      // With an object on both sides `==` compares identities, otherwise values.
      const comparesObjects = (type: JavaType): boolean => !isPrimitive(type) && !isPrimitive(other)
      if (!other || comparesObjects(value) !== comparesObjects(declared)) return false
      if (comparesObjects(value)) return code.types.isAssignable(value, other) === true || code.types.isAssignable(other, value) === true
    }
    if (!from || !to || !convertsExactly(from, to)) return false
    if (from === to) return true
    if (!['+', '==', '!='].includes(operator) && PROMOTED_TO_INT.test(from) && PROMOTED_TO_INT.test(to)) return true
    const number = numberOf(other)
    if (!number) return false
    if (/^(?:[<>]=?|[=!]=)$/.test(operator) && [from, to, number].every((type) => INTEGRAL.test(type))) return true
    return promoted(from, number) === promoted(to, number)
  }
}

function signatureOf(types: JavaTypeModel, method: JavaMethod | null): string | null {
  return method && `${method.name}(${method.parameters.map(({ type }) => types.format(type)).join()}) ${types.format(method.returnType)}`
}

/** Where a position lands after the changes; it must not be inside of one. */
function mapPosition(changes: readonly JavaRefactorChange[], position: number): number {
  return changes.reduce((result, { from, to, insert }) => to <= position ? result + insert.length - (to - from) : result, position)
}

function hasTypeVariable(type: JavaType): boolean {
  return type.kind === 'typeVariable' || (type.kind === 'array' && hasTypeVariable(type.element))
    || (type.kind === 'class' && type.args.some(hasTypeVariable)) || (type.kind === 'wildcard' && type.bound !== null && hasTypeVariable(type.bound))
}

/** Whether a parameter takes an argument of another type than before. The model names the closest overload even when none fits. */
function acceptsAlike(code: JavaCodeIndex, method: JavaMethod, index: number, before: JavaType | null, after: JavaType | null): boolean {
  const { types } = code
  if (!before || !after) return before === after
  if (sameType(before, after)) return true
  const isRepeated = method.isVarargs && index >= method.parameters.length - 1
  const parameter = method.parameters[isRepeated ? method.parameters.length - 1 : index].type
  if (isRepeated && after.kind === 'null') return false
  // A type variable takes any object, and boxes a number as what it is.
  if (hasTypeVariable(parameter)) return sameType(boxed(before), boxed(after)) || (!isPrimitive(before) && !isPrimitive(after))
  return [parameter, ...isRepeated && parameter.kind === 'array' ? [parameter.element] : []].some((type) => types.isAssignable(after, type) === true)
}

/**
 * Whether the calls around `access` and the expressions in the value that took
 * its place still have the types and overloads they had before the changes.
 */
export function resolvesAlike(
  code: JavaCodeIndex, access: Node, { origin, initializer }: Pick<InlinedVariable, 'origin' | 'initializer'>,
  changes: readonly JavaRefactorChange[], changed: JavaTypeModel,
): boolean {
  const { types } = code
  const moved = (range: { from: number; to: number }): { from: number; to: number } => (
    { from: mapPosition(changes, range.from), to: mapPosition(changes, range.to) })
  const isSameType = (before: JavaType | null, after: JavaType | null): boolean => (
    before === null || after === null ? before === after : types.format(before) === changed.format(after))

  const { insert } = changes.find((change) => change.from === access.from)!
  const index = insert.lastIndexOf(origin.text(initializer))
  // Written out type arguments leave nothing to infer.
  if (index >= 0) {
    const offset = mapPosition(changes, access.from) + index - initializer.from
    if (descendants(initializer).filter(hasValue).some((node) => (
      !isSameType(origin.types.typeOf(node), changed.typeOf({ from: node.from + offset, to: node.to + offset }))))) return false
  }

  for (let node = outsideParentheses(access).parent; node && (hasValue(node) || node.name === 'ArgumentList'); node = node.parent) {
    const after = moved(node)
    if (['MethodInvocation', 'ObjectCreationExpression'].includes(node.name)) {
      const method = types.methodOf(node)
      const selected = changed.methodOf(after)
      if (!method || signatureOf(types, method) !== signatureOf(changed, selected)) return false
      const index = argumentsOf(node).findIndex((argument) => argument.from <= access.from && access.to <= argument.to)
      if (index >= 0 && !acceptsAlike(code, selected!, index, types.typeOf(argumentsOf(node)[index]), changed.typeOf(moved(argumentsOf(node)[index])))) return false
    }
    if (hasValue(node) && !isSameType(types.typeOf(node), changed.typeOf(after))) return false
  }
  return true
}

/** Whether the only method that a call can mean takes the argument, so that its type selects nothing. */
function isOnlyCandidate(code: JavaCodeIndex, access: Node): boolean {
  const list = outsideParentheses(access).parent
  if (list?.name !== 'ArgumentList') return true
  const count = operandsOf(list).length
  const candidates = code.types.callAt(list.from + 1)?.candidates ?? []
  return candidates.filter((method) => method.isVarargs || method.parameters.length === count).length <= 1
}

interface InlinedVariable {
  name: string
  /** The code with the declaration, which need not be the file with the uses. */
  origin: JavaCodeIndex
  declaration: Node
  initializer: Node
  declared: JavaType | null
}

/**
 * The value as written in each place of the variable, and the removal of its
 * declaration. A place keeps the declared type where it depends on it.
 */
export function inlinedReplacements(
  code: JavaCodeIndex, variable: InlinedVariable, uses: readonly Node[], removal: readonly JavaRefactorChange[],
): JavaRefactorChange[] {
  const { name, origin, declaration, initializer, declared } = variable
  const { types } = code
  const typeNode = children(declaration).find((child) => TYPE_NODES.has(child.name))!
  const isVar = origin.text(typeNode) === 'var'
  const value = origin.types.typeOf(initializer) ?? (initializer.name === 'ArrayInitializer' ? declared : null)
  const declarator = nearestAncestor(initializer, new Set(['VariableDeclarator']))!
  const typeText = isVar && value ? origin.types.format(value, declaration.from)
    : origin.text(typeNode).replace(/\s+/g, ' ') + '[]'.repeat(declarator.getChildren('Dimension').length)
  const isArray = initializer.name === 'ArrayInitializer'
  const text = (isArray ? `new ${typeText.replace(/<.*>/, '')} ` : '') + origin.text(initializer)
  const precedence = isArray ? JAVA_PRECEDENCE.newArray : javaExpressionPrecedence(origin.source, initializer)

  const isFunction = initializer.name === 'LambdaExpression' || initializer.name === 'MethodReference'
  const diamond = /^new\s+[\w$.\s]+<\s*>/.exec(origin.text(initializer))
  const isInferred = isFunction || diamond !== null || (value?.kind === 'class' && value.args.length > 0 && !isStandalone(origin, initializer, value))
  // Without the declaration to infer them from, the type arguments have to be written out.
  const explicit = diamond && value?.kind === 'class' && value.args.length > 0 && !/[?]|\bObject\b/.test(types.format(value))
    ? diamond[0].replace(/<\s*>$/, types.format(value).replace(/^[^<]*/, '')) + text.slice(diamond[0].length) : null
  const cast = isInferred && !isFunction ? explicit : text
  const conversion = value && declared && !isFunction ? new InlinedConversion(code, name, value, declared) : null

  /** The texts that can stand in one place, best first; only the last one that is `certain` needs no check. */
  const optionsFor = (use: Node): { texts: InlinedValue[]; isCertain: boolean } => {
    const plain = { text, precedence, cast: null }
    const casted = cast === null ? [] : [{ text: cast, precedence, cast: typeText }]
    const isArgument = outsideParentheses(use).parent!.name === 'ArgumentList'
    if (isInferred) {
      const target = isArgument ? null : types.expectedTypeOf(use)
      if (target && declared && types.format(target) === types.format(declared)) return { texts: [plain], isCertain: true }
      if (isArgument) return { texts: [plain, ...explicit ? [{ text: explicit, precedence, cast: null }] : [], ...casted], isCertain: cast !== null }
      if (!explicit) return { texts: casted, isCertain: cast !== null }
    }
    const inferred = explicit ? { text: explicit, precedence, cast: null } : plain
    const fits = conversion ? conversion.fits(use) : fitsUnknown(code, use, declared)
    if (fits) return { texts: [inferred], isCertain: true }
    return { texts: fits === null ? [inferred, ...casted] : casted, isCertain: cast !== null }
  }

  const candidates = uses.map((use) => ({ use, ...optionsFor(use) }))
  const changesNow = (): JavaRefactorChange[] => [...candidates.map(({ use, texts }) => (
    { from: use.from, to: use.to, insert: inlinedText(code.source, use, texts[0] ?? { text, precedence, cast: null }) })), ...removal]
    .sort((left, right) => left.from - right.from)
  for (;;) {
    const unknown = candidates.find(({ texts }) => texts.length === 0)
    if (unknown) throw new InliningRefusal(`The type of ${name} comes from its declaration, and line ${code.line(unknown.use.from)} depends on it.`)
    const open = candidates.filter(({ texts, isCertain }) => texts.length > 1 || !isCertain)
    const changes = changesNow()
    if (open.length === 0) return changes
    const changed = types.withSource(changes.reduceRight((result, change) => result.slice(0, change.from) + change.insert + result.slice(change.to), types.source))
    const failed = open.filter(({ use }) => !resolvesAlike(code, use, variable, changes, changed))
    if (failed.length === 0) return changes
    for (const candidate of failed) candidate.texts.shift()
  }
}

/** Whether an expression has the same type without a declaration around it that names one. */
function isStandalone(code: JavaCodeIndex, initializer: Node, value: JavaType): boolean {
  const type = code.types.typeOfExpression(code.text(initializer), initializer.from)
  return type !== null && code.types.format(type) === code.types.format(value)
}

/** The same question as for `fits` when the type of the value is not known. */
function fitsUnknown(code: JavaCodeIndex, use: Node, declared: JavaType | null): boolean {
  if (isOnlyCandidate(code, use) && !isPrimitive(declared)) return true
  const target = outsideParentheses(use).parent!.name === 'ArgumentList' ? null : code.types.expectedTypeOf(use)
  return target !== null && declared !== null && sameType(target, declared)
}
