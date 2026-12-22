import type { JavaVariable } from '../java-types'
import type { JavaRange, JavaSyntaxNode } from './types'
import { EXPRESSION_NODES, children, descendants, expressionChildren } from './syntax'
import type { JavaOperandGroup } from './operators'
import { isJavaExpression, isMember, javaExpressionOf, textOf, variableAt, type JavaCode } from './scope'
import { COMMENTS, LOOPS } from './selection'
import type { JavaEvaluation } from './evaluation'

/**
 * One step of running a method: what it does to a local variable, and what can
 * run after it. `jump` is a `return`, `break`, or `continue`, and `thrown` is
 * the place an exception reaches.
 */
export interface JavaStep extends JavaRange {
  readonly kind: 'read' | 'write' | 'declare' | 'jump' | 'thrown' | 'other'
  readonly variable: JavaVariable | null
  readonly next: JavaStep[]
}

export interface JavaJump {
  node: JavaSyntaxNode
  /** The loop, `switch`, or labeled statement it belongs to, null for a `return`. */
  target: JavaSyntaxNode | null
  step: JavaStep
}

export interface JavaFlow {
  readonly start: JavaStep
  /** Reached when a method that has to return a value ends without one. */
  readonly missingReturn: JavaStep | null
  /** One for each copy of a `finally` block around the jump. */
  readonly jumps: readonly JavaJump[]
  /** What runs after a statement that completes. */
  after(statement: JavaRange): readonly JavaStep[]
}

type Frame = { outer: Frame | null } & (
  | { cleanup: (next: JavaStep) => JavaStep }
  | Goal
)

/** A statement that `break` or `continue` can leave. */
interface Goal {
  cleanup: null
  node: JavaSyntaxNode
  labels: readonly string[]
  /** A `break` without a label ends it. */
  isBreakable: boolean
  end: JavaStep
  again: JavaStep | null
}

interface Scope {
  frames: Frame | null
  thrown: JavaStep
}

interface Labels {
  node: JavaSyntaxNode
  names: readonly string[]
}

const DECLARATIONS = new Set(['ClassBody', 'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration'])

/** The code that a method, constructor, initializer, or lambda runs. */
function javaCallableBody(callable: JavaSyntaxNode): JavaSyntaxNode | null {
  if (callable.name === 'Block') return callable
  return callable.name === 'LambdaExpression' ? callable.lastChild : callable.getChild('Block') ?? callable.getChild('ConstructorBody')
}

/** The nodes of a callable, without those of the functions and classes in it. */
function ownNodes(root: JavaSyntaxNode, name: string): JavaSyntaxNode[] {
  if (root.name === name) return [root]
  return children(root).filter((child) => child.name !== 'LambdaExpression' && !DECLARATIONS.has(child.name))
    .flatMap((child) => ownNodes(child, name))
}

/** All steps that can run from `starts` on. The ones where `goesOn` is false are the last on their way. */
export function followJavaFlow(starts: Iterable<JavaStep>, goesOn: (step: JavaStep) => boolean = () => true): Set<JavaStep> {
  const result = new Set(starts)
  for (const step of result) if (goesOn(step)) for (const next of step.next) result.add(next)
  return result
}

export function sameVariable(left: JavaVariable | null, right: JavaVariable | null): boolean {
  return left?.declaration?.from === right?.declaration?.from
}

/** Whether a step gives a variable another value, so that the old one is not read after it. */
export function replaces(step: JavaStep, variable: JavaVariable): boolean {
  return (step.kind === 'write' || step.kind === 'declare') && sameVariable(step.variable, variable)
}

/** Whether the value a variable has before one of `steps` can be read from there on. */
export function isReadFrom(steps: Iterable<JavaStep>, variable: JavaVariable): boolean {
  return [...followJavaFlow(steps, (step) => !replaces(step, variable))]
    .some((step) => step.kind === 'read' && sameVariable(step.variable, variable))
}

