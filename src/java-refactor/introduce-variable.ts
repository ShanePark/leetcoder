import type { JavaTypeModel } from '../java-types'
import type { JavaRange, JavaRefactorChange, JavaRefusal, JavaSyntaxNode } from './types'
import { STATEMENT_NODES, children, descendants, forHeaderPart, lineStart, methodInvocationName, statementEnd, trailingComment } from './syntax'
import {
  collectJavaExpressions,
  enclosingJavaCallable,
  isMember,
  javaTypeText,
  readJavaCode,
  textOf,
  variableAt,
  whyUnreadable,
  type JavaCode,
  type JavaFile,
} from './scope'
import {
  COMMENTS,
  LOOPS,
  STATEMENT_LISTS,
  TYPE_MEMBERS,
  covers,
  isHeader,
  isNameOnly,
  javaExpressionsNear,
  javaTargetOf,
  nodeAround,
  sameRange,
  selectedJavaExpression,
  spacedText,
  startsLine,
  typeOfTarget,
  whyExpressionStays,
  type JavaTarget,
} from './selection'
import { createJavaEvaluation, hasSideEffects, readsSharedState, type JavaEffects, type JavaEvaluation } from './evaluation'
import { javaExpressionName, uniqueJavaName, usedVariableNames } from './names'
import { layOutJavaDraft, lineColumn, type JavaDraft } from './layout'

export interface JavaVariableIntroduction {
  changes: JavaRefactorChange[]
  name: string
  /** The declared type, or `var` when it is not known. */
  type: string
  /** The declaration's name and its uses in post-change coordinates, ascending. */
  nameRanges: JavaRange[]
}

const SELECT_EXPRESSION = 'Select an expression to introduce a variable.'

/**
 * Where the declaration goes: before a statement in a list, or into a body
 * without braces, which gets them. The expression of a lambda and the code of
 * a `case … ->` have to become a block as well.
 */
interface Slot {
  kind: 'list' | 'body' | 'lambda' | 'case'
  statement: JavaSyntaxNode
  /** The code in which the variable can be used. */
  container: JavaSyntaxNode
}

interface Placement {
  slot: Slot
  /** The `&&` at which `if (a && b)` splits into `if (a) { … if (b) }`, with the declaration in between. */
  split: JavaRange | null
}

interface Session extends JavaFile {
  evaluation: JavaEvaluation
}

function openSession(types: JavaTypeModel): Session {
  const code = readJavaCode(types)
  return { ...code, evaluation: createJavaEvaluation(code) }
}

/** The places around a node that can hold a declaration, innermost first, or the reason there is none. */
function slotsAround({ syntax }: JavaFile, node: JavaSyntaxNode): Slot[] | JavaRefusal {
  const slots: Slot[] = []
  let child = node
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (syntax.caseAt(child)) {
      if (child.name !== 'Block') slots.push({ kind: 'case', statement: child, container: child })
      break
    }
    if (STATEMENT_LISTS.has(parent.name)) {
      if (child.name === 'SwitchLabel') return { reason: 'A case label has to be a constant.' }
      if (child.name === 'ExplicitConstructorInvocation') return { reason: 'No statement can stand before this constructor call.' }
      slots.push({ kind: 'list', statement: child, container: parent })
    } else if (parent.name === 'LambdaExpression') {
      if (child.name !== 'Block') slots.push({ kind: 'lambda', statement: child, container: child })
    } else if (STATEMENT_NODES.has(child.name) && child.name !== 'Block' && (LOOPS.has(parent.name) || parent.name === 'IfStatement')) {
      slots.push({ kind: 'body', statement: child, container: child })
    } else if (TYPE_MEMBERS.has(parent.name)) break
  }
  return slots.length > 0 ? slots : { reason: 'Select an expression inside a method.' }
}

interface Guard {
  /** The construct that decides whether the expression is evaluated. */
  kind: '&&' | '||' | '?:' | 'other'
  node: JavaSyntaxNode
}

