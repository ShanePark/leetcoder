import { erasure, isNumeric, unboxed, type JavaType } from '../../java-types'
import { JAVA_PRECEDENCE, javaExpressionPrecedence } from '../../java-refactor/operators'
import { children, descendants, directChild, lineEnd, lineStart, nearestAncestor, textOf } from './analysis'
import { allCalls, candidatesOf } from './calls'
import { importChanges, planEdits } from './edits'
import { valueType } from './expected'
import { fixesTypeErrors, isMisplaced, isValuePlace, iterationMismatch, mismatchAt, returningFunction, type JavaTypeMismatch } from './mismatches'
import { hasForeignVariable, writtenType } from './signature'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

/** The nodes a cursor may mean: those around it, the smallest first, then the others on its line. */
function nodesAt({ source, root, position }: JavaIntentionContext, test: (node: JavaSyntaxNode) => boolean): JavaSyntaxNode[] {
  const from = lineStart(source, position)
  const to = lineEnd(source, position)
  const isAround = (node: JavaSyntaxNode): boolean => node.from <= position && position <= node.to
  const size = (node: JavaSyntaxNode): number => node.to - node.from
  return descendants(root, (node) => (isAround(node) || (from <= node.from && node.from < to)) && test(node))
    .sort((left, right) => Number(isAround(right)) - Number(isAround(left))
      || (isAround(left) ? size(left) - size(right) : left.from - right.from))
}

/** Fixes for a value that does not have the type its place asks for. The second list belongs at the end of the menu. */
export function typeFixes(context: JavaIntentionContext): { fixes: JavaIntention[]; last: JavaIntention[] } {
  const { source } = context
  for (const node of nodesAt(context, (candidate) => ['ForSpec', 'FieldAccess', 'MethodInvocation'].includes(candidate.name) || isValuePlace(source, candidate))) {
    const change = node.name === 'ForSpec' && node.parent?.name === 'EnhancedForStatement' ? changeIterationVariable(context, node) : replaceSize(context, node)
    if (change) return { fixes: [change], last: [] }
    if (!isValuePlace(source, node)) continue
    const returned = changeReturnType(context, node)
    const mismatch = mismatchAt(context, node)
    if (!mismatch && !returned) continue
    const fixes = mismatch ? [convertValue(context, mismatch), changeVariable(context, mismatch)] : []
    return {
      fixes: [...fixes, returned?.isEntry ? null : returned?.action].filter((fix): fix is JavaIntention => Boolean(fix)),
      last: returned?.isEntry ? [returned.action] : [],
    }
  }
  return { fixes: [], last: [] }
}

/** `word.length` for a string, `nums.length()` for an array, and `list.length()`: each of them has its own way to say its size. */
function replaceSize({ source, model }: JavaIntentionContext, node: JavaSyntaxNode): JavaIntention | null {
  const name = node.name === 'FieldAccess' ? node.lastChild : node.name === 'MethodInvocation' ? directChild(node, 'MethodName') : null
  const receiver = node.firstChild!
  if (!name || name.from === receiver.from || !/^(?:length|size)(?:\s*\(\s*\))?$/.test(source.slice(name.from, node.to))) return null
  const type = valueType(model, receiver)
  if (!type || valueType(model, node)) return null
  const size = type.kind === 'array' ? 'length'
    : model.asSuper(type, 'java.lang.CharSequence') ? 'length()'
      : ['java.util.Collection', 'java.util.Map'].some((name) => model.asSuper(type, name)) ? 'size()' : null
  return size && {
    id: 'replace-size',
    label: `Replace with '${size}'`,
    detail: `${textOf(source, receiver)}.${size}`,
    anchor: node.from,
    plan: planEdits(source, [{ from: name.from, to: node.to, insert: size }], { selection: { from: node.to, to: node.to } }),
  }
}

/** `new long[n]` for `new int[n]`, with as many dimensions. */
function arrayCreation({ source, model }: JavaIntentionContext, { node, actual, wanted }: JavaTypeMismatch): string | null {
  let [from, to] = [actual, wanted]
  while (from.kind === 'array' && to.kind === 'array') [from, to] = [from.element, to.element]
  const written = node.name === 'ArrayCreationExpression' ? children(node).find((child) => child.name !== 'new' && child.name !== 'Dimension') : null
  // There are no arrays of `T` or `List<String>`.
  if (!written || from.kind === 'array' || !(to.kind === 'primitive' || (to.kind === 'class' && to.args.length === 0))) return null
  if (directChild(node, 'ArrayInitializer') && model.isAssignable(from, to) !== true) return null
  return source.slice(node.from, written.from) + model.format(to, node.from) + source.slice(written.to, node.to)
}

