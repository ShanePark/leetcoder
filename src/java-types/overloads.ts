import { InferenceContext } from './inference'
import type { Callable } from './members'
import { isInference, type Relations } from './relations'
import { completes } from './scope'
import { forEachChild, type BlockNode, type ExpressionNode, type JavaNode, type LambdaNode } from './syntax'
import { sameType, substitute, unboxed, type JavaType } from './types'

/** An argument as far as it matters for choosing an overload. */
export interface Argument {
  /** `poly` marks a generic call whose type arguments may still change with the parameter it is passed to. */
  readonly shape: 'value' | 'poly' | 'lambda' | 'methodRef' | 'unknown'
  readonly node: ExpressionNode | null
  readonly type: JavaType | null
}

export interface Selection {
  readonly callable: Callable | null
  /** The best guess when `callable` is null; null as well when nothing speaks for one overload. */
  readonly likely: Callable | null
  /** Whether trailing arguments are elements of the varargs parameter. */
  readonly isVariable: boolean
  /** Whether `likely` takes more arguments than the call has so far. */
  readonly isPartial?: boolean
  /** Set when several overloads fit equally well; `callable` is then only good for the result they agree on. */
  readonly ambiguous?: readonly Callable[]
}

/** The parameter type for the argument at `index`. */
export function formalAt(callable: Callable, index: number, isVariable: boolean): JavaType | null {
  const last = callable.parameters.length - 1
  if (!isVariable || index < last) return callable.parameters[index] ?? null
  const type = callable.parameters[last]
  return type?.kind === 'array' ? type.element : type ?? null
}

/** Values of the `return` statements that belong to a lambda body. */
export function returnedValues(block: BlockNode): ExpressionNode[] {
  const result: ExpressionNode[] = []
  const visit = (node: JavaNode): void => {
    if (node.kind === 'Lambda' || node.kind === 'Class') return
    if (node.kind === 'Return' && node.value) result.push(node.value)
    forEachChild(node, visit)
  }
  visit(block)
  return result
}

export class Overloads {
  constructor(private readonly relations: Relations) {}

  static fitsCount(callable: Callable, count: number): boolean {
    const { length } = callable.parameters
    return length === count || (callable.method.isVarargs && count >= length - 1)
  }

  select(callables: readonly Callable[], args: readonly Argument[]): Selection {
    for (const phase of ['strict', 'loose', 'variable'] as const) {
      const isVariable = phase === 'variable'
      /** Candidates that only fit if a class nobody knows extends their parameter type. */
      const assumed = new Set<Callable>()
      const applicable = callables.filter((callable) => {
        if (!(isVariable ? callable.method.isVarargs && Overloads.fitsCount(callable, args.length) : callable.parameters.length === args.length)) return false
        const before = this.relations.assumptions
        if (!this.isApplicable(callable, args, phase)) return false
        if (this.relations.assumptions > before) assumed.add(callable)
        return true
      })
      if (applicable.length === 0) continue
      if (applicable.length === 1) return { callable: applicable[0], likely: applicable[0], isVariable }
      const best = this.mostSpecific(applicable, args, isVariable)
      const isCertain = best !== null && !assumed.has(best) && args.every((arg, index) => arg.shape !== 'unknown'
        || applicable.every((other) => sameParameter(formalAt(other, index, isVariable), formalAt(best, index, isVariable))))
      if (isCertain) return { callable: best, likely: best, isVariable }
      const proven = applicable.filter((callable) => !assumed.has(callable))
      const likely = best && !assumed.has(best) ? best : this.mostSpecific(proven, args, isVariable)
      const [first] = applicable
      const isSameResult = applicable.every((other) => other.typeParameters.length === 0 && sameType(other.returnType, first.returnType))
      return { callable: isSameResult ? likely ?? first : null, likely, isVariable, ambiguous: applicable }
    }
    return { callable: null, likely: null, isVariable: false }
  }