interface Context {
  guards: Guard[]
  loops: JavaSyntaxNode[]
  /** Inside a function or class body that runs at another time. */
  deferred: boolean
}

/** What stands between a statement and the code in it. */
function contextWithin(code: JavaCode, statement: JavaSyntaxNode, use: JavaTarget): Context {
  const result: Context = { guards: [], loops: [], deferred: false }
  let child: JavaRange = use
  let parent: JavaSyntaxNode | null = sameRange(use.node, use) ? use.node.parent : use.node
  for (; parent && covers(statement, parent); child = parent, parent = parent.parent) {
    const node = parent
    const parts = children(node).filter((part) => !COMMENTS.has(part.name))
    const index = parts.findIndex((part) => covers(part, child))
    const part = parts[index]
    if (!part) continue
    const guard = (kind: Guard['kind'] = 'other'): void => { result.guards.push({ kind, node }) }
    switch (node.name) {
      case 'BinaryExpression': {
        const operator = textOf(code, parts[1])
        if (index === 2 && (operator === '&&' || operator === '||')) guard(operator)
        break
      }
      case 'TernaryExpression':
        if (index > 0) guard('?:')
        break
      case 'LambdaExpression':
      case 'ClassBody':
        result.deferred = true
        break
      case 'AssertStatement':
      case 'SwitchBlock':
      case 'CatchClause':
        guard()
        break
      case 'IfStatement':
        if (part.name !== 'ParenthesizedExpression') guard()
        break
      case 'TryStatement':
      case 'TryWithResourcesStatement':
        if (node.getChild('CatchClause') && part.name !== 'FinallyClause') guard()
        break
      case 'WhileStatement':
        result.loops.push(node)
        if (part.name !== 'ParenthesizedExpression') guard()
        break
      case 'DoStatement':
        result.loops.push(node)
        if (part.name === 'ParenthesizedExpression') guard()
        break
      case 'ForStatement':
      case 'EnhancedForStatement':
        if (part.name === 'ForSpec') break
        result.loops.push(node)
        guard()
        break
      case 'ForSpec': {
        if (node.parent?.name !== 'ForStatement') break
        const section = forHeaderPart(part)
        if (section > 0) result.loops.push(node.parent)
        if (section > 1) guard()
        break
      }
    }
  }
  return result
}

function unconditional({ guards, deferred }: Context): boolean {
  return guards.length === 0 && !deferred
}

const GUARD_REASONS: Record<Guard['kind'], string> = {
  '&&': "The expression is evaluated only when the left side of '&&' is true, and evaluating it earlier could fail.",
  '||': "The expression is evaluated only when the left side of '||' is false, and evaluating it earlier could fail.",
  '?:': "The expression is evaluated only in one branch of '?:', and evaluating it earlier could fail.",
  other: 'The expression is not always evaluated, and evaluating it earlier could fail.',
}

/** The `&&` of an `if` without `else` that alone guards an expression. */
function splitOf(guards: readonly Guard[], statement: JavaSyntaxNode): JavaRange | null {
  if (guards.length !== 1 || guards[0].kind !== '&&' || statement.name !== 'IfStatement' || statement.getChild('else')) return null
  let top = guards[0].node
  while (top.parent?.name === 'BinaryExpression') top = top.parent
  if (!top.parent || !isHeader(top.parent) || top.parent.parent?.from !== statement.from) return null
  const parts = children(guards[0].node)
  return parts.length === 3 ? { from: parts[0].to, to: parts[2].from } : null
}