/** `'a'` for `"a"`, and the reverse. */
function otherLiteral(source: string, { node, wanted }: JavaTypeMismatch): string | null {
  const text = textOf(source, node)
  if (node.name === 'StringLiteral' && unboxed(wanted)?.name === 'char') {
    const [, character] = /^"(\\[^u]|[^"\\])"$/.exec(text) ?? []
    return character ? `'${character === "'" ? "\\'" : character}'` : null
  }
  const isString = wanted.kind === 'class' && wanted.name === 'java.lang.String'
  return node.name === 'CharacterLiteral' && isString ? `"${text === `'"'` ? '\\"' : text.slice(1, -1)}"` : null
}

const UNBOXING_STREAMS: Readonly<Record<string, string>> = {
  int: 'mapToInt(Integer::intValue)', long: 'mapToLong(Long::longValue)', double: 'mapToDouble(Double::doubleValue)',
}

/** `list.toArray(new int[0][])` for a list of arrays, or for its `toArray()`, which makes an `Object[]`. */
function collectionToArray({ source, model }: JavaIntentionContext, { node, wanted }: JavaTypeMismatch): string | null {
  const isCall = node.name === 'MethodInvocation' && /\.\s*toArray\s*\(\s*\)$/.test(textOf(source, node))
  const collection = isCall ? node.firstChild! : node
  const type = valueType(model, collection)
  const supertype = type && model.asSuper(type, 'java.util.Collection')
  const element = supertype?.kind === 'class' ? supertype.args[0] : undefined
  if (wanted.kind !== 'array' || !element) return null
  const text = textOf(source, collection)
  const receiver = javaExpressionPrecedence(source, collection) < JAVA_PRECEDENCE.primary ? `(${text})` : text
  if (wanted.element.kind === 'primitive') {
    const stream = unboxed(element)?.name === wanted.element.name && UNBOXING_STREAMS[wanted.element.name]
    return stream ? `${receiver}.stream().${stream}.toArray()` : null
  }
  const array = erasure(wanted)
  if (!model.isAssignable(element, wanted.element) || !model.isAssignable(array, wanted)) return null
  return `${receiver}.toArray(new ${model.format(array, node.from).replace('[]', '[0]')})`
}

const PARSERS: Readonly<Record<string, string>> = {
  int: 'Integer.parseInt', long: 'Long.parseLong', double: 'Double.parseDouble', boolean: 'Boolean.parseBoolean',
}

/** Convert a value where it stands: another literal or array, a cast, `String.valueOf`, or a parse method. */
function convertValue(context: JavaIntentionContext, mismatch: JavaTypeMismatch): JavaIntention | null {
  const { source, model } = context
  const { node, actual, wanted } = mismatch
  const text = textOf(source, node)
  const converted = (label: string, insert: string): JavaIntention => {
    const change = { from: node.from, to: node.to, insert }
    return {
      id: 'convert-value',
      label,
      detail: insert.includes('\n') ? undefined : insert,
      anchor: node.from,
      plan: planEdits(source, [change], { selection: { change, from: insert.length, to: insert.length } }),
    }
  }
  const literal = otherLiteral(source, mismatch)
  if (literal) return converted(`Replace with a ${node.name === 'StringLiteral' ? 'character' : 'string'} literal`, literal)
  if (node.parent!.name === 'BinaryExpression') return null
  const creation = arrayCreation(context, mismatch)
  if (creation) return converted(`Create '${model.format(wanted, node.from)}' instead`, creation)
  const array = collectionToArray(context, mismatch)
  if (array) return converted("Convert with 'toArray()'", array)
  const operand = (precedence: number): string => (javaExpressionPrecedence(source, node) < precedence ? `(${text})` : text)
  const isClass = (type: JavaType, ...names: string[]): boolean => type.kind === 'class' && names.includes(type.name)
  const isNarrower = wanted.kind !== 'primitive' && actual.kind !== 'primitive' && model.isAssignable(wanted, actual) === true
  if (isClass(wanted, 'java.lang.String') && !isNarrower) {
    return isClass(actual, 'java.lang.StringBuilder', 'java.lang.StringBuffer')
      ? converted("Call 'toString()'", `${operand(JAVA_PRECEDENCE.primary)}.toString()`)
      : converted("Wrap with 'String.valueOf()'", `String.valueOf(${text})`)
  }
  const target = unboxed(wanted)
  if (isClass(actual, 'java.lang.String')) {
    const parse = target && PARSERS[target.name]
    return parse ? converted(`Wrap with '${parse}()'`, `${parse}(${text})`) : null
  }
  if (isNumeric(target) && isNumeric(unboxed(actual))) {
    if (target.name === 'long' && node.name === 'IntegerLiteral') return converted("Convert to a 'long' literal", `${text}L`)
    return converted(`Cast to '${target.name}'`, `(${target.name}) ${operand(JAVA_PRECEDENCE.unary)}`)
  }
  const name = isNarrower ? model.format(wanted, node.from) : ''
  return isNarrower ? converted(`Cast to '${name}'`, `(${name}) ${operand(JAVA_PRECEDENCE.postfix)}`) : null
}

