import { assertedType } from './assertions'
import { enclosingMethod, isCaseResult, type Attribution } from './attribution'
import { isVarType } from './classes'
import { solved } from './relations'
import type { ExpressionNode, JavaNode } from './syntax'
import {
  ANY_WILDCARD,
  BOOLEAN,
  INT,
  STRING,
  arrayType,
  boxed,
  classType,
  isClass,
  isNumeric,
  unboxed,
  type JavaType,
} from './types'

/** The type the surroundings of an expression ask for; null when anything may stand there. */
export function expectedType(attribution: Attribution, node: ExpressionNode): JavaType | null {
  const { parent } = node
  if (!parent) return null
  attribution.ensureAttributed(node)
  switch (parent.kind) {
    case 'Paren': return expectedType(attribution, parent)
    case 'Variable':
      if (node === parent.init) return attribution.classes.variableDeclaredType(parent)
      return argumentType(attribution, parent, parent.args.indexOf(node))
    case 'Assign': {
      if (node !== parent.value) return null
      const type = attribution.typeOf(parent.target)
      // Anything can be appended to a string.
      return parent.operator !== '=' && isClass(type, STRING.name) ? null : type
    }
    case 'Return': {
      const method = enclosingMethod(parent)
      if (method) {
        const type = method.returnType && arrayType(attribution.classes.typeOf(method.returnType), method.dims)
        return type?.kind === 'void' ? null : type
      }
      return lambdaResult(attribution, parent)
    }
    case 'Lambda': return node === parent.body ? lambdaResult(attribution, node) : null
    case 'If':
    case 'While':
    case 'Do':
    case 'Assert': return node === parent.condition ? BOOLEAN : null
    case 'For': return node === parent.condition ? BOOLEAN : null
    case 'Conditional': {
      if (node === parent.condition) return BOOLEAN
      const type = expectedType(attribution, parent)
      if (type) return type
      const other = attribution.typeOf(node === parent.whenTrue ? parent.whenFalse : parent.whenTrue)
      return other?.kind === 'null' || other?.kind === 'void' ? null : other
    }
    case 'Unary': return parent.operator === '!' ? BOOLEAN : numeric(expectedType(attribution, parent))
    case 'Binary': return operandType(parent.operator, attribution.typeOf(node === parent.left ? parent.right : parent.left))
    case 'Index': return node === parent.index ? INT : null
    case 'NewArray': return parent.sizes.includes(node) ? INT : arrayType(attribution.typeOfTypeNode(parent.type), parent.dims)
    case 'ArrayInit': {
      const array = expectedType(attribution, parent)
      return array?.kind === 'array' ? array.element : null
    }
    case 'Call':
    case 'New': return assertedType(attribution, node) ?? argumentType(attribution, parent, parent.args.indexOf(node))
    case 'Case': {
      if (node === parent.guard) return BOOLEAN
      return parent.parent.kind === 'Switch' ? attribution.typeOf(parent.parent.selector) : null
    }
    case 'ExpressionStatement': return isCaseResult(parent) ? expectedType(attribution, parent.parent.parent as ExpressionNode) : null
    case 'Yield': {
      for (let current: JavaNode | null = parent.parent; current; current = current.parent) {
        if (current.kind === 'Switch' && attribution.switchResults(current).includes(node)) return expectedType(attribution, current)
      }
      return null
    }
    case 'Throw': return classType('java.lang.Throwable')
    case 'ForEach': {
      const { type } = parent.variable
      if (!type || isVarType(type)) return classType('java.lang.Iterable', [ANY_WILDCARD])
      return classType('java.lang.Iterable', [{ kind: 'wildcard', variance: 'extends', bound: boxed(attribution.classes.typeOf(type)) }])
    }
    default: return null
  }
}

function numeric(type: JavaType | null): JavaType | null {
  return type && isNumeric(unboxed(type)) ? type : null
}

function operandType(operator: string, other: JavaType | null): JavaType | null {
  switch (operator) {
    case '&&':
    case '||': return BOOLEAN
    case '==':
    case '!=':
    case '&':
    case '|':
    case '^': return other?.kind === 'null' ? null : other && (unboxed(other) ?? other)
    case '<<':
    case '>>':
    case '>>>': return INT
    // A string takes any operand, and an operand of unknown type may be one.
    case '+': return other && numeric(unboxed(other))
    default: return numeric(other && unboxed(other)) ?? INT
  }
}

function argumentType(attribution: Attribution, call: JavaNode, index: number): JavaType | null {
  if (index < 0) return null
  const formal = attribution.records.call(call)?.formals[index]
  const type = formal && solved(formal)
  return type && type.kind !== 'unknown' ? type : null
}

/** What the lambda around a returned value must produce. */
function lambdaResult(attribution: Attribution, node: JavaNode): JavaType | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.kind !== 'Lambda') continue
    const type = attribution.typeOf(current)
    const result = type && attribution.relations.functionType(type)?.returnType
    return !result || result.kind === 'void' || result.kind === 'unknown' ? null : result
  }
  return null
}
