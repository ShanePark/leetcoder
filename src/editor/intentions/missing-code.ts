import { sameType } from '../../java-types'
import { children, directChild, leadingIndent, lineBreakFor, nearestAncestor, statementEnd } from './analysis'
import { canCompleteNormally } from './flow'
import { defaultValueOf } from './render'
import { indentationAt, isCleanlyParsed, SEQUENCE_NODES } from './statements'
import type { JavaIntention, JavaIntentionContext, JavaProblem, JavaSyntaxNode } from './types'

/** `int count;` reported as possibly unassigned -> `int count = 0;`. */
export function initializeVariable(
  { source, root, model, position }: JavaIntentionContext,
  problems: readonly JavaProblem[],
): JavaIntention | null {
  const lineOf = (offset: number): number => source.slice(0, offset).split('\n').length
  for (const problem of problems) {
    const name = /^variable (\S+) might not have been initialized/.exec(problem.message.trim())?.[1]
    // The message describes the text it was reported on, which may have changed.
    if (!name || source.slice(problem.from, problem.to) !== name || lineOf(problem.from) !== lineOf(position)) continue
    const declarator = localDeclarator(source, root.resolveInner(problem.from, 1), name)
    const declaration = declarator?.parent
    if (!declarator || !declaration || directChild(declarator, 'AssignOp')) continue
    const modifiers = directChild(declaration, 'Modifiers')
    if (modifiers && /\bfinal\b/.test(source.slice(modifiers.from, modifiers.to))) continue
    const declared = model.variableOf(directChild(declarator, 'Definition')!)?.type
    const type = declared && model.format(declared, declarator.from)
    const value = type && defaultValueOf(type)
    if (!value) continue
    const from = declarator.to + ' = '.length
    return {
      id: 'initialize-variable',
      label: `Initialize variable '${name}'`,
      detail: `${type} ${name} = ${value};`,
      anchor: problem.from,
      plan: {
        source,
        changes: [{ from: declarator.to, to: declarator.to, insert: ` = ${value}` }],
        selection: { from, to: from + value.length },
      },
    }
  }
  return null
}

/** The declarator of the local variable a name refers to at a node. */
function localDeclarator(source: string, node: JavaSyntaxNode, name: string): JavaSyntaxNode | null {
  for (let current: JavaSyntaxNode | null = node; current?.parent; current = current.parent) {
    if (!SEQUENCE_NODES.has(current.parent.name)) continue
    for (let sibling = current.prevSibling; sibling; sibling = sibling.prevSibling) {
      if (sibling.name !== 'LocalVariableDeclaration') continue
      const match = sibling.getChildren('VariableDeclarator').find((declarator) => {
        const definition = directChild(declarator, 'Definition')
        return definition && source.slice(definition.from, definition.to) === name
      })
      if (match) return match
    }
  }
  return null
}

/** Add the `return` a method lacks, with the cursor behind its last statement. */
export function addReturn(context: JavaIntentionContext): JavaIntention | null {
  const { source, root, model, cursor } = context
  // In front of the closing brace, the brace tells which method is meant.
  const brace = /^[ \t]*\}/.exec(source.slice(cursor))?.[0] ?? ''
  const method = nearestAncestor(root.resolveInner(cursor + brace.length, -1), new Set(['MethodDeclaration']))
  const body = method && directChild(method, 'Block')
  const definition = method && directChild(method, 'Definition')
  if (!method || !body || !definition || directChild(method, 'void')) return null
  const last = children(body).at(-2)
  const end = last && statementEnd(source, last)
  if (!last || !end || !isCleanlyParsed(context, method, last) || cursor < end || !canCompleteNormally(source, body)) return null
  const type = model.methodOf(definition)?.returnType
  if (!type || type.kind === 'void') return null
  // The first local variable of that type is likely the result, otherwise the first parameter.
  const candidates = model.visibleVariables(end).filter((variable) => variable.kind !== 'field' && variable.declaration
    && method.from < variable.declaration.from && variable.type && sameType(variable.type, type) && (variable.kind === 'parameter' || variable.hasInitializer))
    .sort((left, right) => Number(left.kind === 'parameter') - Number(right.kind === 'parameter') || left.declaration!.from - right.declaration!.from)
  const value = candidates[0]?.name ?? defaultValueOf(model.format(type, method.from))!
  const statement = `return ${value};`
  const close = body.to - 1
  const { inner } = indentationAt(source, method)
  const before = source.slice(body.from, close).includes('\n') ? lineBreakFor(source) + inner : ' '
  const after = before === ' ' ? ' ' : lineBreakFor(source) + leadingIndent(source, method.from)
  const from = end + before.length + 'return '.length
  return {
    id: 'add-return',
    label: "Add 'return' statement",
    detail: statement,
    anchor: close,
    plan: {
      source,
      changes: [{ from: end, to: close, insert: before + statement + after }],
      selection: { from, to: from + value.length },
    },
  }
}
