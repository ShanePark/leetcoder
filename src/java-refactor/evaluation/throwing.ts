import { isPrimitive } from '../../java-types'
import { children, descendants, expressionChildren, isClassLiteral } from '../syntax'
import { groupJavaOperands, javaOperandRun, type JavaOperandGroup } from '../operators'
import { isTypeName, textOf } from '../scope'
import type { JavaSyntaxNode } from '../types'
import { argumentsOf, codeOf, receiverOf, type JavaCodeIndex } from './code-index'
import { isLibraryClass } from './places'

/** Static methods that cannot throw, whatever primitives they get. */
const TOTAL = /^(?:Strict)?Math\.(?:max|min|abs|sqrt|cbrt|pow|exp|log|log10|ceil|floor|round|signum|sin|cos|tan|atan|atan2|hypot|random)$|^(?:Integer|Long|Double|Character)\.(?:max|min|sum|compare|bitCount|signum|reverse|highestOneBit|lowestOneBit|numberOfLeadingZeros|numberOfTrailingZeros|valueOf|toString|toBinaryString|isDigit|isLetter|isLetterOrDigit|isAlphabetic|isUpperCase|isLowerCase|isWhitespace|toUpperCase|toLowerCase|getNumericValue)$/
/** Library methods without arguments that fail for no object. */
const GETTERS = /^(?:size|length|isEmpty|getKey|getValue)$/
const NONZERO = /^(?:[1-9][\d_]*[lL]?|\d*\.\d+)$/

/** Library calls that throw for input a program may well expect. */
const CHECKS_INPUT = /^(?:parse\w+|decode|valueOf|require\w+|check\w+|orElseThrow|\w+Exact|next\w*|element|getFirst|getLast|remove\w*|pop)$/

/** The part of a value that rejects bad input, as `Integer.parseInt(text)` does. */
export function inputCheck(code: JavaCodeIndex, value: JavaSyntaxNode): JavaSyntaxNode | null {
  return descendants(value).find((node) => node.name === 'MethodInvocation' && (code.isLibraryCall(node) ? CHECKS_INPUT.test(code.nameOf(node))
    : code.methodsRunBy(node).some((method) => descendants(method).some((part) => part.name === 'ThrowStatement')))) ?? null
}

/** Whether evaluating code can end in an exception, unboxing null included. Without `countsNull`, in another one than for null. */
export function mayThrow(code: JavaCodeIndex, part: JavaSyntaxNode | JavaOperandGroup, countsNull = true): boolean {
  const { types } = code
  const throwsIn = (node: JavaSyntaxNode | JavaOperandGroup): boolean => mayThrow(code, node, countsNull)
  const isPlain = (range: { from: number; to: number }): boolean => !countsNull || isPrimitive(types.typeOf(range))
  if ('operand' in part) return throwsIn(part.operand)
  if ('operator' in part) {
    const { operator: { text }, left, right } = part
    if (throwsIn(left) || throwsIn(right)) return true
    if (text === 'instanceof' || isLibraryClass(types.typeOf(part), /^java\.lang\.String$/)) return false
    const sides = [left, right].map((side) => types.typeOf(side))
    if (/^[=!]=$/.test(text) && (sides.some((type) => type?.kind === 'null') || sides.every((type) => type && !isPrimitive(type)))) return false
    return (countsNull && !sides.every((type) => isPrimitive(type))) || (/^[/%]$/.test(text) && !NONZERO.test(textOf(code, right)))
  }
  switch (part.name) {
    case 'LambdaExpression':
    case 'ClassBody': return false
    case 'ArrayAccess':
    case 'ThrowStatement':
    case 'AssertStatement':
    case 'EnhancedForStatement':
    case 'ExplicitConstructorInvocation': return true
    case 'FieldAccess':
    case 'MethodReference': {
      if (!countsNull) break
      const owner = part.firstChild!
      return !/^(?:this|super)$/.test(owner.name) && !isTypeName(code, owner) && (part.name === 'FieldAccess' || !/Type|Name/.test(owner.name))
    }
    case 'BinaryExpression':
    case 'InstanceofExpression': {
      const run = javaOperandRun(code.source, part)
      return !run || throwsIn(groupJavaOperands(run))
    }
    case 'UnaryExpression': if (!isPlain(expressionChildren(part).at(-1)!)) return true
      break
    case 'CastExpression': if (!part.getChild('PrimitiveType') || !isPlain(expressionChildren(part).at(-1)!)) return true
      break
    case 'UpdateExpression': if (!isPlain(expressionChildren(part).find((child) => child.name !== 'UpdateOp')!)) return true
      break
    case 'AssignmentExpression': {
      const [target, operator] = codeOf(part)
      const text = textOf(code, operator)
      if (text !== '=' && (/^[/%]/.test(text) || !(isPlain(target) || isLibraryClass(types.typeOf(target), /^java\.lang\.String$/)))) return true
      break
    }
    case 'ArrayCreationExpression':
      if (part.getChildren('Dimension').some((dimension) => expressionChildren(dimension).some((size) => !/^\d[\d_]*$/.test(textOf(code, size))))) return true
      break
    case 'MethodInvocation': {
      const receiver = receiverOf(part)
      if (!countsNull && GETTERS.test(code.nameOf(part)) && argumentsOf(part).length === 0 && code.isLibraryCall(part)) break
      if (!receiver || !isTypeName(code, receiver) || !TOTAL.test(`${textOf(code, receiver)}.${code.nameOf(part)}`) || !argumentsOf(part).every(isPlain)) return true
      break
    }
    case 'ObjectCreationExpression':
      if (isClassLiteral(part)) return false
      if (argumentsOf(part).length > 0 || !code.isLibraryCall(part)) return true
      break
    default:
  }
  return children(part).some(throwsIn)
}
