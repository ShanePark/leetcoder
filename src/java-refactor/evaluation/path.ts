import type { JavaSyntaxNode } from '../types'
import { accessedName, codeOf, hasValue, operandsOf, outsideParentheses, withoutParentheses, type JavaCodeIndex } from './code-index'
import { addEffects, type Effects, type EffectAnalysis } from './effects'
import { isLibraryClass } from './places'

type Node = JavaSyntaxNode

/** What runs between the declaration of a variable and one of its uses. */
export interface EvaluationPath {
  effects: Effects
  /** The loop or lambda that can evaluate the use several times. */
  repeated: Node | null
  /** The statement or operator that can leave the use out. */
  conditional: Node | null
  /** The lambda or class body whose code runs at a time of its own. */
  captured: Node | null
  /** Whether that code can still run after the method around it has ended. */
  outlives: boolean
  /** The `try` that would catch what the use throws, though the declaration stands outside it. */
  guarded: Node | null
}

const CLASS_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody'])

/** Follow the evaluation from a declared variable to one of its uses. */
export function evaluationPath(code: JavaCodeIndex, effects: EffectAnalysis, variable: Node, use: Node): EvaluationPath {
  const declaration = variable.parent!
  const path: EvaluationPath = {
    effects: { reads: new Map(), writes: new Map(), exits: [], unreadable: null },
    repeated: null, conditional: null, captured: null, outlives: false, guarded: null,
  }
  const include = (nodes: Node[]): void => {
    for (const node of nodes) if (node.from >= variable.to) addEffects(path.effects, effects.of(node))
  }
  if (use.from > declaration.to) include(codeOf(declaration))
  for (let current = use; current.parent; current = current.parent) {
    const { parent } = current
    const parts = codeOf(parent)
    const isFirst = parts.find(hasValue)?.from === current.from
    // The part of a loop that holds both the variable and the use runs once for each variable.
    const isShared = parent.from <= variable.from && variable.to <= parent.to
    switch (parent.name) {
      case 'WhileStatement':
      case 'DoStatement':
      case 'EnhancedForStatement':
        if (isShared || (parent.name === 'EnhancedForStatement' && current.name === 'ForSpec')) break
        path.repeated = parent
        if (parent.name !== 'DoStatement' && current.name !== 'ParenthesizedExpression') path.conditional ??= parent
        include([parent])
        continue
      case 'ForStatement': {
        const spec = parent.getChild('ForSpec')!
        const isInHeader = spec.from <= variable.from && variable.to <= spec.to
        if (isShared && !isInHeader) break
        if (current.name === 'ForSpec' && use.to <= endOfInitialization(spec)) {
          include(codeOf(spec).filter((part) => part.to <= use.from))
          if (isInHeader) return path
          continue
        }
        path.repeated = parent
        if (current.name !== 'ForSpec') path.conditional ??= parent
        include([...codeOf(spec), ...parts.filter((part) => part.from >= spec.to)])
        if (isInHeader) return path
        continue
      }
      // The loop above decides which parts of its header run before the use.
      case 'ForSpec': if (parent.parent!.name === 'ForStatement') continue
        break
      case 'LambdaExpression':
      case 'ClassBody':
      case 'EnumBody':
      case 'InterfaceBody': {
        if (isShared) break
        path.captured = path.repeated = path.conditional = parent
        path.outlives ||= CLASS_BODIES.has(parent.name) || !runsWithinCall(code, parent)
        // Anything after the variable may run before this code does.
        for (let scope = declaration; scope.parent && !(scope.from <= parent.from && parent.to <= scope.to); scope = scope.parent) {
          include(codeOf(scope.parent).filter((part) => part.from >= declaration.from))
        }
        continue
      }
      case 'IfStatement':
      case 'TernaryExpression':
        if (!isFirst) path.conditional ??= parent
        break
      case 'BinaryExpression':
        if (!isFirst && ['&&', '||'].includes(code.text(parts[1]))) path.conditional ??= parent
        break
      case 'AssertStatement':
      case 'SwitchBlock':
      case 'CatchClause':
        if (!isShared) path.conditional ??= parent
        break
      case 'TryStatement':
      case 'TryWithResourcesStatement':
        path.guarded ??= parent
        break
      default:
    }
    include(partsBefore(code, parent, current.from))
    if (isShared) return path
  }
  return path
}

/** The children of a node that run before the code at a position in it. */
export function partsBefore(code: JavaCodeIndex, node: Node, position: number): Node[] {
  const before = codeOf(node).filter((part) => part.to <= position)
  const [first] = before.filter(hasValue)
  if (first && /^(?:IfStatement|TernaryExpression)$/.test(node.name)) return [first] // The other branch does not run.
  if (!first || node.name !== 'AssignmentExpression') return before
  // Java finds the assigned element first, but stores the value last.
  const target = withoutParentheses(first)
  const found = accessedName(target) ? target.name === 'FieldAccess' ? [target.firstChild!] : [] : operandsOf(target)
  return code.text(codeOf(node)[1]) === '=' ? found : [...found, target]
}

/** Where the part of a `for` header ends that runs once. */
function endOfInitialization(spec: Node): number {
  const declaration = spec.getChild('LocalVariableDeclaration')
  return declaration ? declaration.to : spec.getChild(';')?.from ?? spec.to
}

/** Whether a lambda is only used by the library call it is given to, as in `list.removeIf(x -> x > limit)`. */
function runsWithinCall(code: JavaCodeIndex, lambda: Node): boolean {
  let expression = outsideParentheses(lambda)
  while (expression.parent && ['ArgumentList', 'MethodInvocation'].includes(expression.parent.name)) {
    expression = outsideParentheses(expression.parent)
    if (expression.name === 'MethodInvocation'
      && !/^java\.(?:util\.(?!concurrent\.|Timer)|lang\.(?!Thread|Runtime))/.test(code.types.methodOf(expression)?.declaringType ?? '')) return false
  }
  if (expression.name !== 'MethodInvocation') return false
  // A comparator or a stream runs the lambda whenever it is used itself.
  const type = code.types.methodOf(expression)!.returnType
  return code.types.functionalSignature(type) === null && !isLibraryClass(type, /^java\.util\.(?:stream\.|(?:List)?Iterator$)/)
}
