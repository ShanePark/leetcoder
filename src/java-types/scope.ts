import type { CaseNode, ClassNode, ExpressionNode, JavaNode, PatternNode, StatementNode, VariableNode } from './syntax'

export interface ScopeVisitor {
  /** Variables declared by one construct, latest first. Return true to stop. */
  variables: (nodes: readonly VariableNode[], scope: JavaNode) => boolean
  /** A class whose members are visible; `isStatic` when there is no instance of it. */
  classBody: (node: ClassNode, isStatic: boolean) => boolean
}

/**
 * Visit everything that declares a name visible at `position`, innermost first.
 * `hosts` gives the position of an expression that was parsed apart from the
 * file, whose own offsets have no meaning in it.
 */
export function walkScopes(
  start: JavaNode,
  position: number,
  hosts: ReadonlyMap<JavaNode, number>,
  visitor: ScopeVisitor,
): void {
  let child: JavaNode | null = null
  let isStatic = false
  for (let node: JavaNode | null = start; node; node = node.parent) {
    const limit: number = child ? child.from : position
    let found: VariableNode[] = []
    switch (node.kind) {
      case 'Block':
      case 'Case': {
        for (const statement of node.statements) {
          if (statement.from >= limit) break
          if (statement.kind === 'Local') {
            if (statement !== child) found.push(...statement.variables.filter((variable) => variable.nameTo <= limit))
          } else if (statement !== child) {
            found.push(...introducedBy(statement))
          }
        }
        if (node.kind === 'Case' && !(child && node.labels.includes(child as ExpressionNode))) found.unshift(...caseVariables(node, child))
        break
      }
      case 'Switch':
        // The groups of an old switch share one block.
        for (const group of node.cases) {
          if (group === child || child?.kind !== 'Case' || child.isArrow) break
          for (const statement of group.statements) if (statement.kind === 'Local') found.push(...statement.variables)
        }
        break
      case 'Local':
        // A declarator sees the ones before it and, in its own initializer, itself.
        found = node.variables.filter((variable) => child ? variable.from <= child.from : variable.nameTo <= position)
        break
      case 'Variable':
        if (node.role === 'enumConstant' || node.modifiers.includes('static')) isStatic = true
        break
      case 'For':
        for (const init of node.init) {
          if (init.kind === 'Local' && init !== child) found.push(...init.variables.filter((variable) => variable.nameTo <= limit))
        }
        if (child && child !== node.condition && node.condition && !node.init.includes(child as never)) {
          found.push(...patternVariables(node.condition, true))
        }
        break
      case 'ForEach':
        if (child ? child === node.body : position > node.iterable.to) found = [node.variable]
        break
      case 'If':
        if (child === node.whenTrue) found = patternVariables(node.condition, true)
        else if (child && child === node.whenFalse) found = patternVariables(node.condition, false)
        break
      case 'While':
        if (child === node.body) found = patternVariables(node.condition, true)
        break
      case 'Conditional':
        if (child === node.whenTrue) found = patternVariables(node.condition, true)
        else if (child === node.whenFalse) found = patternVariables(node.condition, false)
        break
      case 'Binary':
        if (child === node.right && node.operator === '&&') found = patternVariables(node.left, true)
        else if (child === node.right && node.operator === '||') found = patternVariables(node.left, false)
        break
      case 'Lambda':
        if (!child || child === node.body) found = [...node.parameters]
        break
      case 'Method':
        if (!child || child === node.body) {
          found = node.isCompact ? [...(node.parent as ClassNode).components] : [...node.parameters]
        }
        break
      case 'Try':
        if (!child || child === node.block || node.resources.includes(child as ExpressionNode)) {
          for (const resource of node.resources) {
            if (resource.kind === 'Variable' && resource.nameTo <= (child === resource ? position : limit)) found.push(resource)
          }
        }
        break
      case 'Catch':
        if (node.variable && child !== node.variable) found = [node.variable]
        break
      case 'Class':
        if (!child || child.from >= node.bodyFrom) {
          if (visitor.classBody(node, isStatic)) return
        }
        if (node.form !== 'class' && node.form !== 'anonymous') isStatic = true
        if (node.modifiers.includes('static')) isStatic = true
        break
      default:
        break
    }
    if (found.length > 0 && visitor.variables(found.reverse(), node)) return
    if (node.kind === 'Method' && node.modifiers.includes('static')) isStatic = true
    if (node.kind === 'Initializer' && node.isStatic) isStatic = true
    const hosted = hosts.get(node)
    if (hosted === undefined) {
      child = node
    } else {
      child = null
      position = hosted
    }
  }
}

function caseVariables(node: CaseNode, child: JavaNode | null): VariableNode[] {
  const result = node.labels.flatMap((label) => label.kind === 'Pattern' ? declaredBy(label) : [])
  if (node.guard && child !== node.guard) result.push(...patternVariables(node.guard, true))
  return result
}

function declaredBy(pattern: PatternNode): VariableNode[] {
  return [...pattern.variable ? [pattern.variable] : [], ...(pattern.nested ?? []).flatMap(declaredBy)]
}

/** Pattern variables that are bound once a condition had the given outcome. */
export function patternVariables(condition: ExpressionNode, outcome: boolean): VariableNode[] {
  switch (condition.kind) {
    case 'InstanceOf': return outcome ? declaredBy(condition.pattern) : []
    case 'Paren': return patternVariables(condition.expression, outcome)
    case 'Unary': return condition.operator === '!' ? patternVariables(condition.operand, !outcome) : []
    case 'Binary':
      return condition.operator === (outcome ? '&&' : '||')
        ? [...patternVariables(condition.left, outcome), ...patternVariables(condition.right, outcome)] : []
    default: return []
  }
}

/** Pattern variables that a statement leaves bound for the statements after it. */
function introducedBy(statement: StatementNode): VariableNode[] {
  if (statement.kind === 'Labeled') return introducedBy(statement.body)
  if (statement.kind === 'While') return patternVariables(statement.condition, false)
  if (statement.kind !== 'If') return []
  const whenFalse = patternVariables(statement.condition, false)
  if (whenFalse.length > 0 && !completes(statement.whenTrue)) return whenFalse
  const whenTrue = patternVariables(statement.condition, true)
  return whenTrue.length > 0 && statement.whenFalse && !completes(statement.whenFalse) ? whenTrue : []
}

/** Whether the statement after this one can be reached, judged by its last statement. */
export function completes(statement: StatementNode): boolean {
  switch (statement.kind) {
    case 'Return':
    case 'Throw':
    case 'Yield':
    case 'Jump': return false
    case 'Block': return statement.statements.length === 0 || completes(statement.statements.at(-1)!)
    case 'If': return !statement.whenFalse || completes(statement.whenTrue) || completes(statement.whenFalse)
    default: return true
  }
}
