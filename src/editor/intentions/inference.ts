import {
  children,
  classBodyFor,
  classNameForBody,
  declarationAt,
  declarationType,
  descendants,
  directChild,
  invocationNameNode,
  JAVA_KEYWORDS,
  LOCAL_DECLARATION_NODES,
  nearestAncestor,
  PUNCTUATION_NODES,
  TYPE_NODES,
} from './analysis'
import type { JavaDeclaration, JavaInvocationInfo, JavaMethodInfo, JavaSyntaxNode } from './types'

function simpleTypeName(type: string): string {
  const withoutGenerics = type.replace(/<.*>/gs, '')
  return withoutGenerics.replace(/\[\]/g, '').split('.').at(-1) ?? withoutGenerics
}

export function normalizeType(type: string): string {
  return type.replace(/\s+/g, ' ').trim() || 'Object'
}

function declarationFromExpression(
  source: string,
  node: JavaSyntaxNode,
  declarations: readonly JavaDeclaration[],
  invocation: JavaInvocationInfo,
): JavaDeclaration | null {
  if (node.name !== 'Identifier') {
    return null
  }
  return declarationAt(
    declarations,
    source.slice(node.from, node.to),
    invocation.node.from,
    invocation.classBody,
    invocation.method,
  )
}

/** The expression a call is made on, or null for an unqualified or `this.` call. */
function qualifiedReceiver(node: JavaSyntaxNode): JavaSyntaxNode | null {
  const methodName = directChild(node, 'MethodName')
  if (!methodName) return null
  const before = children(node).filter((child) => child.to <= methodName.from
    && child.name !== '.' && child.name !== 'TypeArguments')
  return before.length === 1 && before[0]!.name !== 'this' ? before[0]! : null
}

function typeArguments(type: string): string[] {
  const open = type.indexOf('<')
  if (open < 0 || !type.endsWith('>')) return []
  const result: string[] = []
  let depth = 0
  let start = open + 1
  for (let index = start; index < type.length - 1; index += 1) {
    const char = type[index]
    if (char === '<') depth += 1
    else if (char === '>') depth -= 1
    else if (char === ',' && depth === 0) {
      result.push(type.slice(start, index).trim())
      start = index + 1
    }
  }
  result.push(type.slice(start, -1).trim())
  return result.filter(Boolean)
}

const UNBOXED: Record<string, string> = {
  Boolean: 'boolean',
  Byte: 'byte',
  Character: 'char',
  Double: 'double',
  Float: 'float',
  Integer: 'int',
  Long: 'long',
  Short: 'short',
}

const ELEMENT_METHODS = new Set([
  'get', 'getFirst', 'getLast', 'peek', 'peekFirst', 'peekLast', 'poll', 'pollFirst', 'pollLast',
  'pop', 'element', 'remove', 'removeFirst', 'removeLast', 'first', 'last', 'floor', 'ceiling',
  'higher', 'lower', 'next', 'firstKey', 'lastKey', 'floorKey', 'ceilingKey', 'higherKey', 'lowerKey',
])
const MAP_VALUE_METHODS = new Set(['get', 'getOrDefault', 'remove', 'put', 'putIfAbsent', 'merge'])

/**
 * Return types of common JDK calls on a receiver of a known declared type.
 * Boxed elements become primitives: generated parameters follow how solutions
 * use collection elements, as plain numbers.
 */
function libraryReturnType(receiverType: string, name: string): string | null {
  const base = simpleTypeName(receiverType)
  const generics = typeArguments(normalizeType(receiverType))
  if (base === 'String') {
    if (name === 'length' || name === 'indexOf' || name === 'compareTo') return 'int'
    if (name === 'charAt') return 'char'
    if (name === 'substring' || name === 'trim' || name === 'toString') return 'String'
    if (name === 'toCharArray') return 'char[]'
    if (name === 'equals' || name === 'isEmpty' || name === 'contains') return 'boolean'
    return null
  }
  if (name === 'size') return 'int'
  if (name === 'isEmpty' || name === 'contains' || name === 'containsKey') return 'boolean'
  let element: string | undefined
  if (base === 'Entry') {
    element = name === 'getKey' ? generics[0] : name === 'getValue' ? generics[1] : undefined
  } else if (/Set$/.test(base) && (name === 'remove' || name === 'add')) {
    return 'boolean'
  } else if (/Map$/.test(base)) {
    if (MAP_VALUE_METHODS.has(name)) element = generics[1]
    else if (/Key$/.test(name)) element = generics[0]
  } else if (ELEMENT_METHODS.has(name)) {
    element = generics[0]
  }
  if (!element || element.startsWith('?')) return null
  return UNBOXED[element] ?? element
}