  private isApplicable(callable: Callable, args: readonly Argument[], phase: 'strict' | 'loose' | 'variable'): boolean {
    const context = new InferenceContext(this.relations)
    const opened = context.open(callable.typeParameters, callable.substitution)
    return args.every((arg, index) => {
      const formal = formalAt(callable, index, phase === 'variable')
      if (!formal) return false
      const target = substitute(formal, opened)
      switch (arg.shape) {
        case 'unknown': return true
        case 'lambda': return this.lambdaFits(arg.node as LambdaNode, target)
        case 'methodRef': return isInference(target) || this.isFunctional(target)
        case 'poly': return this.polyFits(arg.type!, target, phase === 'strict')
        default: {
          const type = arg.type!
          if (type.kind === 'void') return false
          if (phase === 'strict' && type.kind !== 'null' && (type.kind === 'primitive') !== (target.kind === 'primitive')) return false
          return this.relations.compatible(type, target)
        }
      }
    })
  }

  /** A nested generic call is only compared by its class, since its type arguments adapt to the parameter. */
  private polyFits(type: JavaType, target: JavaType, isStrict: boolean): boolean {
    if (target.kind === 'primitive') return !isStrict && unboxed(type) !== null && this.relations.compatible(type, target)
    if (target.kind === 'class' && (type.kind === 'class' || type.kind === 'array')) {
      return this.relations.asSuper(type, target.name) !== null || (type.kind === 'class' && this.relations.mayExtend(type.name, target.name))
    }
    return this.relations.compatible(type, target)
  }

  private isFunctional(type: JavaType): boolean {
    return type.kind === 'class' && (this.relations.functionType(type) !== null || !this.relations.classes.isKnown(type.name))
  }

  lambdaFits(node: LambdaNode, target: JavaType, ignoresBody = false): boolean {
    if (isInference(target) || target.kind === 'typeVariable') return true
    if (target.kind !== 'class') return false
    const functionType = this.relations.functionType(target)
    if (!functionType) return !this.relations.classes.isKnown(target.name)
    if (functionType.parameters.length !== node.parameters.length) return false
    if (ignoresBody) return true
    const { body } = node
    const isVoid = functionType.returnType.kind === 'void'
    if (body.kind === 'Block') {
      const returnsValue = returnedValues(body).length > 0
      return isVoid ? !returnsValue : returnsValue || !completes(body) || body.statements.length === 0
    }
    return !isVoid || ['Call', 'New', 'Assign', 'Update', 'Missing', 'Name', 'Select'].includes(body.kind)
  }

  private mostSpecific(applicable: readonly Callable[], args: readonly Argument[], isVariable: boolean): Callable | null {
    const best = applicable.filter((candidate) => applicable.every((other) => other === candidate
      || this.isMoreSpecific(candidate, other, args, isVariable)))
    if (best.length <= 1) return best[0] ?? null
    // The same signature inherited along several paths.
    return best.find((candidate) => !candidate.method.isAbstract)
      ?? best.find((candidate) => best.every((other) => this.relations.subtype(candidate.returnType, other.returnType))) ?? best[0]
  }

  private isMoreSpecific(callable: Callable, other: Callable, args: readonly Argument[], isVariable: boolean): boolean {
    const context = new InferenceContext(this.relations)
    const opened = context.open(other.typeParameters, other.substitution)
    const count = isVariable ? Math.max(args.length, callable.parameters.length, other.parameters.length) : args.length
    for (let index = 0; index < count; index += 1) {
      const own = formalAt(callable, index, isVariable)
      const theirs = formalAt(other, index, isVariable)
      if (!own || !theirs) continue
      const target = substitute(theirs, opened)
      const shape = args[index]?.shape
      if (this.relations.subtype(own, target)) continue
      if ((shape !== 'lambda' && shape !== 'methodRef') || !this.isMoreSpecificFunction(own, target)) return false
    }
    return true
  }

  private isMoreSpecificFunction(own: JavaType, theirs: JavaType): boolean {
    const first = this.relations.functionType(own)
    const second = this.relations.functionType(theirs)
    if (!first || !second) return false
    if (second.returnType.kind === 'void') return true
    return first.returnType.kind !== 'void' && this.relations.subtype(first.returnType, second.returnType)
  }
}

function sameParameter(left: JavaType | null, right: JavaType | null): boolean {
  return left === right || (left !== null && right !== null && sameType(left, right))
}