/** Whether code between two uses asks if a part of their expression is null, itself or through a method. */
function asksForNull({ source, evaluation }: Session, container: JavaSyntaxNode, first: JavaTarget, last: JavaTarget): boolean {
  const namesIn = (root: JavaSyntaxNode, range: JavaRange = root): string[] => (
    descendants(root, (node) => node.name === 'Identifier' && covers(range, node)).map((node) => source.slice(node.from, node.to))
  )
  const names = new Set(namesIn(first.node, first))
  return descendants(container, (node) => node.from < last.from && (node.name === 'BinaryExpression' ? node.getChild('null') !== null
    : node.name === 'MethodInvocation' && evaluation.asksForNull(node)))
    .some((question) => namesIn(question).some((name) => names.has(name)))
}

/** Find where one variable can stand for all `uses`, which hold the same expression in source order. */
function place(session: Session, uses: readonly JavaTarget[], effects: JavaEffects): Placement | JavaRefusal {
  const { evaluation } = session
  const [first] = uses
  const last = uses[uses.length - 1]
  const slots = slotsAround(session, first.node)
  if ('reason' in slots) return slots
  const slot = slots.find(({ container, statement }) => uses.every((use) => covers(container, use))
    // A variable declared in one case is not initialized in the next.
    && !(container.name === 'SwitchBlock'
      && container.getChildren('SwitchLabel').some((label) => statement.from < label.from && label.from < last.from)))
  if (!slot) return { reason: 'The occurrences have no common block.' }
  const { statement } = slot
  const unreadable = whyUnreadable(session, statement, first)
  if (unreadable) return { reason: unreadable }

  for (const name of descendants(first.node, (node) => node.name === 'Identifier' && covers(first.expression, node))) {
    const variable = variableAt(session, name)
    if (variable?.declaration && !isMember(variable) && variable.declaration.from >= statement.from
      && !covers(first.expression, variable.declaration)) {
      return { reason: `'${variable.name}' does not exist before the statement.` }
    }
  }

  const contexts = uses.map((use) => contextWithin(session, covers(statement, use) ? statement : slot.container, use))
  const loops = new Map(contexts.flatMap((context) => context.loops).map((loop) => [loop.from, loop]))
  for (const loop of loops.values()) {
    if (hasSideEffects(effects) || effects.creates) return { reason: 'The expression has to be evaluated on every iteration of the loop.' }
    if (evaluation.disturbs(evaluation.effectsOf(loop), effects)) {
      return { reason: 'The loop can change the value of the expression, so it cannot be evaluated once before the loop.' }
    }
  }
  if (uses.length > 1 && contexts.some((context) => context.deferred) && readsSharedState(effects)) {
    return { reason: 'The value can be different when the function runs.' }
  }

  const { guards } = contexts[0]
  /** The statement evaluates it anyway, as `nums.length` in `i < nums.length && j < nums.length`. */
  const isEvaluatedBefore = (): boolean => collectJavaExpressions(session.source, statement).some((other) => (
    other.to <= first.from && textOf(session, other) === textOf(session, first.expression)
      && unconditional(contextWithin(session, statement, javaTargetOf(session, other)))
  ))
  /** The other uses run the same code, so it fails before them only in a program that fails anyway, or that checks for null first. */
  const isSharedSafely = (): boolean => uses.length > 1 && effects.failsOnlyOnNull && !asksForNull(session, slot.container, first, last)
  const staysGuarded = guards.length > 0 && (hasSideEffects(effects) || (effects.mayThrow && !isEvaluatedBefore() && !isSharedSafely()))
  const split = staysGuarded && uses.every((use) => covers(statement, use)) ? splitOf(guards, statement) : null

  // Code that runs before a use, but after the variable. One use may move past a
  // call that is not known, because its own statement shows both to the reader.
  const start = split?.from ?? statement.from
  const isOneUse = uses.length === 1
  const writers = descendants(slot.container, (node) => node.from >= start && node.to <= last.from
    && ['AssignmentExpression', 'UpdateExpression', 'MethodInvocation', 'ObjectCreationExpression'].includes(node.name))
  for (const writer of writers) {
    const again = hasSideEffects(effects) && textOf(session, writer) === textOf(session, first.expression)
    if (again || evaluation.disturbs(evaluation.effectsOf(writer), effects, isOneUse)) {
      return { reason: `'${textOf(session, writer).replace(/\s+/g, ' ')}' changes the value of the expression before it is evaluated.` }
    }
  }
  if (hasSideEffects(effects)) {
    for (const part of evaluation.partsBefore(statement, first.from).filter(({ from }) => from >= start)) {
      const read = evaluation.disturbs(effects, evaluation.effectsOf(part), isOneUse)
      if (read) return { reason: `The statement reads '${textOf(session, read.node).replace(/\s+/g, ' ')}' before the expression changes it.` }
    }
  }
  if (staysGuarded && !split) return { reason: GUARD_REASONS[guards[0].kind] }
  return { slot, split }
}