/** Lay out the steps of a callable. They are made from the last one to the first, so that each knows what follows. */
export function traceJavaFlow(code: JavaCode, callable: JavaSyntaxNode, evaluation: JavaEvaluation): JavaFlow {
  const jumps: JavaJump[] = []
  const followers = new Map<string, JavaStep[]>()
  const stepAt = (
    kind: JavaStep['kind'],
    { from, to }: JavaRange,
    next: JavaStep[],
    variable: JavaVariable | null = null,
  ): JavaStep => ({ kind, from, to, next, variable })

  const localAt = (node: JavaSyntaxNode | null | undefined): JavaVariable | null => {
    const variable = node ? variableAt(code, node) : null
    return variable?.declaration && !isMember(variable) ? variable : null
  }
  const partsOf = (node: JavaSyntaxNode): JavaSyntaxNode[] => (
    children(node).filter((part) => !COMMENTS.has(part.name) && part.name !== '{' && part.name !== '}')
  )
  /** Outside every `try`, an exception ends the callable whatever it left behind. */
  const isCaught = (scope: Scope): boolean => scope.thrown.next.length > 0
  const mayThrow = (node: JavaSyntaxNode, next: JavaStep, scope: Scope): JavaStep => (
    isCaught(scope) && evaluation.effectsOf(node).mayThrow ? stepAt('other', node, [next, scope.thrown]) : next
  )
  const runAll = (nodes: readonly JavaSyntaxNode[], next: JavaStep, scope: Scope): JavaStep => (
    nodes.reduceRight((after, node) => run(node, after, scope), next)
  )

  const groupOf = (node: JavaSyntaxNode): JavaOperandGroup => javaExpressionOf(code.source, node) ?? { from: node.from, to: node.to, operand: node }

  /** Evaluate a condition. The right side of `&&` runs only after a left side that is true. */
  const branch = (condition: JavaOperandGroup, whenTrue: JavaStep, whenFalse: JavaStep, scope: Scope): JavaStep => {
    if ('operator' in condition) {
      const { operator, left, right } = condition
      if (operator.text === '&&') return branch(left, branch(right, whenTrue, whenFalse, scope), whenFalse, scope)
      if (operator.text === '||') return branch(left, whenTrue, branch(right, whenTrue, whenFalse, scope), scope)
    } else {
      const node = condition.operand
      const parts = partsOf(node)
      if (node.name === 'ParenthesizedExpression' && parts.length === 3) return branch(groupOf(parts[1]), whenTrue, whenFalse, scope)
      if (node.name === 'BooleanLiteral') return textOf(code, node) === 'true' ? whenTrue : whenFalse
      if (node.name === 'UnaryExpression' && textOf(code, parts[0]) === '!') return branch(groupOf(parts[1]), whenFalse, whenTrue, scope)
    }
    return evaluate(condition, whenTrue === whenFalse ? whenTrue : stepAt('other', condition, [whenTrue, whenFalse]), scope)
  }

  const evaluate = (group: JavaOperandGroup, next: JavaStep, scope: Scope): JavaStep => {
    if (!('operator' in group)) return run(group.operand, next, scope)
    const { operator, left, right } = group
    const done = stepAt('other', group, [next])
    if (operator.text === '&&' || operator.text === '||') return branch(group, done, done, scope)
    const applied = isCaught(scope) && /^[/%]$/.test(operator.text) ? stepAt('other', group, [done, scope.thrown]) : done
    return evaluate(left, evaluate(right, applied, scope), scope)
  }

  /** Evaluate an expression, or the expressions in a declaration. */
  const run = (node: JavaSyntaxNode, next: JavaStep, scope: Scope): JavaStep => {
    const parts = partsOf(node)
    switch (node.name) {
      case 'Identifier': {
        const variable = isJavaExpression(node) ? localAt(node) : null
        return variable ? stepAt('read', node, [next], variable) : next
      }
      case 'LambdaExpression':
      case 'ClassBody':
      case 'ClassDeclaration':
        // What it uses from outside has to have its value when it is made.
        return descendants(node, (part) => part.name === 'Identifier' && isJavaExpression(part)).reduceRight((after, name) => {
          const variable = localAt(name)
          return variable && (variable.declaration!.from < node.from || variable.declaration!.from >= node.to)
            ? stepAt('read', name, [after], variable) : after
        }, next)
      case 'VariableDeclarator':
      case 'Resource': {
        const definition = node.getChild('Definition')
        if (!definition) break
        const variable = localAt(definition)
        const value = node.getChild('AssignOp') ? node.lastChild : null
        const written = value ? stepAt('write', definition, [next], variable) : next
        return stepAt('declare', definition, [value ? run(value, written, scope) : written], variable)
      }
      case 'AssignmentExpression': {
        const [target, operator, value] = expressionChildren(node)
        if (!target || !operator || !value) break
        const isCompound = textOf(code, operator) !== '='
        const variable = target.name === 'Identifier' ? localAt(target) : null
        const written = variable ? stepAt('write', target, [next], variable) : next
        const evaluated = run(value, mayThrow(node, written, scope), scope)
        if (!variable) return run(target, evaluated, scope)
        return isCompound ? stepAt('read', target, [evaluated], variable) : evaluated
      }
      case 'UpdateExpression': {
        const target = expressionChildren(node).find((part) => part.name !== 'UpdateOp')
        const variable = target?.name === 'Identifier' ? localAt(target) : null
        if (!target || !variable) break
        return stepAt('read', target, [mayThrow(node, stepAt('write', target, [next], variable), scope)], variable)
      }
      case 'BinaryExpression':
      case 'InstanceofExpression': {
        const group = groupOf(node)
        if ('operator' in group) return evaluate(group, next, scope)
        break
      }
      case 'TernaryExpression':
        if (parts.length !== 5) break
        return branch(groupOf(parts[0]), run(parts[2], next, scope), run(parts[4], next, scope), scope)
    }
    if (!EXPRESSION_NODES.has(node.name) && node.name !== 'ExplicitConstructorInvocation') return runAll(parts, next, scope)
    return runAll(parts, mayThrow(node, stepAt('other', node, [next]), scope), scope)
  }

  const leave = (
    node: JavaSyntaxNode,
    scope: Scope,
    goalOf: (frame: Goal) => JavaStep | null,
  ): JavaStep => {
    const cleanups: Array<(next: JavaStep) => JavaStep> = []
    let goal = end
    let target: JavaSyntaxNode | null = null
    for (let frame = scope.frames; frame && !target; frame = frame.outer) {
      if (frame.cleanup) cleanups.push(frame.cleanup)
      else {
        const found = goalOf(frame)
        if (!found) continue
        goal = found
        target = frame.node
      }
    }
    const step = stepAt('jump', node, [cleanups.reduceRight((next, cleanup) => cleanup(next), goal)])
    jumps.push({ node, target, step })
    return step
  }

  const enter = (node: JavaSyntaxNode, labels: Labels | null, endStep: JavaStep, again: JavaStep | null, scope: Scope): Scope => ({
    ...scope,
    frames: {
      outer: scope.frames,
      cleanup: null,
      node: labels?.node ?? node,
      labels: labels?.names ?? [],
      isBreakable: again !== null || node.name === 'SwitchStatement',
      end: endStep,
      again,
    },
  })

  const loop = (node: JavaSyntaxNode, next: JavaStep, scope: Scope, labels: Labels | null): JavaStep => {
    const parts = partsOf(node)
    const head = stepAt('other', node, [])
    if (node.name === 'WhileStatement') {
      const [, condition, body] = parts
      if (body) head.next.push(branch(groupOf(condition), exec(body, head, enter(node, labels, next, head, scope)), next, scope))
      return head
    }
    if (node.name === 'DoStatement') {
      const [, body, , condition] = parts
      const check = stepAt('other', node, [])
      if (condition) check.next.push(branch(groupOf(condition), head, next, scope))
      head.next.push(exec(body, check, enter(node, labels, next, check, scope)))
      return head
    }
    const [, spec, body] = parts
    if (!body) return next
    if (node.name === 'EnhancedForStatement') {
      const definition = spec.getChild('Definition')
      const iterable = expressionChildren(spec).at(-1)
      const element = stepAt('write', definition ?? spec, [exec(body, head, enter(node, labels, next, head, scope))], localAt(definition))
      head.next.push(element, next)
      if (isCaught(scope)) head.next.push(scope.thrown)
      return iterable ? run(iterable, head, scope) : head
    }
    const sections: JavaSyntaxNode[][] = [[], [], []]
    let section = 0
    for (const part of children(spec)) {
      // `int i = 0;` brings its own semicolon.
      if (part.name === 'LocalVariableDeclaration') sections[section].push(part)
      if (part.name === ';' || part.name === 'LocalVariableDeclaration') section += 1
      else sections[section]?.push(part)
    }
    const update = runAll(sections[2], head, scope)
    const again = exec(body, update, enter(node, labels, next, update, scope))
    const condition = sections[1].find((part) => EXPRESSION_NODES.has(part.name))
    head.next.push(condition ? branch(groupOf(condition), again, next, scope) : again)
    return runAll(sections[0], head, scope)
  }

  const attempt = (node: JavaSyntaxNode, next: JavaStep, scope: Scope): JavaStep => {
    const cleanupBlock = node.getChild('FinallyClause')?.getChild('Block')
    let inner = scope
    let done = next
    if (cleanupBlock) {
      const copies = new Map<JavaStep, JavaStep>()
      const cleanup = (after: JavaStep): JavaStep => {
        const copy = copies.get(after) ?? exec(cleanupBlock, after, scope)
        copies.set(after, copy)
        return copy
      }
      done = cleanup(next)
      inner = { frames: { outer: scope.frames, cleanup }, thrown: stepAt('thrown', node, [cleanup(scope.thrown)]) }
    }
    const handlers = node.getChildren('CatchClause').map((clause) => {
      const definition = clause.getChild('CatchFormalParameter')?.getChild('Definition') ?? null
      const block = clause.getChild('Block')
      return stepAt('write', definition ?? clause, [block ? exec(block, done, inner) : done], localAt(definition))
    })
    const body: Scope = handlers.length === 0 ? inner : { ...inner, thrown: stepAt('thrown', node, [...handlers, inner.thrown]) }
    const block = node.getChild('Block')
    const resources = node.getChild('ResourceSpecification')
    // The resources are closed at the end, which can fail as well.
    const closed = resources && isCaught(body) ? stepAt('other', node, [done, body.thrown]) : done
    const attempted = block ? exec(block, closed, body) : closed
    return resources ? runAll(children(resources), attempted, body) : attempted
  }

  /** Run a statement. It has a step of its own, so that one without variables is seen as well. */
  const exec = (node: JavaSyntaxNode, next: JavaStep, scope: Scope, labels: Labels | null = null): JavaStep => (
    stepAt('other', node, [execParts(node, next, scope, labels)])
  )

  const execParts = (node: JavaSyntaxNode, next: JavaStep, scope: Scope, labels: Labels | null): JavaStep => {
    const key = `${node.from}:${node.to}`
    followers.set(key, [...followers.get(key) ?? [], next])
    if (LOOPS.has(node.name)) return loop(node, next, scope, labels)
    const inner = labels || node.name === 'SwitchStatement' ? enter(node, labels, next, null, scope) : scope
    const parts = partsOf(node)
    switch (node.name) {
      case 'Block':
      case 'ConstructorBody':
        return parts.reduceRight((after, part) => exec(part, after, inner), next)
      case 'LabeledStatement': {
        const statement = parts.at(-1)!
        const names = [...labels?.names ?? [], textOf(code, parts[0])]
        return exec(statement, next, scope, { node: labels?.node ?? node, names })
      }
      case 'IfStatement': {
        const [, condition, then, , otherwise] = parts
        if (!then) break
        const [whenTrue, whenFalse] = [exec(then, next, inner), otherwise ? exec(otherwise, next, inner) : next]
        // Java treats both branches of `if (false)` as code that runs.
        return /^\(\s*(?:true|false)\s*\)$/.test(textOf(code, condition))
          ? stepAt('other', condition, [whenTrue, whenFalse])
          : branch(groupOf(condition), whenTrue, whenFalse, inner)
      }
      case 'SwitchStatement': {
        const [, value, block] = parts
        if (!block) break
        const entries: JavaStep[] = []
        let hasDefault = false
        partsOf(block).reduceRight((after, part) => {
          if (part.name !== 'SwitchLabel') return exec(part, after, inner)
          entries.push(after)
          hasDefault ||= part.getChild('default') !== null
          return after
        }, next)
        return run(value, stepAt('other', node, hasDefault ? entries : [...entries, next]), scope)
      }
      case 'TryStatement':
      case 'TryWithResourcesStatement':
        return attempt(node, next, inner)
      case 'SynchronizedStatement': {
        const [, lock, block] = parts
        return block ? run(lock, exec(block, next, inner), inner) : next
      }
      case 'ThrowStatement':
        return runAll(parts, stepAt('other', node, [scope.thrown]), scope)
      case 'ReturnStatement':
        return runAll(parts, leave(node, scope, () => null), scope)
      case 'BreakStatement':
      case 'ContinueStatement': {
        const label = node.getChild('Label')
        return leave(node, scope, (goal) => {
          if (label ? !goal.labels.includes(textOf(code, label)) : !goal.isBreakable) return null
          return node.name === 'BreakStatement' ? goal.end : goal.again
        })
      }
    }
    return runAll(parts, next, inner)
  }

  const body = javaCallableBody(callable)
  // At the start, so that no code in the callable covers it.
  const end = stepAt('other', { from: callable.from, to: callable.from }, [])
  const returnsValue = callable.name === 'MethodDeclaration'
    ? !callable.getChild('void')
    : body !== null && ownNodes(body, 'ReturnStatement').some((node) => expressionChildren(node).some(isJavaExpression))
  const missingReturn = returnsValue ? stepAt('other', end, []) : null
  const scope: Scope = { frames: null, thrown: stepAt('thrown', end, []) }
  const start = !body ? end : /^(?:Block|ConstructorBody)$/.test(body.name) ? exec(body, missingReturn ?? end, scope) : run(body, end, scope)
  jumps.sort((left, right) => left.node.from - right.node.from)
  return { start, missingReturn, jumps, after: ({ from, to }) => followers.get(`${from}:${to}`) ?? [] }
}
