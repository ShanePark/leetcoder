import { unboxed, type JavaType } from '../../java-types'
import { javaOperandRun } from '../../java-refactor/operators'
import { children, descendants, directChild, nearestAncestor, readJava, textOf } from './analysis'
import { accepts, allCalls, callSite, candidatesOf, isArgument, mayPass, type JavaCallSite } from './calls'
import { valueType } from './expected'
import type { JavaIntentionChange, JavaIntentionContext, JavaSyntaxNode } from './types'

/** An expression whose value does not convert to the type its place has. */
export interface JavaTypeMismatch {
  node: JavaSyntaxNode
  actual: JavaType
  wanted: JavaType
}

/** Places that take a value of one type: `int x = value`, `x = value`, `return value`, arguments, indexes, and array sizes. */
export function isValuePlace(source: string, node: JavaSyntaxNode): boolean {
  const { parent } = node
  if (parent?.name === 'ArrayAccess' || parent?.name === 'Dimension') {
    return node.from > parent.firstChild!.from && node.name !== '[' && node.name !== ']'
  }
  // Java compares numbers of any types, but no text with a character.
  if (parent?.name === 'BinaryExpression') {
    const operator = directChild(parent, 'CompareOp')
    return (node.name === 'StringLiteral' || node.name === 'CharacterLiteral') && operator !== null && /^[=!]=$/.test(textOf(source, operator))
  }
  if (parent?.name === 'ReturnStatement') return node.name !== 'return' && node.name !== ';'
  if (parent?.name === 'ArgumentList') return isArgument(node)
  if (parent?.name !== 'VariableDeclarator' && parent?.name !== 'AssignmentExpression') return false
  const operator = directChild(parent, 'AssignOp')
  return operator !== null && textOf(source, operator) === '=' && node.from > operator.from
}

const ARITHMETIC = new Set(['-', '*', '/', '%', '<', '>', '<=', '>=', '<<', '>>', '>>>'])
const COMPUTED = /Invocation$|^ArrayAccess$|Creation|^Assignment|^Update|^Lambda/

/** A constant may fit a narrower type than its own: `byte b = 1`. */
function mayBeConstant({ model }: JavaIntentionContext, node: JavaSyntaxNode): boolean {
  return descendants(node, (child) => COMPUTED.test(child.name)
    || (child.name === 'Identifier' && model.variableOf(child)?.isFinal === false)).length === 0
}

/** What is wrong with the value in a place, as far as the types are known. */
export function mismatchAt(context: JavaIntentionContext, node: JavaSyntaxNode): JavaTypeMismatch | null {
  const { source, model } = context
  const actual = valueType(model, node)
  if (!actual || !node.parent) return null
  if (node.parent.name === 'ArgumentList') {
    const candidates = candidatesOf(model, { argumentList: node.parent })
    // `...` can take thousands of values, too many to read the list again for each of them.
    const call = candidates.some(({ isVarargs }) => !isVarargs) ? callSite(source, node.parent.parent!) : null
    const [method, ...others] = candidates.filter(({ parameters }) => parameters.length === call?.arguments.length)
    if (!call || !method || others.length > 0 || method.isVarargs) return null
    const wanted = method.parameters[call.arguments.findIndex((argument) => argument.from === node.from)]!.type
    return mayPass(model, method, node, wanted) ? null : { node, actual, wanted }
  }
  const wanted = model.expectedTypeOf(node)
  if (!wanted || model.isAssignable(actual, wanted) !== false) return null
  const narrow = unboxed(wanted)?.name
  if ((narrow === 'byte' || narrow === 'short' || narrow === 'char') && unboxed(actual) && mayBeConstant(context, node)) return null
  return { node, actual, wanted }
}

const FUNCTIONS = new Set(['MethodDeclaration', 'ConstructorDeclaration', 'LambdaExpression'])

/** The method, constructor, or lambda that a `return` around a node leaves. */
export function returningFunction(node: JavaSyntaxNode): JavaSyntaxNode | null {
  return nearestAncestor(node, FUNCTIONS)
}