/** Whether the value of a lambda's expression is returned, or null when that is not known. */
function lambdaReturns({ types }: JavaCode, body: JavaSyntaxNode): boolean | null {
  if (!['MethodInvocation', 'AssignmentExpression', 'UpdateExpression', 'ObjectCreationExpression'].includes(body.name)) return true
  if (types.typeOf(body)?.kind === 'void') return false
  const target = types.expectedTypeOf(body.parent!) ?? types.typeOf(body.parent!)
  const signature = target && types.functionalSignature(target)
  return signature ? signature.returnType.kind !== 'void' : null
}

/** Write the declaration and the uses into the code around them. */
function introductionDraft(
  code: JavaFile,
  { slot, split }: Placement,
  uses: readonly JavaTarget[],
  type: string,
  name: string,
): JavaDraft | JavaRefusal {
  const { source } = code
  const { kind, statement, container } = slot
  const [first] = uses
  const { expression } = first
  const end = statementEnd(source, statement)
  const draft: JavaDraft = { changes: [], moved: [] }
  const write = (from: number, to: number, insert: string): void => { draft.changes.push({ from, to, insert }) }
  const move = (from: number, to: number, at = from): void => { draft.moved.push({ from, to, column: lineColumn(source, at) }) }
  const declare = (from: number, to: number, before: string, after: string, names: readonly number[] = []): void => {
    const start = before.length + type.length + 1
    const value = start + name.length + 3
    const valueEnd = value + expression.to - expression.from
    draft.changes.push({
      from,
      to,
      insert: `${before}${type} ${name} = ${textOf(code, expression)};${after}`,
      names: [start, ...names.map((offset) => valueEnd + 1 + offset)],
      copied: [{ from: value, to: valueEnd, column: lineColumn(source, expression.from) }],
    })
  }
  const blank = (from: number, to: number): boolean => source.slice(from, to).trim() === ''

  const whole = sameRange(first, statement)
    || (statement.name === 'ExpressionStatement' && first.from === statement.from && /^\s*;?$/.test(source.slice(first.to, end)))
  for (const use of uses) {
    if (whole && use === first) continue
    const { insert, offset } = spacedText(source, use, name)
    draft.changes.push({ from: use.from, to: use.to, insert, names: [offset] })
  }

  if (split) {
    declare(split.from, split.to, ') {\n', '\nif (')
    move(split.to, end, statement.from)
    write(end, end, '\n}')
    return draft
  }

  if (kind === 'lambda' || kind === 'case') {
    const returns = kind === 'lambda' ? lambdaReturns(code, statement) : code.syntax.caseAt(statement) === 'value' && statement.name !== 'ThrowStatement'
    if (returns === null) return { reason: 'It is not known whether the lambda returns the value of its expression.' }
    const result = returns ? (kind === 'lambda' ? '\nreturn ' : '\nyield ') : '\n'
    const arrow = statement.from - /\s*$/.exec(source.slice(statement.parent!.from, statement.from))![0].length
    // The semicolon of a case goes into its block.
    const close = kind === 'lambda' ? end : end + /^(?:\s*;)?/.exec(source.slice(end))![0].length
    if (whole) declare(arrow, close, ' {\n', returns ? `${result}${name};\n}` : '\n}', returns ? [result.length] : [])
    else {
      declare(arrow, statement.from, ' {\n', result)
      move(statement.from, end)
      write(close, close, kind === 'lambda' ? ';\n}' : '\n}')
    }
    return draft
  }

  /** The declaration, and the statement after it unless the declaration takes its place. */
  const declareBefore = (from: number, before: string): void => {
    if (whole) declare(from, end, before + source.slice(from, statement.from).trimStart(), '')
    else {
      declare(from, statement.from, before, '\n')
      move(statement.from, end)
    }
  }

  if (kind === 'body') {
    const parts = children(statement.parent!).filter((part) => !COMMENTS.has(part.name))
    const header = parts.filter((part) => part.to <= statement.from).at(-1)!
    if (blank(header.to, statement.from)) declareBefore(header.to, ' {\n')
    else {
      write(header.to, header.to, ' {')
      declareBefore(statement.from, startsLine(source, statement.from) ? '' : '\n')
    }
    const close = end + trailingComment(source, end).length
    const next = parts.find((part) => part.from >= end)
    if (next && blank(close, next.from)) write(close, next.from, '\n} ')
    else write(close, close, '\n}')
    return draft
  }

  if (whole) declareBefore(statement.from, '')
  else if (startsLine(source, statement.from)) {
    const start = lineStart(source, statement.from)
    declare(start, start, source.slice(start, statement.from), '\n')
  } else {
    const parts = children(container).filter((part) => part.name !== '{' && part.name !== '}')
    const isOneLine = container.name !== 'SwitchBlock' && !textOf(code, container).includes('\n')
    let previous = container.from + 1
    // A block on one line gets a line for every statement.
    for (const part of parts) {
      const separated = blank(previous, part.from)
      if (sameRange(part, statement)) declareBefore(separated ? previous : part.from, '\n')
      else if (isOneLine && separated) write(previous, part.from, '\n')
      previous = part.to
    }
    if (isOneLine) write(previous, container.to - 1, '\n')
  }
  return draft
}