export function expressionType(
  source: string,
  node: JavaSyntaxNode,
  declarations: readonly JavaDeclaration[],
  methods: readonly JavaMethodInfo[],
  invocation: JavaInvocationInfo,
): string {
  if (node.name === 'ParenthesizedExpression') {
    const child = children(node).find((candidate) => !PUNCTUATION_NODES.has(candidate.name))
    return child ? expressionType(source, child, declarations, methods, invocation) : 'Object'
  }
  const declaration = declarationFromExpression(source, node, declarations, invocation)
  if (declaration) {
    return normalizeType(declaration.type === 'var' ? 'Object' : declaration.type)
  }
  if (node.name === 'ArrayAccess') {
    const array = children(node).find((child) => !PUNCTUATION_NODES.has(child.name))
    if (!array) return 'Object'
    const arrayType = normalizeType(expressionType(source, array, declarations, methods, invocation))
    return arrayType.endsWith('[]') ? arrayType.slice(0, -2) : 'Object'
  }
  if (node.name === 'this') {
    return classNameForBody(source, invocation.classBody) ?? 'Object'
  }
  if (node.name === 'ObjectCreationExpression') {
    const type = children(node).find((child) => TYPE_NODES.has(child.name))
    return type ? normalizeType(source.slice(type.from, type.to)) : 'Object'
  }
  if (node.name === 'CastExpression') {
    const type = children(node).find((child) => TYPE_NODES.has(child.name))
    return type ? normalizeType(source.slice(type.from, type.to)) : 'Object'
  }
  if (node.name === 'IntegerLiteral') return 'int'
  if (node.name === 'FloatingPointLiteral') return 'double'
  if (node.name === 'BooleanLiteral') return 'boolean'
  if (node.name === 'CharacterLiteral') return 'char'
  if (node.name === 'StringLiteral' || node.name === 'TextBlock') return 'String'
  if (node.name === 'null') return 'Object'
  if (node.name === 'ArrayCreationExpression') {
    const type = children(node).find((child) => TYPE_NODES.has(child.name))
    if (type) return `${normalizeType(source.slice(type.from, type.to))}[]`
  }
  if (node.name === 'MethodInvocation') {
    const nestedName = invocationNameNode(node)
    const receiver = qualifiedReceiver(node)
    if (nestedName && receiver) {
      const receiverType = expressionType(source, receiver, declarations, methods, invocation)
      const libraryType = libraryReturnType(receiverType, source.slice(nestedName.from, nestedName.to))
      if (libraryType) return libraryType
    }
    const nestedOwner = classBodyFor(node)
    if (nestedName && nestedOwner) {
      const nested = methods.find((method) => method.classBody.from === nestedOwner.from
        && method.classBody.to === nestedOwner.to
        && method.name === source.slice(nestedName.from, nestedName.to))
      if (nested) return normalizeType(nested.returnType)
    }
  }
  if (node.name === 'BinaryExpression' || node.name === 'UnaryExpression' || node.name === 'UpdateExpression') {
    const text = source.slice(node.from, node.to)
    if (/[<>!=]=?|&&|\|\|/.test(text)) return 'boolean'
    if (/\+/.test(text) && /"/.test(text)) return 'String'
    return 'int'
  }
  return 'Object'
}

function isBooleanContext(source: string, invocation: JavaInvocationInfo): boolean {
  let current = invocation.node
  while (current.parent) {
    const parent = current.parent
    if (parent.name === 'UnaryExpression') {
      const operator = children(parent).find((child) => child.name === 'LogicOp')
      return operator ? source.slice(operator.from, operator.to).trim() === '!' : false
    }
    if (parent.name === 'ParenthesizedExpression') {
      current = parent
      continue
    }
    if (parent.name === 'BinaryExpression') {
      const text = source.slice(parent.from, parent.to)
      return /&&|\|\|/.test(text)
    }
    if (parent.name === 'IfStatement' || parent.name === 'WhileStatement' || parent.name === 'DoStatement') {
      const condition = children(parent).find((child) => child.name === 'ParenthesizedExpression')
      return Boolean(condition && condition.from <= current.from && current.to <= condition.to)
    }
    break
  }
  return false
}

const PRIMITIVE_NAMES: Record<string, string> = {
  boolean: 'b',
  byte: 'b',
  char: 'c',
  double: 'd',
  float: 'f',
  int: 'i',
  long: 'l',
  short: 's',
}

/** A short name for a value known only by its type: `int` → `i`, `int[]` → `ints`, `List<Integer>` → `list`. */
function typeBasedName(type: string): string {
  const normalized = normalizeType(type)
  const isArray = normalized.endsWith('[]')
  const simple = simpleTypeName(normalized)
  if (simple === 'String') return isArray ? 'strings' : 's'
  const base = isArray ? simple : PRIMITIVE_NAMES[simple] ?? simple
  const name = base ? `${base[0]!.toLowerCase()}${base.slice(1)}` : 'value'
  return isArray ? `${name}s` : name
}

/** Name a parameter after its argument, falling back to `type` for collection element reads. */
export function expressionName(source: string, node: JavaSyntaxNode, type = 'Object'): string {
  if (node.name === 'Identifier') return source.slice(node.from, node.to)
  if (node.name === 'FieldAccess') {
    const identifiers = descendants(node, (candidate) => candidate.name === 'Identifier')
    return identifiers.length > 0 ? source.slice(identifiers[identifiers.length - 1]!.from, identifiers[identifiers.length - 1]!.to) : 'value'
  }
  if (node.name === 'ObjectCreationExpression') {
    const type = children(node).find((child) => TYPE_NODES.has(child.name))
    if (type) {
      const simple = simpleTypeName(source.slice(type.from, type.to))
      return simple ? `${simple[0]!.toLowerCase()}${simple.slice(1)}` : 'value'
    }
  }
  if (node.name === 'MethodInvocation') {
    const nameNode = invocationNameNode(node)
    if (nameNode) {
      const name = source.slice(nameNode.from, nameNode.to)
      if (qualifiedReceiver(node) && (ELEMENT_METHODS.has(name) || MAP_VALUE_METHODS.has(name))) {
        return typeBasedName(type)
      }
      const getter = /^get([A-Z]\w*)$/.exec(name)?.[1]
      return getter ? `${getter[0]!.toLowerCase()}${getter.slice(1)}` : name
    }
  }
  return 'value'
}

export function safeParameterName(base: string, used: ReadonlySet<string>): string {
  const normalized = /^[A-Za-z_$][\w$]*$/.test(base) && !JAVA_KEYWORDS.has(base) ? base : 'value'
  if (!used.has(normalized)) return normalized
  let suffix = 2
  while (used.has(`${normalized}${suffix}`)) suffix += 1
  return `${normalized}${suffix}`
}

export function returnTypeFor(
  source: string,
  invocation: JavaInvocationInfo,
  declarations: readonly JavaDeclaration[],
  methods: readonly JavaMethodInfo[],
): string {
  const variable = nearestAncestor(invocation.node.parent, new Set(['VariableDeclarator']))
  if (variable) {
    const declaration = nearestAncestor(variable.parent, LOCAL_DECLARATION_NODES)
    const type = declaration ? declarationType(source, declaration, variable) : null
    if (type && type !== 'var') return normalizeType(type)
  }
  const assignment = nearestAncestor(invocation.node.parent, new Set(['AssignmentExpression']))
  if (assignment) {
    const left = children(assignment).find((child) => child.name === 'Identifier')
    if (left) {
      const declaration = declarationFromExpression(source, left, declarations, invocation)
      if (declaration && declaration.type !== 'var') return normalizeType(declaration.type)
    }
  }
  const returnStatement = nearestAncestor(invocation.node.parent, new Set(['ReturnStatement']))
  if (returnStatement && invocation.method) return normalizeType(invocation.method.returnType)
  const expressionStatement = nearestAncestor(invocation.node.parent, new Set(['ExpressionStatement']))
  if (expressionStatement) return 'void'
  if (isBooleanContext(source, invocation)) return 'boolean'
  const comparison = nearestAncestor(invocation.node.parent, new Set(['BinaryExpression']))
  const comparisonOperator = comparison && directChild(comparison, 'CompareOp')
  if (comparison && comparisonOperator && source.slice(comparisonOperator.from, comparisonOperator.to).trim() !== 'instanceof') {
    const operands = children(comparison).filter((child) => child.name !== 'CompareOp')
    const invocationOperand = operands.find((operand) => (
      operand.from <= invocation.node.from && invocation.node.to <= operand.to
    ))
    const otherOperand = operands.find((operand) => operand !== invocationOperand)
    if (otherOperand) {
      return expressionType(source, otherOperand, declarations, methods, invocation)
    }
  }
  return 'Object'
}
