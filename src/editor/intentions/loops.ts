import { loopVariableName } from '../../completions/loop-names'
import type { JavaType } from '../../java-types'
import { children, descendants, directChild, lineBreakFor, nearestAncestor, statementEnd, textOf, TYPE_BODIES } from './analysis'
import { argumentsOf } from './calls'
import { memberAround } from './create-member'
import { importChanges, planEdits, type EditedRange } from './edits'
import { valueType } from './expected'
import { freeName } from './naming'
import { isInside, writtenType } from './signature'
import { enclosingNode, hasComment, headerEnd, indentationAt, isCleanlyParsed, loopParts, movedText, parts, statementsIn } from './statements'
import type { JavaIntention, JavaIntentionChange, JavaIntentionContext, JavaSyntaxNode } from './types'

/** How an indexed loop reads an element of what it runs over. */
interface Sequence {
  text: string
  type: JavaType
  kind: 'array' | 'list' | 'string'
}

const CHAR: JavaType = { kind: 'primitive', name: 'char' }
/** Code whose value another run may change. */
const EVALUATED = new Set(['MethodInvocation', 'ObjectCreationExpression', 'ArrayCreationExpression', 'AssignmentExpression', 'UpdateExpression'])

function sequenceOf({ source, model }: JavaIntentionContext, node: JavaSyntaxNode): Sequence | null {
  const type = valueType(model, node)
  if (!type || descendants(node, (child) => EVALUATED.has(child.name)).length > 0) return null
  const kind = type.kind === 'array' ? 'array'
    : model.asSuper(type, 'java.util.List') ? 'list'
      : type.kind === 'class' && type.name === 'java.lang.String' ? 'string' : null
  return kind && { text: textOf(source, node), type, kind }
}

/** The receiver and name of a call without a receiver chain of its own, such as `nums.size`. */
function called(source: string, node: JavaSyntaxNode): { receiver: JavaSyntaxNode; name: string; arguments: JavaSyntaxNode[] } | null {
  const name = node.name === 'MethodInvocation' ? directChild(node, 'MethodName') : null
  const list = directChild(node, 'ArgumentList')
  const receiver = node.firstChild
  return name && list && receiver && receiver.from !== name.from
    ? { receiver, name: textOf(source, name), arguments: argumentsOf(list) } : null
}

/** What `i < nums.length`, `i < list.size()`, or `i < word.length()` counts through. */
function countedSequence(context: JavaIntentionContext, bound: JavaSyntaxNode): Sequence | null {
  const { source } = context
  if (bound.name === 'FieldAccess' && bound.lastChild && textOf(source, bound.lastChild) === 'length') {
    const sequence = sequenceOf(context, bound.firstChild!)
    return sequence?.kind === 'array' ? sequence : null
  }
  const call = called(source, bound)
  const sequence = call && call.arguments.length === 0 ? sequenceOf(context, call.receiver) : null
  return sequence && ((sequence.kind === 'list' && call!.name === 'size') || (sequence.kind === 'string' && call!.name === 'length'))
    ? sequence : null
}

/** Whether a node reads the element at `index`, the code of an index. */
function isElementRead({ source }: JavaIntentionContext, node: JavaSyntaxNode, { text, kind }: Sequence, index: string): boolean {
  if (kind === 'array') {
    const [array, , position] = parts(node)
    const assigned = node.parent?.name === 'UpdateExpression'
      || (node.parent?.name === 'AssignmentExpression' && node.parent.firstChild!.from === node.from)
    return node.name === 'ArrayAccess' && !assigned && textOf(source, array!) === text && textOf(source, position!) === index
  }
  const call = called(source, node)
  return call !== null && call.name === (kind === 'list' ? 'get' : 'charAt') && textOf(source, call.receiver) === text
    && call.arguments.length === 1 && textOf(source, call.arguments[0]!) === index
}

/** Whether a loop body may change the sequence it runs over, or let other code do it. */
function mayChange(context: JavaIntentionContext, body: JavaSyntaxNode, { text, kind }: Sequence): boolean {
  const { source } = context
  const roots = new Set(text.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu))
  const isSequence = (node: JavaSyntaxNode | null | undefined): boolean => Boolean(node) && textOf(source, node!) === text
  return descendants(body, (node) => {
    if (node.name === 'AssignmentExpression' || node.name === 'UpdateExpression') {
      const target = node.name === 'UpdateExpression' ? children(node).find((child) => child.name !== 'UpdateOp') : node.firstChild
      if (target?.name === 'ArrayAccess') return kind === 'array' && isSequence(target.firstChild)
      return target !== undefined && target !== null && roots.has(textOf(source, target).replace(/^this\./, ''))
    }
    if (kind === 'string') return false
    if (node.name === 'ArgumentList' && argumentsOf(node).some(isSequence)) return true
    const call = kind === 'list' ? called(source, node) : null
    return call !== null && isSequence(call.receiver) && /^(?:add|remove|retain|set|sort|clear|replace|poll|pop|push|offer)/.test(call.name)
  }).length > 0
}