function introduce(session: Session, uses: readonly JavaTarget[]): JavaVariableIntroduction | JavaRefusal {
  const [{ expression }] = uses
  const placement = place(session, uses, session.evaluation.effectsOf(expression))
  if ('reason' in placement) return placement
  const { container, statement } = placement.slot
  const known = typeOfTarget(session, uses[0])
  const type = javaTypeText(session, known, statement.from) ?? 'var'
  const name = uniqueJavaName(
    javaExpressionName(session, expression, known),
    usedVariableNames(session, container, statement.from),
  )
  const draft = introductionDraft(session, placement, uses, type, name)
  return 'reason' in draft ? draft : { ...layOutJavaDraft(session.source, draft, name.length), name, type }
}

/** Why the value of an expression cannot be put in a variable, or null when it can. */
function unusableValue(code: JavaFile, target: JavaTarget): string | null {
  const reason = whyExpressionStays(code, target)
  if (reason !== null) return reason || SELECT_EXPRESSION
  if (code.syntax.unfinishedIn(target)) return whyUnreadable(code, target.node, target)
  if ('operator' in target.expression) return null
  const { operand } = target.expression
  const { parent } = operand
  const isAssignment = operand.name === 'AssignmentExpression' || operand.name === 'UpdateExpression'
  if (isAssignment && parent?.name === 'ExpressionStatement') return 'The value of the assignment is not used.'
  if (parent?.name === 'ForSpec' && parent.parent!.name === 'ForStatement' && forHeaderPart(operand) !== 1) {
    return `The value of the ${isAssignment ? 'assignment' : 'expression'} is not used.`
  }
  return code.types.typeOf(operand)?.kind === 'void'
    ? `'${methodInvocationName(code.source, operand) ?? 'The call'}' does not return a value.` : null
}

