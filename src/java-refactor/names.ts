import { javaTypeBasedName } from '../completions/loop-names'
import type { JavaType } from '../java-types'
import type { JavaSyntaxNode } from './types'
import { children, descendants, expressionChildren, isClassLiteral, methodInvocationName } from './syntax'
import type { JavaOperandGroup } from './operators'
import { isJavaExpression, javaExpressionOf, textOf, type JavaCode } from './scope'

export { javaTypeBasedName }

export const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class', 'const',
  'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'false', 'final', 'finally', 'float',
  'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'long', 'native', 'new',
  'null', 'package', 'private', 'protected', 'public', 'record', 'return', 'short', 'static', 'strictfp',
  'super', 'switch', 'synchronized', 'this', 'throw', 'throws', 'transient', 'true', 'try', 'var',
  'void', 'volatile', 'while', 'yield',
])

/** Methods that say which element they return, so that it can be called after them: `poll`, or `first` for `pollFirst()`. */
const ELEMENT_METHODS = new Set([
  'getFirst', 'getLast', 'peek', 'peekFirst', 'peekLast', 'poll', 'pollFirst', 'pollLast',
  'pop', 'element', 'removeFirst', 'removeLast', 'first', 'last', 'floor', 'ceiling',
  'higher', 'lower', 'next', 'firstKey', 'lastKey', 'floorKey', 'ceilingKey', 'higherKey', 'lowerKey',
])
/** Methods that return any element, whose names say nothing about it. */
const LOOKUP_METHODS = new Set(['charAt', 'get', 'getOrDefault', 'remove', 'put', 'putIfAbsent', 'merge'])

function decapitalized(name: string): string {
  if (/^[A-Z][A-Z\d]*_[A-Z\d_]*$/.test(name)) return name.toLowerCase().replace(/_+([a-z\d]?)/g, (_, next: string) => next.toUpperCase())
  // `URLParser` reads as one word up to its last capital.
  const capitals = /^[A-Z]+(?=[A-Z][a-z]|$)/.exec(name)?.[0].length ?? 1
  return name.slice(0, capitals).toLowerCase() + name.slice(capitals)
}

/** `nums` holds a `num`; null when the name is not a plural. */
function singular(name: string): string | null {
  if (/children$/i.test(name)) return name.slice(0, -3)
  if (/indices$/i.test(name)) return `${name.slice(0, -4)}ex`
  if (/[a-z]{2}ies$/.test(name)) return `${name.slice(0, -3)}y`
  if (/(?:ch|sh|x|ss)es$/.test(name)) return name.slice(0, -2)
  // Not `ans`, `status`, or `class`.
  return name.length > 3 && /[a-z][^sui\W\d]s$/.test(name) ? name.slice(0, -1) : null
}

function typeName(code: JavaCode, type: JavaType | null): string {
  if (!type || type.kind === 'null' || type.kind === 'void') return 'value'
  return javaTypeBasedName(code.types.format(type))
}

/** What an expression is called, before it is made unique. */
export function javaExpressionName(code: JavaCode, expression: JavaOperandGroup, type: JavaType | null): string {
  const name = 'operator' in expression ? typeName(code, type) : nodeName(code, expression.operand, type)
  return /^[$A-Za-z_][$\w]*$/.test(name) && !JAVA_KEYWORDS.has(name) ? name : 'value'
}

function nodeName(code: JavaCode, node: JavaSyntaxNode, type: JavaType | null): string {
  const text = (part: JavaSyntaxNode): string => textOf(code, part)
  const elementOf = (container: JavaSyntaxNode | null): string | null => {
    const last = container?.name === 'FieldAccess' ? container.lastChild : container
    return last?.name === 'Identifier' ? singular(text(last)) : null
  }
  switch (node.name) {
    case 'ParenthesizedExpression':
    case 'CastExpression': {
      const inner = expressionChildren(node).at(-1)
      const group = inner && javaExpressionOf(code.source, inner)
      if (!group || 'operator' in group || group.operand.name === 'Identifier') return typeName(code, type)
      return nodeName(code, group.operand, type)
    }
    case 'Identifier':
      return text(node)
    case 'FieldAccess':
      return node.lastChild?.name === 'Identifier' ? decapitalized(text(node.lastChild)) : typeName(code, type)
    case 'ArrayAccess':
      return elementOf(node.firstChild) ?? typeName(code, type)
    case 'ClassLiteral':
      return 'type'
    case 'ObjectCreationExpression': {
      if (isClassLiteral(node)) return 'type'
      const created = children(node).find((child) => ['TypeName', 'GenericType', 'ScopedTypeName'].includes(child.name))
      return created ? decapitalized(text(created).replace(/<.*>/s, '').split('.').at(-1)!.trim()) : 'value'
    }
    case 'MethodInvocation': {
      const receiver = node.firstChild?.name === 'MethodName' ? null : node.firstChild
      const name = methodInvocationName(code.source, node) ?? 'value'
      const looksUp = LOOKUP_METHODS.has(name) || /^compute(?:If\w+)?$/.test(name)
      if (receiver && (looksUp || ELEMENT_METHODS.has(name))) {
        const element = elementOf(receiver)
        if (element) return element
        if (looksUp && type) return typeName(code, type)
      }
      if (type && /^(?:parse[A-Z]\w*|valueOf|of|copyOf|copyOfRange|clone)$/.test(name)) return typeName(code, type)
      if (receiver && /^(?:collect|toList)$/.test(name)) {
        // `map.values().stream().collect(…)` is still about the values.
        let source: JavaSyntaxNode | null = receiver
        while (source?.name === 'MethodInvocation' && !/^(?:s|parallelS)tream$/.test(methodInvocationName(code.source, source) ?? '')) source = source.firstChild
        const before = source?.name === 'MethodInvocation' ? source.firstChild : null
        if (before?.name === 'MethodInvocation') return nodeName(code, before, null)
        return type ? typeName(code, type) : name
      }
      const property = /^(?:get|is|has|find|create|to|compute|calculate|build|make|(?:peek|poll|remove)(?=First|Last))([A-Z]\w*)$/.exec(name)
      return property ? decapitalized(property[1]) : name
    }
    default:
      return typeName(code, type)
  }
}

/** `base`, or `base` with the first number from 2 on that makes it free. */
export function uniqueJavaName(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(`${base}${suffix}`)) suffix += 1
  return `${base}${suffix}`
}

/** The names a new variable in `container` must not take: what is visible there and what is used or declared inside. */
export function usedVariableNames(code: JavaCode, container: JavaSyntaxNode, at: number): Set<string> {
  return new Set([
    ...code.types.visibleVariables(at).map((variable) => variable.name),
    ...descendants(container, (node) => node.name === 'Definition' || (node.name === 'Identifier' && isJavaExpression(node)))
      .map((node) => textOf(code, node)),
  ])
}