/** Every name that code in the member around a loop uses, so that a new one cannot hide it. */
function usedNames(source: string, loop: JavaSyntaxNode): Set<string> {
  const body = nearestAncestor(loop, TYPE_BODIES)
  const member = body && memberAround(loop, body)
  return new Set(member ? descendants(member, (node) => node.name === 'Identifier' || node.name === 'Definition').map((node) => textOf(source, node)) : [])
}

/** Whether a variable that starts as an element stays the same as it, so that it can stand for every read of the element. */
function holdsElement({ source, model }: JavaIntentionContext, body: JavaSyntaxNode, declarator: JavaSyntaxNode, type: string): boolean {
  const definition = directChild(declarator, 'Definition')!
  const variable = model.variableOf(definition)
  return Boolean(variable?.type) && model.format(variable!.type!, definition.from) === type && !descendants(body, (node) => (
    node.name === 'AssignmentExpression' || node.name === 'UpdateExpression'
  )).some((change) => children(change).some((target) => target.name === 'Identifier'
    && (change.name === 'UpdateExpression' || target.from === change.from) && textOf(source, target) === textOf(source, definition)))
}

/** `for (int i = 0; i < nums.length; i++)` over reads of `nums[i]` -> `for (int num : nums)`. */
function toEnhanced(context: JavaIntentionContext, loop: JavaSyntaxNode, header: JavaSyntaxNode, body: JavaSyntaxNode): JavaIntention | null {
  const { source, model } = context
  const [declaration, condition, , update, ...others] = parts(header).slice(1, -1)
  const [declarator, ...more] = declaration?.getChildren('VariableDeclarator') ?? []
  const [definition, , start] = declarator ? parts(declarator) : []
  if (declaration?.name !== 'LocalVariableDeclaration' || !definition || !start || more.length > 0 || others.length > 0) return null
  const index = textOf(source, definition)
  const isStep = update !== undefined && [`${index}++`, `++${index}`, `${index}+=1`].includes(textOf(source, update).replace(/\s/g, ''))
  if (textOf(source, start) !== '0' || condition?.name !== 'BinaryExpression' || !isStep) return null
  const [counter, operator, bound] = parts(condition)
  const sequence = bound && countedSequence(context, bound)
  if (!sequence || textOf(source, counter!) !== index || textOf(source, operator!) !== '<' || mayChange(context, body, sequence)) return null

  const uses = descendants(body, (node) => node.name === 'Identifier' && textOf(source, node) === index
    && model.variableOf(node)?.declaration?.from === definition.from)
  const reads = descendants(body, (node) => isElementRead(context, node, sequence, index))
  if (reads.length === 0 || !uses.every((use) => reads.some((read) => isInside(use, read)))) return null

  // `int num = nums[i];` at the start of the body already names the element.
  const [first] = statementsIn(body)
  const variable = body.name === 'Block' && first?.name === 'LocalVariableDeclaration' ? directChild(first, 'VariableDeclarator') : null
  const element = sequence.kind === 'string' ? CHAR : model.iterableElement(sequence.type)
  if (!element) return null
  const type = model.format(element, loop.from)
  const isNamed = variable !== null && writtenType(first!) !== null && variable.lastChild!.from === reads[0]!.from
    && variable.lastChild!.to === reads[0]!.to && (reads.length === 1 || holdsElement(context, body, variable, type))
  const taken = usedNames(source, loop)
  // The new variable may take the name of the index, unless the body has another use for it, such as a field of a class in it.
  const isIndexGone = descendants(body, (node) => (node.name === 'Identifier' || node.name === 'Definition') && textOf(source, node) === index)
    .every((use) => reads.some((read) => isInside(use, read)))
  if (isIndexGone) taken.delete(index)
  const name = isNamed
    ? textOf(source, directChild(variable!, 'Definition')!)
    : freeName(loopVariableName(sequence.text, type), (candidate) => taken.has(candidate))
  const declared = isNamed ? source.slice(first!.from, variable!.from) : `${type} `
  const iterated = sequence.kind === 'string' ? `${sequence.text}.toCharArray()` : sequence.text
  const change = { from: header.from + 1, to: header.to - 1, insert: `${declared}${name} : ${iterated}` }
  const rest: JavaIntentionChange[] = (isNamed ? reads.slice(1) : reads).map((read) => ({ from: read.from, to: read.to, insert: name }))
  if (isNamed) {
    // What follows on the line takes the place of the statement. Without it, the line goes too.
    const end = statementEnd(source, first!)
    const before = /\n?[ \t]*$/.exec(source.slice(0, first!.from))![0].length
    const after = before > 0 ? /^[ \t]*/.exec(source.slice(end))![0].length : 0
    const endsLine = /^(?:\r?\n|$)/.test(source.slice(end + after))
    rest.unshift({ from: first!.from - (endsLine ? before : 0), to: end + after, insert: '' })
  }
  const range = (other: JavaIntentionChange, from = 0): EditedRange => ({ change: other, from, to: from + name.length })
  const primary = range(change, declared.length)
  const existing = isNamed ? descendants(body, (node) => node.name === 'Identifier' && textOf(source, node) === name
    && model.variableOf(node)?.declaration?.from === directChild(variable!, 'Definition')!.from) : []
  return {
    id: 'convert-loop',
    label: "Replace with enhanced 'for'",
    detail: `for (${change.insert})`,
    anchor: loop.from,
    plan: planEdits(source, [change, ...rest, ...importChanges(source, isNamed ? [] : model.importsFor(element, loop.from))], {
      selection: primary,
      linked: { ranges: [primary, ...existing, ...rest.filter(({ insert }) => insert).map((other) => range(other))], primary },
    }),
  }
}