function selectedTarget(code: JavaFile, from: number, to: number): JavaTarget | JavaRefusal {
  const expression = selectedJavaExpression(code, from, to)
  if (!expression) return { reason: SELECT_EXPRESSION }
  if ('reason' in expression) return expression
  const target = javaTargetOf(code, expression)
  const reason = unusableValue(code, target)
  return reason ? { reason } : target
}

/**
 * Plan a local variable for the selected expression. `occurrences`, from
 * `findJavaExpressionOccurrences`, are replaced along with it.
 */
export function planJavaVariableIntroduction(
  types: JavaTypeModel,
  from: number,
  to: number,
  occurrences: readonly JavaRange[] = [],
): JavaVariableIntroduction | JavaRefusal {
  const session = openSession(types)
  const target = selectedTarget(session, from, to)
  if ('reason' in target) return target
  const others = occurrences.map((range) => selectedTarget(session, range.from, range.to))
    .filter((other): other is JavaTarget => !('reason' in other) && other.from !== target.from)
  return introduce(session, [target, ...others].sort((left, right) => left.from - right.from))
}

/** The places around the selected expression that evaluate the same one with the same result, itself included. */
export function findJavaExpressionOccurrences(types: JavaTypeModel, from: number, to: number): JavaRange[] {
  const session = openSession(types)
  const { source, evaluation, root } = session
  const target = selectedTarget(session, from, to)
  if ('reason' in target) return []
  const effects = evaluation.effectsOf(target.expression)
  const callable = enclosingJavaCallable(target.node, false)
  if (!callable || hasSideEffects(effects) || effects.creates) return [{ from: target.from, to: target.to }]

  const written = (range: JavaRange): string => {
    const text = textOf(session, range)
    return /["']/.test(text) ? text : text.replace(/\s+/g, '')
  }
  const variables = (range: JavaRange): string => (
    descendants(nodeAround(root, range), (node) => node.name === 'Identifier' && covers(range, node))
      .map((node) => variableAt(session, node)?.declaration?.from ?? '').join()
  )
  const wanted = written(target.expression)
  const meaning = variables(target.expression)
  const same = collectJavaExpressions(source, callable)
    .filter((expression) => written(expression) === wanted && variables(expression) === meaning)
    .map((expression) => (sameRange(expression, target.expression) ? target : javaTargetOf(session, expression)))
    .filter((use) => use === target || unusableValue(session, use) === null)
    .sort((left, right) => left.from - right.from)
  let start = same.indexOf(target)
  let end = start + 1
  const fits = (uses: readonly JavaTarget[]): boolean => !('reason' in place(session, uses, effects))
  if (start < 0 || !fits([target])) return [{ from: target.from, to: target.to }]
  while (end < same.length && fits(same.slice(start, end + 1))) end += 1
  while (start > 0 && fits(same.slice(start - 1, end))) start -= 1
  return same.slice(start, end).map((use) => ({ from: use.from, to: use.to }))
}

/** The expressions at a cursor that a variable can be introduced for, smallest first. */
export function findJavaExpressionsAt(types: JavaTypeModel, position: number): JavaRange[] | JavaRefusal {
  const session = openSession(types)
  const { evaluation } = session
  let reason = SELECT_EXPRESSION
  const usable = javaExpressionsNear(session, position).filter((expression) => {
    const target = javaTargetOf(session, expression)
    const unusable = unusableValue(session, target)
    if (unusable) {
      if (reason === SELECT_EXPRESSION && !isNameOnly(expression)) reason = unusable
      return false
    }
    const placement = place(session, [target], evaluation.effectsOf(target.expression))
    if ('reason' in placement && reason === SELECT_EXPRESSION && !isNameOnly(expression)) reason = placement.reason
    return !('reason' in placement)
  })
  const wider = usable.filter((expression) => !isNameOnly(expression))
  const result = wider.length > 0 ? wider : usable
  return result.length > 0 ? result.map(({ from, to }) => ({ from, to })) : { reason }
}
