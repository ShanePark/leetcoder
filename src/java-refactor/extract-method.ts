import { boxed, isPrimitive, unboxed, type JavaTypeModel, type JavaVariable } from '../java-types'
import type { JavaRange, JavaRefactorChange, JavaRefusal, JavaSyntaxNode } from './types'
import {
  STATEMENT_NODES,
  TYPE_NODES,
  children,
  descendants,
  expressionChildren,
  firstChildNamed,
  lineStart,
  statementEnd,
  trailingComment,
} from './syntax'
import {
  enclosingJavaCallable,
  enclosingJavaMember,
  isJavaExpression,
  isMember,
  javaExpressionOf,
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
  STATEMENT_LISTS,
  covers,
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
import {
  followJavaFlow,
  isReadFrom,
  replaces,
  sameVariable,
  traceJavaFlow,
  type JavaFlow,
  type JavaStep,
} from './control-flow'
import { createJavaEvaluation, hasSideEffects, type JavaEvaluation } from './evaluation'
import { JAVA_PRECEDENCE, javaExpressionPrecedence, type JavaOperandGroup } from './operators'
import { uniqueJavaName, usedVariableNames } from './names'
import { thrownJavaTypes } from './thrown-types'
import { layOutJavaDraft, lineColumn, type JavaDraftChange } from './layout'

export interface JavaMethodExtraction {
  changes: JavaRefactorChange[]
  name: string
  /** The name in the call and in the declaration, in post-change coordinates. */
  nameRanges: JavaRange[]
}

const SELECT_CODE = 'Select an expression or complete statements to extract a method.'
const NON_NULL_CLASS = /^java\.lang\.(?:String|StringBuilder|StringBuffer|Boolean|Character|Byte|Short|Integer|Long|Float|Double)$/
/** Other library methods that return no `null`. */
const NON_NULL_METHOD = /^java\.util\.(?:Arrays\.\w+|(?:List|Set|Map)\.(?:of|copyOf)|Collections\.(?:empty|singleton|unmodifiable)\w*|stream\.\w+\.(?:toArray|toList))$/

interface Session extends JavaFile {
  evaluation: JavaEvaluation
  flowOf(callable: JavaSyntaxNode): JavaFlow
}

/** The code to move: an expression, or neighbours in a list of statements with the comments between them. */
interface Selection extends JavaRange {
  target: JavaTarget | null
  parts: JavaSyntaxNode[]
}

/** Where the selected code is. */
interface Place {
  /** The member of a type that the new method follows. */
  member: JavaSyntaxNode
  /** The method, constructor, initializer, or lambda that runs the code; null in a field. */
  callable: JavaSyntaxNode | null
}

/** Statements that go on at the same place after the selected code. */
interface Route {
  jumps: JavaSyntaxNode[]
  steps: ReadonlySet<JavaStep>
}

interface Usage {
  /** Local variables whose value the code needs. */
  inputs: JavaVariable[]
  /** Local variables that are read after the code with the value it gave them. */
  outputs: JavaVariable[]
  /** Variables declared before the code, though it does not need the value they have. */
  own: JavaVariable[]
  /** Whether the end of the code is reached. */
  reachesEnd: boolean
  /** Jumps that go on where the code behind the selection starts. */
  ending: Route
  /** Jumps to other places. */
  leaving: Route[]
  /** Each `return` with a value. */
  returns: JavaSyntaxNode[]
}

/** A replacement inside the code that moves. */
interface Edit extends JavaRange {
  insert: string
}

/** What the call and the new method look like. */
interface Shape {
  /** The statements that replace the code, around the call. */
  call: (invocation: string) => string[]
  returnType: string
  edits: Edit[]
  /** Added before and after the code. */
  before: string[]
  after: string[]
}

function openSession(types: JavaTypeModel): Session {
  const code = readJavaCode(types)
  const evaluation = createJavaEvaluation(code)
  const flows = new Map<number, JavaFlow>()
  return {
    ...code,
    evaluation,
    flowOf: (callable) => {
      const flow = flows.get(callable.from) ?? traceJavaFlow(code, callable, evaluation)
      flows.set(callable.from, flow)
      return flow
    },
  }
}

/** A `break`, `continue`, or `return` that does nothing else. */
function isPlainJump(node: JavaSyntaxNode): boolean {
  return /^(?:Return|Break|Continue)Statement$/.test(node.name) && !expressionChildren(node).some(isJavaExpression)
}

/** The outermost nodes inside a range. */
function nodesIn(node: JavaSyntaxNode, range: JavaRange): JavaSyntaxNode[] {
  if (covers(range, node)) return [node]
  return node.to <= range.from || range.to <= node.from ? [] : children(node).flatMap((child) => nodesIn(child, range))
}

function quoted(variables: readonly JavaVariable[]): string {
  const names = variables.map(({ name }) => `'${name}'`)
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

function sameSteps(left: ReadonlySet<JavaStep>, right: ReadonlySet<JavaStep>): boolean {
  return left.size === right.size && [...left].every((step) => right.has(step))
}

/** Complete statements next to each other, or null when the selection cuts one. */
function selectedStatements({ source, root }: JavaCode, selectionFrom: number, selectionTo: number): Selection | null {
  let [from, to] = [Math.max(0, selectionFrom), Math.min(source.length, selectionTo)]
  while (from < to && /\s/.test(source[from])) from += 1
  while (from < to && /\s/.test(source[to - 1])) to -= 1
  if (from >= to) return null
  const isSelected = (part: JavaSyntaxNode): boolean => {
    const end = statementEnd(source, part)
    return from <= part.from && (end <= to || source.slice(to, end).trim() === ';')
  }
  const select = (parts: JavaSyntaxNode[]): Selection | null => (
    parts.every(isSelected) && parts.some((part) => STATEMENT_NODES.has(part.name) && !isPlainJump(part))
      && !parts.some((part) => part.name === 'SwitchLabel' || part.name === 'ExplicitConstructorInvocation')
      ? { from: parts[0].from, to: statementEnd(source, parts.at(-1)!), target: null, parts } : null
  )
  for (let node: JavaSyntaxNode | null = nodeAround(root, { from, to }); node; node = node.parent) {
    if (STATEMENT_LISTS.has(node.name)) {
      const isWhole = sameRange(node, { from, to })
      return select(children(node).filter((part) => part.name !== '{' && part.name !== '}'
        && (isWhole || (part.from < to && from < statementEnd(source, part)))))
    }
    const { parent } = node
    if (!parent || STATEMENT_LISTS.has(parent.name) || !STATEMENT_NODES.has(node.name) || !isSelected(node)) continue
    if (parent.name === 'LabeledStatement') {
      // A jump inside may name the label.
      from = parent.from
      to = statementEnd(source, parent)
    } else if (parent.name !== 'ForSpec') return select([node])
  }
  return null
}

function selectedCode(session: Session, from: number, to: number): Selection | JavaRefusal {
  const expression = selectedJavaExpression(session, from, to)
  if (!expression || 'reason' in expression) {
    return selectedStatements(session, from, to) ?? (expression ? expression : { reason: SELECT_CODE })
  }
  const target = javaTargetOf(session, expression)
  const statement = target.node.name === 'ExpressionStatement' ? target.node : target.node.parent
  if (statement?.name === 'ExpressionStatement' && target.from === statement.from) {
    return selectedStatements(session, statement.from, statement.to) ?? { reason: SELECT_CODE }
  }
  const reason = whyExpressionStays(session, target)
  return reason === null ? { from: target.from, to: target.to, target, parts: [] } : { reason: reason || SELECT_CODE }
}

/** The classes that a method declares among its statements. */
function localClasses(code: JavaCode, member: JavaSyntaxNode): Array<{ name: string; node: JavaSyntaxNode }> {
  return descendants(member, ({ name, parent }) => /^(?:Class|Interface|Enum)Declaration$/.test(name) && STATEMENT_LISTS.has(parent?.name ?? ''))
    .flatMap((node) => {
      const name = node.getChild('Definition')
      return name ? [{ name: textOf(code, name), node }] : []
    })
}

function onlyHere(className: string): JavaRefusal {
  return { reason: `The class '${className}' exists only in this method.` }
}

/** Find the member and the callable around the code, or why no method can take the code from there. */
function placeOf(session: Session, selection: Selection): Place | JavaRefusal {
  const { types } = session
  const node = selection.target?.node ?? selection.parts[0]
  const member = enclosingJavaMember(node)
  if (!member || member.name === 'EnumConstant') return { reason: 'A method can take code only from a method, an initializer, or a field.' }
  for (let around: JavaSyntaxNode | null = node; around && covers(member, around); around = around.parent) {
    if (/Annotation$/.test(around.name) || around.name === 'SwitchLabel') return { reason: 'Java needs a constant here, not a call.' }
  }
  const inMember = (callable: JavaSyntaxNode | null): JavaSyntaxNode | null => callable && covers(member, callable) ? callable : null
  const callable = inMember(enclosingJavaCallable(node))
  const outermost = inMember(enclosingJavaCallable(node, false))
  const unreadable = whyUnreadable(session, outermost?.lastChild ?? member, selection) ?? whyUnreadable(session, node)
  if (unreadable) return { reason: unreadable }

  const selected = nodesIn(member, selection)
  const isSelected = (part: JavaRange): boolean => covers(selection, part)
  for (const part of selected.flatMap((root) => descendants(root, ({ name }) => name === 'AssignmentExpression' || name === 'UpdateExpression'))) {
    const written = expressionChildren(part).find((child) => child.name !== 'UpdateOp')
    const name = written?.name === 'FieldAccess' ? written.lastChild : written
    const variable = name && variableAt(session, name)
    if (variable && isMember(variable) && variable.isFinal) {
      return { reason: `'${variable.name}' is final, so only a constructor or an initializer can set it.` }
    }
  }
  for (const { name, node: declared } of localClasses(session, member)) {
    const uses = descendants(member, (part) => (part.name === 'TypeName' || part.name === 'Identifier')
      && !covers(declared, part) && types.typeNameOf(part)?.declaration?.from === declared.getChild('Definition')!.from)
    if (isSelected(declared) ? !uses.every(isSelected) : uses.some(isSelected)) return onlyHere(name)
  }
  for (const part of descendants(member, ({ name, parent }) => name === 'Identifier' && parent?.name === 'SwitchLabel')) {
    const constant = variableAt(session, part)
    if (constant?.declaration && !isMember(constant) && isSelected(constant.declaration) !== isSelected(part)) {
      return { reason: `A 'case' needs the constant '${constant.name}' in the same method.` }
    }
  }
  return { member, callable }
}

/** Follow the variables and the ways out of the code, or say why one method cannot do the same. */
function usageOf(session: Session, selection: Selection, { member, callable }: Place): Usage | JavaRefusal {
  const usage: Usage = {
    inputs: [], outputs: [], own: [], reachesEnd: true, ending: { jumps: [], steps: new Set() }, leaving: [], returns: [],
  }
  if (!callable) return usage
  const flow = session.flowOf(callable)
  const isInside = (step: JavaStep): boolean => covers(selection, step)
  const outside = (steps: Iterable<JavaStep>, thrown = false): Set<JavaStep> => (
    new Set([...steps].filter((step) => !isInside(step) && (step.kind === 'thrown') === thrown))
  )
  const reachable = followJavaFlow([flow.start])
  const entries = [flow.start, ...[...reachable].filter((step) => !isInside(step)).flatMap((step) => step.next)].filter(isInside)
  const visited = followJavaFlow(entries, isInside)

  const variables = new Map<number, JavaVariable>()
  for (const { variable, ...step } of visited) {
    if (variable && covers(selection, step) && covers(member, variable.declaration!)) variables.set(variable.declaration!.from, variable)
  }
  const missed = nodesIn(member, selection).flatMap((root) => descendants(root, ({ name }) => name === 'Identifier')).some((name) => {
    const variable = variableAt(session, name)
    return variable?.declaration && !isMember(variable) && covers(member, variable.declaration)
      && !covers(selection, variable.declaration) && !variables.has(variable.declaration.from)
  })
  if (missed || (selection.parts.length > 0 && entries.length === 0)) return { reason: 'Java never runs a part of the selected code.' }

  const jumps = flow.jumps.filter(({ node, target, step }) => (
    reachable.has(step) && covers(selection, node) && !(target && covers(selection, target))
  ))
  const jumpSteps = new Set(jumps.map(({ step }) => step))
  const normal = outside(followJavaFlow(entries, (step) => isInside(step) && !jumpSteps.has(step)))
  const last = selection.parts.filter((part) => !COMMENTS.has(part.name)).at(-1)
  usage.reachesEnd = normal.size > 0
  usage.ending.steps = new Set(last ? flow.after(last) : normal)
  for (const node of new Map(jumps.map((jump) => [jump.node.from, jump.node])).values()) {
    if (!isPlainJump(node)) {
      usage.returns.push(node)
      continue
    }
    const steps = outside(followJavaFlow(jumps.filter((jump) => jump.node.from === node.from).map(({ step }) => step), isInside))
    const route = [usage.ending, ...usage.leaving].find((other) => sameSteps(other.steps, steps))
    if (route) route.jumps.push(node)
    else usage.leaving.push({ jumps: [node], steps })
  }

  const sorted = [...variables.values()].sort((left, right) => left.declaration!.from - right.declaration!.from)
  /** Whether a step of `goals` can read the value that the code gave a variable. */
  const survives = (variable: JavaVariable, goals: ReadonlySet<JavaStep>): boolean => {
    const writes = [...visited].filter((step) => isInside(step) && step.kind === 'write' && sameVariable(step.variable, variable))
    const reached = followJavaFlow(writes.flatMap((step) => step.next), (step) => isInside(step) && !replaces(step, variable))
    return isReadFrom([...reached].filter((step) => goals.has(step)), variable)
  }
  const lost = sorted.filter((variable) => survives(variable, outside(visited, true)))
  if (lost.length > 0) return { reason: `The value of ${quoted(lost)} is still used when the code throws an exception.` }
  usage.outputs = sorted.filter((variable) => survives(variable, outside(visited)))
  for (const variable of sorted) {
    if (covers(selection, variable.declaration!)) continue
    const unchanged = followJavaFlow(entries, (step) => isInside(step) && !replaces(step, variable))
    const isInput = [...unchanged].some((step) => isInside(step) && step.kind === 'read' && sameVariable(step.variable, variable))
      || (usage.outputs.includes(variable) && outside(unchanged).size > 0)
    ;(isInput ? usage.inputs : usage.own).push(variable)
  }

  if (!usage.reachesEnd && usage.ending.jumps.length + usage.leaving.length + usage.returns.length === 0) {
    // Nothing runs behind the code, but behind a call Java expects that something does.
    const behind = followJavaFlow(usage.ending.steps)
    if (flow.missingReturn && behind.has(flow.missingReturn)) return { reason: 'Java would not see that the method returns no value here.' }
    const declared = [...reachable].filter((step) => step.kind === 'declare')
    const unset = declared.find(({ variable, next }) => variable && isReadFrom(usage.ending.steps, variable)
      && [...followJavaFlow(next, (step) => !isInside(step) && !replaces(step, variable))].some((step) => entries.includes(step)))
    if (unset) return { reason: `Java would not see that '${unset.variable!.name}' always has a value after the call.` }
  }
  return usage
}

/** Whether the value of an expression can never be `null`. */
function isNeverNull(session: Session, group: JavaOperandGroup): boolean {
  if (isPrimitive(session.types.typeOf(group)) || 'operator' in group) return true
  const { operand } = group
  const isInner = (node: JavaSyntaxNode): boolean => {
    const inner = javaExpressionOf(session.source, node)
    return inner !== null && isNeverNull(session, inner)
  }
  switch (operand.name) {
    case 'ObjectCreationExpression':
    case 'ArrayCreationExpression':
    case 'StringLiteral':
    case 'LambdaExpression':
    case 'MethodReference':
    case 'this':
      return true
    case 'ParenthesizedExpression':
    case 'CastExpression':
      return expressionChildren(operand).slice(-1).every(isInner)
    case 'TernaryExpression':
      return expressionChildren(operand).filter(isJavaExpression).slice(-2).every(isInner)
    case 'AssignmentExpression': {
      const [, operator, value] = expressionChildren(operand)
      return value !== undefined && (textOf(session, operator) !== '=' || isInner(value))
    }
    case 'MethodInvocation': {
      const method = session.types.methodOf(operand)
      if (!method || /^get(?:Integer|Long)$/.test(method.name)) return false
      const receiver = expressionChildren(operand).find(isJavaExpression)
      const type = receiver ? session.types.typeOf(receiver) : null
      // `toString` can be declared by `Object`.
      return NON_NULL_CLASS.test(type?.kind === 'class' ? type.name : method.declaringType ?? '')
        || NON_NULL_METHOD.test(`${method.declaringType}.${method.name}`)
    }
  }
  return false
}

/** Whether `value` is compared with `null` right before it is returned, as in `if (memo != null) return memo;`. */
function isCheckedForNull(session: Session, statement: JavaSyntaxNode, value: JavaOperandGroup): boolean {
  const { source, evaluation } = session
  let checked = statement
  while (checked.parent?.name === 'Block' && children(checked.parent).find((part) => part.name !== '{' && !COMMENTS.has(part.name))?.from === checked.from) {
    checked = checked.parent
  }
  const branch = checked.parent
  const [, condition, then] = branch?.name === 'IfStatement' ? children(branch).filter((part) => !COMMENTS.has(part.name)) : []
  if (!then || !sameRange(then, checked) || hasSideEffects(evaluation.effectsOf(condition))) return false
  const isNull = (group: JavaOperandGroup): boolean => 'operand' in group && group.operand.name === 'null'
  const text = textOf(session, value)
  const checks = (group: JavaOperandGroup | null): boolean => {
    if (!group) return false
    if (!('operator' in group)) {
      const inner = group.operand.name === 'ParenthesizedExpression' ? expressionChildren(group.operand)[0] : null
      return inner ? checks(javaExpressionOf(source, inner)) : false
    }
    const { operator, left, right } = group
    if (operator.text === '&&') return checks(left) || checks(right)
    return operator.text === '!='
      && ((isNull(right) && textOf(session, left) === text) || (isNull(left) && textOf(session, right) === text))
  }
  return checks(javaExpressionOf(source, condition))
}

function returnedValue(code: JavaCode, statement: JavaSyntaxNode): JavaOperandGroup {
  const node = expressionChildren(statement).find(isJavaExpression)!
  return javaExpressionOf(code.source, node) ?? { from: node.from, to: node.to, operand: node }
}

/** `return` statements whose value does not depend on the code, so that the caller can evaluate it. */
function commonReturn(session: Session, selection: Selection, { member }: Place, returns: readonly JavaSyntaxNode[]): string | null {
  const { evaluation } = session
  const values = returns.map((statement) => returnedValue(session, statement))
  const text = textOf(session, values[0])
  if (values.some((value) => textOf(session, value) !== text)) return null
  const effects = evaluation.effectsOf(values[0])
  const usesOwn = descendants(nodeAround(session.root, values[0]), ({ name }) => name === 'Identifier').some((name) => {
    const declaration = covers(values[0], name) ? variableAt(session, name)?.declaration : null
    return declaration && covers(selection, declaration)
  })
  if (usesOwn || hasSideEffects(effects) || effects.mayThrow || effects.creates) return null
  return nodesIn(member, selection).some((node) => evaluation.disturbs(evaluation.effectsOf(node), effects)) ? null : text
}

/** The type that a `return` in the code has to have. */
function returnTypeOf(session: Session, { member, callable }: Place, statement: JavaSyntaxNode): string | null {
  const declared = callable?.name === 'MethodDeclaration' ? firstChildNamed(callable, TYPE_NODES) : null
  if (declared) return textOf(session, declared)
  const value = returnedValue(session, statement)
  return javaTypeText(session, session.types.expectedTypeOf(value) ?? session.types.typeOf(value), member.from)
}

function statementShape(session: Session, selection: Selection, place: Place, usage: Usage): Shape | JavaRefusal {
  const { source, types } = session
  const { member } = place
  const { ending, leaving, returns, outputs, own } = usage
  const [output] = outputs
  const jumpText = (route: Route): string => textOf(session, { from: route.jumps[0].from, to: statementEnd(source, route.jumps[0]) }).replace(/;?$/, ';')
  const completes = usage.reachesEnd || ending.jumps.length > 0 || leaving.length + returns.length === 0

  // The code goes on at one place, and the result can tell of one more.
  const [main = null, side = null] = completes ? [ending, ...leaving] : leaving
  const isValueMain = !main
  if (leaving.length + (completes ? 1 : 0) + (returns.length > 0 ? 1 : 0) > 2) {
    const ways = [...leaving.map(jumpText), ...(returns.length > 0 ? ["'return' with a value"] : [])]
    return { reason: `The code can leave in too many ways for one method: ${ways.map((way) => way.replace(/^([^'].*);$/, "'$1'")).join(', ')}.` }
  }
  if (outputs.length > 0 && (side || returns.length > 0)) {
    return { reason: `The code sets ${quoted(outputs)} for later code and can also leave with '${side ? jumpText(side).slice(0, -1) : 'return'}', and a method can return only one value.` }
  }
  if (outputs.length > 1) return { reason: `The code sets ${quoted(outputs)} for later code, and a method can return only one value.` }

  const shape: Shape = { call: (invocation) => [`${invocation};`], returnType: 'void', edits: [], before: [], after: [] }
  const replace = (statements: readonly JavaSyntaxNode[], insert: string): void => {
    shape.edits.push(...statements.map((statement) => ({ from: statement.from, to: statementEnd(source, statement), insert })))
  }
  const mainText = main && main !== ending ? [jumpText(main)] : []
  let mainReturn = 'return;'
  if (isValueMain) {
    const returnType = returnTypeOf(session, place, returns[0])
    if (!returnType) return { reason: 'The type of the returned value is not known.' }
    shape.returnType = returnType
    shape.call = (invocation) => [`return ${invocation};`]
  } else if (side || returns.length > 0) {
    const common = side ? null : commonReturn(session, selection, place, returns)
    if (side || common !== null) {
      shape.returnType = 'boolean'
      shape.call = (invocation) => [`if (${invocation}) ${side ? jumpText(side) : `return ${common};`}`, ...mainText]
      mainReturn = 'return false;'
      replace(side ? side.jumps : returns, 'return true;')
    } else {
      const values = returns.map((statement) => returnedValue(session, statement))
      const expected = types.expectedTypeOf(values[0])
      const returnType = expected && javaTypeText(session, isPrimitive(expected) ? boxed(expected) : expected, member.from)
      if (!returnType) return { reason: 'The type of the returned value is not known.' }
      const target = unboxed(expected)
      const nullable = values.filter((value, index) => !isNeverNull(session, value) && !isCheckedForNull(session, returns[index], value))
      if (nullable.length > 0 && !isPrimitive(expected)) {
        return { reason: `'${textOf(session, nullable[0])}' can be null, so the result cannot tell whether the code returned a value.` }
      }
      const result = uniqueJavaName('result', usedVariableNames(session, member, selection.from))
      shape.returnType = returnType
      shape.call = (invocation) => [
        `${javaTypeText(session, isPrimitive(expected) ? boxed(expected) : expected, selection.from)} ${result} = ${invocation};`,
        `if (${result} != null) return ${result};`,
        ...mainText,
      ]
      mainReturn = 'return null;'
      for (const value of values) {
        const type = types.typeOf(value)
        // The cast of a value that can be null fails here, as the conversion in the original `return` did.
        const isNeeded = nullable.includes(value) || (isPrimitive(type) && target !== null && types.format(type) !== types.format(target))
        if (!isNeeded || !target) continue
        const isTight = 'operand' in value && javaExpressionPrecedence(source, value.operand) >= JAVA_PRECEDENCE.unary
        shape.edits.push({ from: value.from, to: value.from, insert: `(${types.format(target)}) ${isTight ? '' : '('}` })
        if (!isTight) shape.edits.push({ from: value.to, to: value.to, insert: ')' })
      }
    }
  } else if (output) {
    const type = javaTypeText(session, output.type, member.from)
    if (!type) return { reason: `The type of '${output.name}' is not known.` }
    const declaration = covers(selection, output.declaration!) ? declarationStart(session, output, true) : ''
    if (declaration === null) return { reason: `The type of '${output.name}' is not known.` }
    shape.returnType = type
    shape.call = (invocation) => [`${declaration}${output.name} = ${invocation};`, ...mainText]
    mainReturn = `return ${output.name};`
  } else shape.call = (invocation) => [`${invocation};`, ...mainText]

  // A jump at the end is the end.
  const isEnd = (part: JavaSyntaxNode): boolean => main !== null && main.jumps.some((jump) => jump.from === part.from)
  const parts = [...selection.parts]
  const jump = isEnd(parts.at(-1)!) ? parts.pop()! : null
  if (jump) shape.edits.push({ from: jump.from, to: selection.to, insert: '' })
  if (main) replace(main.jumps.filter((node) => node.from !== jump?.from), mainReturn)

  const mentions = (variable: JavaVariable): JavaSyntaxNode[] => (
    nodesIn(member, selection).flatMap((node) => descendants(node, ({ name }) => name === 'Identifier'))
      .filter((node) => sameVariable(variableAt(session, node), variable) && variableAt(session, node) !== null)
  )
  let written: JavaSyntaxNode[] = []
  if (main && (usage.reachesEnd || jump)) {
    const last = parts.at(-1)!
    const value = output ? assignedValue(session, last, output) : null
    if (value) {
      written = mentions(output).filter((node) => covers(last, node) && node.from < value.from)
      shape.edits.push({ from: last.from, to: value.from, insert: 'return ' })
    } else if (mainReturn !== 'return;') shape.after.push(mainReturn)
  }
  for (const variable of own) {
    const uses = mentions(variable).filter((node) => !written.some((other) => other.from === node.from))
    if (uses.length === 0) continue
    const type = javaTypeText(session, variable.type, member.from)
    if (!type) return { reason: `The type of '${variable.name}' is not known.` }
    const first = parts.find((part) => covers(part, uses[0]))!
    const value = assignedValue(session, first, variable)
    if (value && uses.filter((node) => covers(first, node)).length === 1) shape.edits.push({ from: first.from, to: first.from, insert: `${type} ` })
    else shape.before.push(`${type} ${variable.name};`)
  }

  const declared = new Map(descendants(member, (node) => node.name === 'Identifier' && !covers(selection, node)).flatMap((node) => {
    const variable = variableAt(session, node)
    return variable?.declaration && !isMember(variable) && covers(selection, variable.declaration)
      && !sameVariable(variable, output ?? null) ? [[variable.declaration.from, variable] as const] : []
  }))
  if (declared.size > 0) {
    const lines: string[] = []
    for (const variable of declared.values()) {
      const start = declarationStart(session, variable, false)
      if (start === null) return { reason: `The type of '${variable.name}' is not known.` }
      lines.push(`${start}${variable.name};`)
    }
    const { call } = shape
    shape.call = (invocation) => [...call(invocation), ...lines]
  }
  return shape
}

/** `final int ` in front of a local variable that the code declares. */
function declarationStart(code: JavaCode, variable: JavaVariable, hasValue: boolean): string | null {
  const declarator = code.root.resolveInner(variable.declaration!.from, 1).parent
  const first = declarator?.parent?.getChild('VariableDeclarator')
  if (declarator?.name === 'VariableDeclarator' && first && !declarator.getChild('Dimension')) {
    const written = code.source.slice(declarator.parent!.from, first.from)
    if (!/\/[*/]/.test(written) && (hasValue || !/\bvar\s+$/.test(written))) return written.replace(/\s+/g, ' ')
  }
  const type = javaTypeText(code, variable.type, variable.declaration!.from)
  return type && `${type} `
}

/** The value in a statement that only gives a variable its value. */
function assignedValue(code: JavaCode, statement: JavaSyntaxNode, variable: JavaVariable): JavaSyntaxNode | null {
  const isPlain = (value: JavaSyntaxNode | null | undefined): boolean => (
    !!value && value.name !== 'ArrayInitializer' && !/\/[*/]/.test(code.source.slice(statement.from, value.from))
  )
  if (statement.name === 'LocalVariableDeclaration') {
    const declarators = statement.getChildren('VariableDeclarator')
    const [declarator] = declarators
    const value = declarator?.getChild('AssignOp') ? declarator.lastChild : null
    return declarators.length === 1 && declarator.getChild('Definition')?.from === variable.declaration!.from && isPlain(value) ? value : null
  }
  const assignment = statement.name === 'ExpressionStatement' ? statement.getChild('AssignmentExpression') : null
  const [target, operator, value] = assignment ? expressionChildren(assignment) : []
  return target?.name === 'Identifier' && operator && textOf(code, operator) === '='
    && variableAt(code, target) !== null && sameVariable(variableAt(code, target), variable) && isPlain(value) ? value : null
}

function expressionShape(session: Session, selection: Selection, target: JavaTarget, { member }: Place, usage: Usage): Shape | JavaRefusal {
  if (usage.outputs.length > 0) {
    return { reason: `The expression also sets ${quoted(usage.outputs)} for later code, and a method can return only one value.` }
  }
  const shape: Shape = { call: (invocation) => [invocation], returnType: 'void', edits: [], before: [], after: [] }
  const { operand } = 'operand' in target.expression ? target.expression : { operand: null }
  const type = operand && session.types.typeOf(operand)
  if (type?.kind !== 'void') {
    const returnType = javaTypeText(session, typeOfTarget(session, target), member.from)
    if (!returnType) return { reason: 'The type of the expression is not known.' }
    shape.returnType = returnType
    shape.edits.push({ from: selection.from, to: target.expression.from, insert: 'return ' })
  } else shape.edits.push({ from: selection.from, to: target.expression.from, insert: '' })
  shape.edits.push({ from: target.expression.to, to: selection.to, insert: ';' })
  for (const variable of usage.own) {
    const ownType = javaTypeText(session, variable.type, member.from)
    if (!ownType) return { reason: `The type of '${variable.name}' is not known.` }
    shape.before.push(`${ownType} ${variable.name};`)
  }
  return shape
}

/** `getSum` for code that computes `sum`. */
function methodName(session: Session, { target, from }: Selection, { outputs }: Usage, returnType: string): string {
  const { root, types } = session
  let named = outputs[0]?.name ?? null
  if (target) {
    const parent = sameRange(target.node, target) ? target.node.parent : target.node
    if (parent?.name === 'VariableDeclarator') named = textOf(session, parent.getChild('Definition')!)
    else if (parent?.name === 'AssignmentExpression' && parent.firstChild!.to < from
      && textOf(session, parent.getChild('AssignOp') ?? parent.firstChild!) === '=') {
      const written = parent.firstChild!.name === 'FieldAccess' ? parent.firstChild!.lastChild! : parent.firstChild!
      if (written.name === 'Identifier') named = textOf(session, written)
    }
  }
  if (named && /^[A-Z][A-Z\d_]+$/.test(named)) named = named.toLowerCase().replace(/_+(.)/g, (_match, next: string) => next.toUpperCase())
  const isBoolean = /^[bB]oolean$/.test(returnType)
  const base = !named ? 'extracted'
    : isBoolean && /^(?:is|has|can|should)[A-Z]/.test(named) ? named
      : `${isBoolean ? 'is' : 'get'}${named[0].toUpperCase()}${named.slice(1)}`
  return uniqueJavaName(base, new Set([
    ...types.methodsVisibleAt(from).map(({ name }) => name),
    ...descendants(root, ({ name, parent }) => name === 'MethodName' || (name === 'Definition' && parent?.name === 'MethodDeclaration'))
      .map((node) => textOf(session, node)),
  ]))
}

function isStaticPlace({ member }: Place, node: JavaSyntaxNode): boolean {
  if (member.name === 'StaticInitializer' || member.name === 'ConstantDeclaration' || member.getChild('Modifiers')?.getChild('static')) return true
  // The object does not exist yet in the arguments of `this(…)`.
  let current: JavaSyntaxNode | null = node
  while (current && current.from !== member.from && current.name !== 'ExplicitConstructorInvocation') current = current.parent
  return current?.name === 'ExplicitConstructorInvocation'
}

/** The type parameters of the member that some code mentions, as they are declared. */
function typeParametersFor(code: JavaCode, member: JavaSyntaxNode, text: string): string {
  const declared = (member.getChild('TypeParameters')?.getChildren('TypeParameter') ?? []).map((node) => ({
    name: textOf(code, node.getChild('Definition') ?? node), text: textOf(code, node),
  }))
  const used = new Set<string>()
  for (let size = -1; size !== used.size;) {
    size = used.size
    const mentioned = [text, ...declared.filter(({ name }) => used.has(name)).map((parameter) => parameter.text)].join(' ')
    for (const { name } of declared) if (new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(mentioned)) used.add(name)
  }
  return used.size > 0 ? `<${declared.filter(({ name }) => used.has(name)).map((parameter) => parameter.text).join(', ')}> ` : ''
}

/** The method after the member, with a blank line on both sides of it. */
function helperChange(
  { source }: JavaCode,
  member: JavaSyntaxNode,
  helper: Required<Pick<JavaDraftChange, 'insert' | 'names' | 'copied'>>,
): JavaDraftChange {
  const end = member.to + trailingComment(source, member.to).length
  let next = member.nextSibling
  while (next && next.from < end) next = next.nextSibling
  const hasNext = next !== null && next.name !== '}'
  const blank = /^\s*/.exec(source.slice(end))![0]
  const breaks = blank.split('\n').length - 1
  // Code that follows on the same line gets its own, and no blank line stays before the brace.
  const to = breaks === 0 ? end + blank.length : hasNext ? end : end + blank.lastIndexOf('\n')
  const after = '\n'.repeat(Math.max(0, (hasNext ? 2 : 1) - breaks))
  const shift = 2
  return {
    from: end,
    to,
    insert: `\n\n${helper.insert}${after}`,
    names: helper.names.map((offset) => offset + shift),
    copied: helper.copied.map((lines) => ({ ...lines, from: lines.from + shift, to: lines.to + shift })),
  }
}

/** The call in the place of the code. A body without braces gets them when it needs more than one statement. */
function callChange({ source }: JavaCode, selection: Selection, lines: readonly string[], name: string): JavaDraftChange {
  const text = lines.join('\n')
  if (selection.target) {
    const { insert, offset } = spacedText(source, selection, text)
    return { from: selection.from, to: selection.to, insert, names: [offset + text.indexOf(`${name}(`)] }
  }
  const [first] = selection.parts
  const parent = first.parent!
  const change = { from: selection.from, to: selection.to, insert: text }
  if (!STATEMENT_LISTS.has(parent.name) && (lines.length > 1 || text.startsWith('if '))) {
    const siblings = children(parent).filter((part) => !COMMENTS.has(part.name))
    const header = siblings.filter((part) => part.to <= first.from).at(-1)!
    const next = siblings.find((part) => part.from >= selection.to)
    const joins = (from: number, to: number): boolean => source.slice(from, to).trim() === ''
    if (joins(header.to, first.from)) change.from = header.to
    if (next && joins(selection.to, next.from)) change.to = next.from
    change.insert = `${change.from === header.to ? ' ' : ''}{\n${text}\n}${change.to === selection.to ? '' : ' '}`
  }
  return { ...change, names: [change.insert.indexOf(`${name}(`)] }
}

function extract(session: Session, selection: Selection): JavaMethodExtraction | JavaRefusal {
  const { source, types } = session
  const place = placeOf(session, selection)
  if ('reason' in place) return place
  const { member, callable } = place
  const usage = usageOf(session, selection, place)
  if ('reason' in usage) return usage
  const { target, parts } = selection
  const shape = target
    ? expressionShape(session, selection, target, place, usage)
    : statementShape(session, selection, place, usage)
  if ('reason' in shape) return shape

  const parameterTypes: string[] = []
  for (const variable of usage.inputs) {
    const type = javaTypeText(session, variable.type, member.from)
    if (!type) return { reason: `The type of '${variable.name}' is not known.` }
    parameterTypes.push(type)
  }
  const last = parts.at(-1)
  if (last && types.source[last.to - 1] === ';' && source[last.to - 1] !== ';') {
    const end = statementEnd(source, last)
    shape.edits.push({ from: end, to: end, insert: ';' })
  }
  let code = ''
  let position = selection.from
  for (const edit of shape.edits.sort((left, right) => left.from - right.from || left.to - right.to)) {
    code += source.slice(position, edit.from) + edit.insert
    position = edit.to
  }
  code = (code + source.slice(position, selection.to)).trimEnd()

  const nodes = nodesIn(member, selection)
  const name = methodName(session, selection, usage, shape.returnType)
  const thrown = thrownJavaTypes(session, nodes, callable).map((type) => javaTypeText(session, type, member.from))
  const parameters = usage.inputs.map((variable, index) => `${parameterTypes[index]} ${variable.name}`).join(', ')
  const signature = `(${parameters})${thrown.length > 0 ? ` throws ${thrown.join(', ')}` : ''} {\n`
  const local = localClasses(session, member).find(({ name: className }) => (
    new RegExp(`(?<![\\w$])${className}(?![\\w$])`).test(`${shape.returnType} ${parameterTypes.join(' ')}`)
  ))
  if (local) return onlyHere(local.name)
  const before = shape.before.map((line) => `${line}\n`).join('')
  const start = `private ${isStaticPlace(place, target?.node ?? parts[0]) ? 'static ' : ''}${
    typeParametersFor(session, member, [shape.returnType, signature, before, code].join(' '))}${shape.returnType} `
  const codeFrom = start.length + name.length + signature.length + before.length
  const column = lineColumn(source, target?.expression.from ?? (parts.find((part) => startsLine(source, part.from)) ?? parts[0]).from)
  const invocation = `${name}(${usage.inputs.map((variable) => variable.name).join(', ')})`
  return {
    ...layOutJavaDraft(source, {
      changes: [
        callChange(session, selection, shape.call(invocation), name),
        helperChange(session, member, {
          insert: `${start}${name}${signature}${before}${[code, ...shape.after].join('\n')}\n}`,
          names: [start.length],
          copied: [{ from: codeFrom, to: codeFrom + code.length, column }],
        }),
      ],
      moved: [],
    }, name.length),
    name,
  }
}

/** Plan a method for the selected expression or statements, and the call that replaces them. */
export function planJavaMethodExtraction(types: JavaTypeModel, from: number, to: number): JavaMethodExtraction | JavaRefusal {
  const session = openSession(types)
  const selection = selectedCode(session, from, to)
  return 'reason' in selection ? selection : extract(session, selection)
}

/** The statement that a cursor stands for: on its keyword, or in the blanks before it. */
function statementAt({ source, root }: JavaCode, position: number, anywhere: boolean): JavaSyntaxNode | null {
  const start = position + /^[ \t]*/.exec(source.slice(position))![0].length
  if (start > position && startsLine(source, position)) {
    let node: JavaSyntaxNode | null = root.resolveInner(start, 1)
    while (node && node.from === start && !STATEMENT_LISTS.has(node.parent?.name ?? '')) node = node.parent
    return node && node.from === start && STATEMENT_NODES.has(node.name) ? node : null
  }
  for (const side of [1, -1] as const) {
    const leaf = root.resolveInner(position, side)
    if (leaf.firstChild) continue
    let node = leaf.parent
    if (/^[a-z]+$/.test(leaf.name) && node && STATEMENT_NODES.has(node.name)) return node
    if (!anywhere || COMMENTS.has(leaf.name)) continue
    while (node && (node.name === 'Block' || !STATEMENT_NODES.has(node.name))) node = node.parent
    if (node) return node
  }
  return null
}

/** The code at a cursor that a method can take: a statement, or the expressions around it, smallest first. */
export function findJavaExtractionsAt(types: JavaTypeModel, position: number): JavaRange[] | JavaRefusal {
  const session = openSession(types)
  const { source } = session
  if (source.slice(lineStart(source, position)).split('\n', 1)[0].trim() === '') return { reason: SELECT_CODE }
  let reason = SELECT_CODE
  const usable = (range: JavaRange): boolean => {
    const selection = selectedCode(session, range.from, range.to)
    const result = 'reason' in selection ? selection : extract(session, selection)
    if (!('reason' in result)) return true
    if (reason === SELECT_CODE) reason = result.reason
    return false
  }
  const statement = statementAt(session, position, false)
  if (statement) return usable(statement) ? [{ from: statement.from, to: statementEnd(source, statement) }] : { reason }
  const near = javaExpressionsNear(session, position)
  const wider = near.filter((expression) => !isNameOnly(expression)).filter(usable)
  const expressions = wider.length > 0 ? wider : near.filter(isNameOnly).filter(usable)
  if (expressions.length > 0) return expressions.map(({ from, to }) => ({ from, to }))
  const around = near.length > 0 ? null : statementAt(session, position, true)
  return around && usable(around) ? [{ from: around.from, to: statementEnd(source, around) }] : { reason }
}
