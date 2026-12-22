import { LOOPS } from '../../java-refactor/selection'
import { directChild } from './analysis'
import { insideParentheses, loopParts, ifParts, parts, statementsIn } from './statements'
import type { JavaSyntaxNode } from './types'

/** Code in these nodes runs on its own, so its jumps never leave it. */
const NESTED_CODE = new Set(['LambdaExpression', 'ClassBody'])

function labelOf(source: string, node: JavaSyntaxNode | null): string | null {
  const label = node && directChild(node, 'Label')
  return label ? source.slice(label.from, label.to) : null
}

/** Whether a `break` or `continue` inside a statement targets that statement. */
export function hasJumpTo(source: string, target: JavaSyntaxNode, jump: 'BreakStatement' | 'ContinueStatement'): boolean {
  const ownLabel = target.name === 'LabeledStatement'
    ? labelOf(source, target)
    : target.parent?.name === 'LabeledStatement' ? labelOf(source, target.parent) : null
  const visit = (node: JavaSyntaxNode, unlabeled: boolean): boolean => {
    if (NESTED_CODE.has(node.name)) return false
    if (node.name === jump) {
      const label = labelOf(source, node)
      return label === null ? unlabeled : label === ownLabel
    }
    const inner = unlabeled && !(node !== target
      && (LOOPS.has(node.name) || (jump === 'BreakStatement' && node.name === 'SwitchStatement')))
    return parts(node).some((child) => visit(child, inner))
  }
  return visit(target, target.name !== 'LabeledStatement')
}

/** Whether a loop has no condition that could end it. */
function runsForever(source: string, loop: JavaSyntaxNode): boolean {
  if (loop.name === 'ForStatement') {
    const header = directChild(loop, 'ForSpec')
    if (!header) return false
    const items = parts(header).slice(1)
    const condition = items[0]?.name === 'LocalVariableDeclaration'
      ? items[1]
      : items[items.findIndex((item) => item.name === ';') + 1]
    return !condition || condition.name === ';' || source.slice(condition.from, condition.to) === 'true'
  }
  const parentheses = directChild(loop, 'ParenthesizedExpression')
  const condition = parentheses && insideParentheses(parentheses)
  return condition !== null && source.slice(condition.from, condition.to) === 'true'
}

/** Whether execution can continue after a statement, by Java's own reachability rules (JLS 14.22). */
export function canCompleteNormally(source: string, statement: JavaSyntaxNode): boolean {
  const completes = (node: JavaSyntaxNode | null): boolean => !node || canCompleteNormally(source, node)
  switch (statement.name) {
    case 'ReturnStatement':
    case 'ThrowStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return false
    case 'Block':
    case 'ConstructorBody':
      return statementsIn(statement).every(completes)
    case 'SynchronizedStatement':
      return completes(directChild(statement, 'Block'))
    case 'LabeledStatement':
      return completes(parts(statement).at(-1)!) || hasJumpTo(source, statement, 'BreakStatement')
    case 'IfStatement': {
      const branches = ifParts(statement)
      return !branches?.otherwise || completes(branches.then) || completes(branches.otherwise)
    }
    case 'WhileStatement':
    case 'ForStatement':
      return !runsForever(source, statement) || hasJumpTo(source, statement, 'BreakStatement')
    case 'DoStatement':
      return hasJumpTo(source, statement, 'BreakStatement') || (!runsForever(source, statement)
        && (completes(loopParts(statement)?.body ?? null) || hasJumpTo(source, statement, 'ContinueStatement')))
    case 'SwitchStatement': {
      const block = directChild(statement, 'SwitchBlock')
      const items = block ? statementsIn(block) : []
      const last = items.at(-1)
      return !items.some((item) => item.name === 'SwitchLabel' && directChild(item, 'default'))
        || !last || last.name === 'SwitchLabel' || completes(last)
        || hasJumpTo(source, statement, 'BreakStatement')
    }
    case 'TryStatement':
    case 'TryWithResourcesStatement': {
      const finallyClause = directChild(statement, 'FinallyClause')
      if (finallyClause && !completes(directChild(finallyClause, 'Block'))) return false
      return completes(directChild(statement, 'Block'))
        || statement.getChildren('CatchClause').some((clause) => completes(directChild(clause, 'Block')))
    }
    default:
      return true
  }
}