/** Replace a written type when that leaves no value in a place it does not fit. */
function retype(
  context: JavaIntentionContext,
  written: JavaSyntaxNode,
  type: JavaType,
  label: (type: string) => string,
  anchor: number,
): JavaIntention | null {
  const { source, model } = context
  if (textOf(source, written) === 'var' || hasForeignVariable(model, type, written.from)) return null
  const text = model.format(type, written.from)
  const change = { from: written.from, to: written.to, insert: text }
  const changes = [change, ...importChanges(source, model.importsFor(type, written.from))]
  if (!fixesTypeErrors(context, changes)) return null
  return {
    id: 'change-type',
    label: label(text),
    anchor,
    plan: planEdits(source, changes, { selection: { change, from: text.length, to: text.length } }),
  }
}

/** Give the variable that a value is stored in the type of the value. */
function changeVariable(context: JavaIntentionContext, { node, actual }: JavaTypeMismatch): JavaIntention | null {
  const { model, root } = context
  const parent = node.parent!
  const name = parent.name === 'VariableDeclarator' ? directChild(parent, 'Definition')
    : parent.name === 'AssignmentExpression' ? parent.firstChild : null
  const variable = name && model.variableOf(name)
  if (!variable?.declaration) return null
  const owner = root.resolveInner(variable.declaration.from, 1).parent
  const declaration = owner?.name === 'VariableDeclarator' ? owner.parent : owner
  const written = declaration && ['LocalVariableDeclaration', 'FieldDeclaration', 'FormalParameter'].includes(declaration.name)
    ? writtenType(declaration) : null
  return written && retype(context, written, actual, (type) => `Change type of '${variable.name}' to '${type}'`, node.from)
}

function changeIterationVariable(context: JavaIntentionContext, spec: JavaSyntaxNode): JavaIntention | null {
  const element = iterationMismatch(context, spec)
  const definition = directChild(spec, 'Definition')
  const written = definition && writtenType(spec)
  return element && written
    ? retype(context, written, element, (type) => `Change type of '${textOf(context.source, definition)}' to '${type}'`, definition.from)
    : null
}

/** Give a method the type of a value it returns. */
function changeReturnType(context: JavaIntentionContext, node: JavaSyntaxNode): { action: JavaIntention; isEntry: boolean } | null {
  const { source, model } = context
  if (node.parent?.name !== 'ReturnStatement') return null
  const declaration = returningFunction(node)
  const definition = declaration?.name === 'MethodDeclaration' ? directChild(declaration, 'Definition') : null
  const method = definition && model.methodOf(definition)
  const actual = valueType(model, node)
  if (!declaration || !definition || !method || !actual || model.superMethods(method).length > 0) return null
  if (!isMisplaced(context, node)) return null
  const written = children(declaration).filter((child) => child.to <= definition.from
    && child.name !== 'Modifiers' && child.name !== 'TypeParameters').at(-1)
  const action = written && retype(context, written, actual, (type) => `Make '${method.name}()' return '${type}'`, node.from)
  return action ? { action, isEntry: isEntryMethod(context, declaration, definition) } : null
}

/** Whether a node is in a test method. */
export function isInTest(source: string, node: JavaSyntaxNode): boolean {
  const method = nearestAncestor(node, new Set(['MethodDeclaration']))
  const modifiers = method && directChild(method, 'Modifiers')
  return modifiers !== null && /@\w*Test\b/.test(textOf(source, modifiers))
}

/** The public method that the tests call has the signature the problem asks for. */
function isEntryMethod(context: JavaIntentionContext, declaration: JavaSyntaxNode, definition: JavaSyntaxNode): boolean {
  const { source, model } = context
  const modifiers = directChild(declaration, 'Modifiers')
  if (!modifiers || !/\bpublic\b/.test(textOf(source, modifiers))) return false
  return allCalls(context).some((call) => call.name === textOf(source, definition) && isInTest(source, call.node)
    && candidatesOf(model, call).some((method) => method.declaration?.from === definition.from))
}