/** `for (int num : nums)` -> a loop with an index, where `num` becomes a local variable. */
function toIndexed(context: JavaIntentionContext, loop: JavaSyntaxNode, header: JavaSyntaxNode, body: JavaSyntaxNode): JavaIntention | null {
  const { source, model } = context
  const definition = directChild(header, 'Definition')
  const iterated = parts(header).slice(1, -1).at(-1)
  if (!definition || !iterated || iterated.from <= definition.to) return null
  const characters = called(source, iterated)
  const isCharacters = characters?.name === 'toCharArray' && characters.arguments.length === 0
  const sequence = sequenceOf(context, isCharacters ? characters.receiver : iterated)
  if (!sequence || (sequence.kind === 'string') !== isCharacters || mayChange(context, body, sequence)) return null
  const taken = usedNames(source, loop)
  for (const { name } of model.visibleVariables(loop.from)) taken.add(name)
  const name = ['i', 'j', 'k'].find((candidate) => !taken.has(candidate)) ?? freeName('i', (candidate) => taken.has(candidate))
  const { text, kind } = sequence
  const size = { array: '.length', list: '.size()', string: '.length()' }[kind]
  const [open, close] = { array: ['[', ']'], list: ['.get(', ')'], string: ['.charAt(', ')'] }[kind] as [string, string]
  const start = `int ${name} = 0; ${name}`
  const change = { from: header.from + 1, to: header.to - 1, insert: `${start} < ${text}${size}; ${name}++` }
  const read = `${source.slice(header.from + 1, definition.to).trimStart()} = ${text}${open}`
  const lineBreak = lineBreakFor(source)
  const { indent, inner } = indentationAt(source, loop)
  const isBlock = body.name === 'Block'
  const moved = isBlock ? '' : movedText(source, body.from, body.to, inner)
  if (moved === null) return null
  const isInline = isBlock && !textOf(source, body).includes('\n')
  const comment = source.slice(header.to, body.from).trim()
  const added = isBlock
    ? { from: body.from + 1, to: body.from + 1, insert: isInline ? ` ${read}${name}${close};` : `${lineBreak}${inner}${read}${name}${close};` }
    : { from: header.to, to: statementEnd(source, body), insert: `${comment ? ` { ${comment}` : ' {'}${lineBreak}${inner}${read}${name}${close};${lineBreak}${inner}${moved}${lineBreak}${indent}}` }
  const places: EditedRange[] = [
    ...[4, start.length - name.length, change.insert.length - 2 - name.length].map((from) => ({ change, from, to: from + name.length })),
    { change: added, from: added.insert.indexOf(read) + read.length, to: added.insert.indexOf(read) + read.length + name.length },
  ]
  return {
    id: 'convert-loop',
    label: "Replace with indexed 'for'",
    detail: `for (${change.insert})`,
    anchor: loop.from,
    plan: planEdits(source, [change, added], { selection: places[0]!, linked: { ranges: places, primary: places[0]! } }),
  }
}

/** Switch between a loop with an index and one over the elements, from anywhere in its header. */
export function loopIntention(context: JavaIntentionContext): JavaIntention | null {
  const { position } = context
  const loop = enclosingNode(context, (node) => {
    const found = node.name === 'ForStatement' || node.name === 'EnhancedForStatement' ? loopParts(node) : null
    return Boolean(found?.header) && node.from <= position && position <= headerEnd(found!.header!, found!.body)
  })
  const { header, body } = (loop && loopParts(loop)) ?? {}
  if (!loop || !header || !body || hasComment(header) || !isCleanlyParsed(context, loop)) return null
  return (loop.name === 'ForStatement' ? toEnhanced : toIndexed)(context, loop, header, body)
}