/** Whether a value stands where it does not fit, or where no value belongs: behind the `return` of a `void` method. */
export function isMisplaced(context: JavaIntentionContext, node: JavaSyntaxNode): boolean {
  if (mismatchAt(context, node)) return true
  const method = node.parent?.name === 'ReturnStatement' ? returningFunction(node) : null
  return method?.name === 'ConstructorDeclaration' || (method?.name === 'MethodDeclaration' && directChild(method, 'void') !== null)
}

const errorsOf = new WeakMap<JavaIntentionContext['model'], readonly number[]>()

/** Where the expressions of the file start that certainly do not fit their place. */
function typeErrors(context: JavaIntentionContext): readonly number[] {
  const { root, model } = context
  const known = errorsOf.get(model)
  if (known) return known
  const errors = [
    ...descendants(root, (node) => isWrong(context, node)),
    ...allCalls(context).filter((call) => isUnknownCall(context, call)).map(({ argumentList }) => argumentList),
  ].map(({ from }) => from)
  errorsOf.set(model, errors)
  return errors
}

function isWrong(context: JavaIntentionContext, node: JavaSyntaxNode): boolean {
  const { source, model } = context
  if (node.parent?.name !== 'ArgumentList' && isValuePlace(source, node)) return isMisplaced(context, node)
  if (node.name === 'ArrayAccess') {
    const array = valueType(model, node.firstChild)
    return array !== null && array.kind !== 'array'
  }
  if (node.name === 'BinaryExpression') return isWrongOperation(context, node)
  return node.name === 'ForSpec' && node.parent?.name === 'EnhancedForStatement' && iterationMismatch(context, node) !== null
}

/** `word * 2`, or `word < 3`, once `word` is a `String`. */
function isWrongOperation({ source, model }: JavaIntentionContext, node: JavaSyntaxNode): boolean {
  if (node.parent?.name === 'BinaryExpression') return false
  const run = javaOperandRun(source, node)
  return run !== null && run.operators.some(({ text }, index) => (
    ARITHMETIC.has(text) && [run.operands[index]!, run.operands[index + 1]!].some((operand) => {
      const type = valueType(model, operand)
      return type !== null && unboxed(type) === null
    })
  ))
}

function isUnknownCall({ model }: JavaIntentionContext, call: JavaCallSite): boolean {
  const candidates = candidatesOf(model, call)
  if (candidates.length > 0) return !candidates.some((method) => accepts(model, method, call.arguments))
  const receiver = call.isCreation || call.node.firstChild?.name === 'MethodName' ? null : valueType(model, call.node.firstChild)
  // A class that is not known has no members either.
  return receiver !== null && (receiver.kind === 'primitive' || model.membersOf(receiver).methods.length > 0)
}

/** `for (String word : counts)` where the elements are numbers: what the variable has to be. */
export function iterationMismatch({ model }: JavaIntentionContext, spec: JavaSyntaxNode): JavaType | null {
  const variable = directChild(spec, 'Definition')
  const iterable = children(spec).filter((child) => child.name !== ')' && !child.type.isError).at(-1)
  const values = iterable && valueType(model, iterable)
  const element = values && model.iterableElement(values)
  const declared = variable && model.variableOf(variable)?.type
  return element && declared && model.isAssignable(element, declared) === false ? element : null
}

/** Whether an edit removes an expression that does not fit its place and adds no other. */
export function fixesTypeErrors(context: JavaIntentionContext, changes: readonly JavaIntentionChange[]): boolean {
  const before = typeErrors(context)
  if (before.length === 0) return false
  const ordered = [...changes].sort((left, right) => right.from - left.from)
  let { source } = context
  for (const { from, to, insert } of ordered) source = source.slice(0, from) + insert + source.slice(to)
  const after = typeErrors({ ...context, ...readJava(source, context.model, context.model.source !== context.source) })
  const moved = new Set(before.map((position) => position + ordered
    .filter(({ to }) => to <= position)
    .reduce((total, { from, to, insert }) => total + insert.length - (to - from), 0)))
  return after.length < before.length && after.every((position) => moved.has(position))
}
