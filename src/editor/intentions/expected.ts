import { isNumeric, unboxed, type JavaType, type JavaTypeModel } from '../../java-types'
import { descendants, directChild, textOf } from './analysis'
import { argumentsOf } from './calls'
import type { JavaIntentionContext, JavaSyntaxNode } from './types'

const VOID: JavaType = { kind: 'void' }
const INT: JavaType = { kind: 'primitive', name: 'int' }
/** Checks of a fluent assertion that list the elements of their subject. */
const ELEMENT_CHECKS = new Set(['contains', 'containsExactly', 'containsExactlyInAnyOrder', 'containsOnly'])
/** Checks that take the elements as one value of the subject's type. */
const WHOLE_CHECKS = new Set(['isDeepEqualTo', 'containsExactlyElementsOf', 'containsExactlyInAnyOrderElementsOf'])

/** The type of an expression that has a value of a known type. */
export function valueType(model: JavaTypeModel, node: JavaSyntaxNode | null): JavaType | null {
  const type = node && model.typeOf(node)
  return type && type.kind !== 'void' && type.kind !== 'null' && type.kind !== 'unknown' ? type : null
}

/**
 * The type the code around an expression that nothing declares yet asks for:
 * `void` when nothing uses its value, and null when the code does not tell.
 */
export function wantedType(context: JavaIntentionContext, node: JavaSyntaxNode): JavaType | null {
  const { model } = context
  const { parent } = node
  if (!parent) return null
  const isFirst = parent.firstChild?.from === node.from
  switch (parent.name) {
    case 'ExpressionStatement': return VOID
    case 'UpdateExpression': return INT
    case 'AssignmentExpression':
      if (isFirst) return assignedType(context, parent)
      break
    case 'ArrayAccess': {
      if (!isFirst) break
      const element = wantedType(context, parent)
      return element && element.kind !== 'void' ? { kind: 'array', element } : null
    }
    case 'ForSpec':
      if (parent.parent?.name === 'EnhancedForStatement') return iteratedType(context, parent)
      // Only the condition of a `for` header has a type.
      return model.expectedTypeOf(node) ?? VOID
    case 'LambdaExpression': {
      const lambda = model.typeOf(parent) ?? model.expectedTypeOf(parent)
      if (lambda && model.functionalSignature(lambda)?.returnType.kind === 'void') return VOID
      break
    }
    case 'ArgumentList': {
      const elements = elementsType(context, parent)
      if (elements) return elements
      break
    }
    case 'MethodInvocation': {
      const list = directChild(parent, 'ArgumentList')
      const isCompared = isFirst && textOf(context.source, directChild(parent, 'MethodName') ?? node) === 'equals'
      return isCompared && list ? valueType(model, argumentsOf(list)[0] ?? null) : null
    }
    case 'ParenthesizedExpression':
      if (parent.parent?.name === 'SwitchStatement') return switchedType(context, parent.parent)
      break
  }
  const type = model.expectedTypeOf(node)
  if (!type || type.kind === 'null' || type.kind === 'unknown') {
    // Two operands that nothing declares yet have the type of the result.
    return parent.name === 'BinaryExpression' && directChild(parent, 'ArithOp') ? wantedType(context, parent) : null
  }
  // Where a value is only passed on, `int` serves as well as `Integer` and cannot be null.
  const isPassedOn = parent.name === 'ArgumentList' || parent.name === 'LambdaExpression'
  return withoutWildcards(isPassedOn ? unboxed(type) ?? type : type)
}

/** The type of `count` in `count = 3` and `count += 3`. */
function assignedType({ source, model }: JavaIntentionContext, assignment: JavaSyntaxNode): JavaType | null {
  const value = valueType(model, assignment.lastChild)
  const operator = directChild(assignment, 'AssignOp')
  const isSum = assignment.lastChild!.name === 'BinaryExpression' && isNumeric(value)
  if (!value || !operator || (textOf(source, operator) === '=' && !isSum)) return value
  const primitive = unboxed(value)
  return isNumeric(primitive) && ['byte', 'short', 'char'].includes(primitive.name) ? INT : primitive ?? value
}

/** The type of the constants that the cases of a `switch` name. */
function switchedType({ model }: JavaIntentionContext, statement: JavaSyntaxNode): JavaType | null {
  const [label] = descendants(statement, (node) => node.name === 'SwitchLabel' && node.firstChild?.name === 'case')
  return valueType(model, label?.firstChild?.nextSibling ?? null)
}

/** `for (int value : values)` reads an array, and `for (String value : values)` a list. */
function iteratedType({ model }: JavaIntentionContext, spec: JavaSyntaxNode): JavaType | null {
  const variable = directChild(spec, 'Definition')
  const element = variable && model.variableOf(variable)?.type
  return element ? sequenceOf(model, element, spec.from) : null
}

function sequenceOf(model: JavaTypeModel, element: JavaType, position: number): JavaType | null {
  if (element.kind === 'primitive') return { kind: 'array', element }
  const list = model.resolveType('java.util.List', position)
  return list?.kind === 'class' ? { ...list, args: [element] } : null
}

/** `assertThat(values).containsExactly(1, 2)`: an `int[]` for plain numbers, otherwise a list. */
function elementsType({ source, model }: JavaIntentionContext, argumentList: JavaSyntaxNode): JavaType | null {
  const subject = argumentList.parent
  const check = subject?.parent
  if (!subject || check?.name !== 'MethodInvocation' || check.firstChild?.from !== subject.from) return null
  const [asserted, checked] = [subject, check].map((call) => textOf(source, directChild(call, 'MethodName') ?? call)) as [string, string]
  const list = directChild(check, 'ArgumentList')
  const isWhole = WHOLE_CHECKS.has(checked)
  if (asserted !== 'assertThat' || !list || !(isWhole || ELEMENT_CHECKS.has(checked))) return null
  const elements = argumentsOf(list)
  const first = valueType(model, elements[0] ?? null)
  if (!first || isWhole) return first
  return first.kind === 'array' && elements.length === 1 ? first : sequenceOf(model, first, argumentList.from)
}

/** `Collection<? extends Integer>` as a type to declare: `Collection<Integer>`. */
function withoutWildcards(type: JavaType): JavaType {
  if (type.kind === 'array') return { ...type, element: withoutWildcards(type.element) }
  if (type.kind !== 'class') return type
  return { ...type, args: type.args.map((arg) => withoutWildcards(arg.kind === 'wildcard' && arg.bound ? arg.bound : arg)) }
}
