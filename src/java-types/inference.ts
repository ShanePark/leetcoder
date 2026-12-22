import { InferenceVariable, type Relations } from './relations'
import type { LambdaNode, MethodRefNode } from './syntax'
import {
  ANY_WILDCARD,
  CapturedVariable,
  OBJECT,
  UNKNOWN,
  isClass,
  mapType,
  someType,
  substitute,
  variableKey,
  type JavaSubstitution,
  type JavaType,
  type JavaTypeVariable,
} from './types'

export interface PendingFunction {
  readonly node: LambdaNode | MethodRefNode
  /** The functional interface type it must have; may hold inference variables. */
  readonly target: JavaType
}

/** The type arguments being worked out for a call together with the generic calls nested in its arguments. */
export class InferenceContext {
  readonly pending: PendingFunction[] = []
  /** Set when the arguments contradict each other. */
  failed = false
  /** How many raw values were taken for a parameterized type. */
  uncheckedCount = 0
  private readonly variables: InferenceVariable[] = []
  private readonly resolving = new Set<InferenceVariable>()

  constructor(private readonly relations: Relations) {}

  /** New variables for the type parameters of one call, with their declared bounds. */
  open(parameters: readonly JavaTypeVariable[], outer: JavaSubstitution): JavaSubstitution {
    const result = new Map<string, JavaType>()
    const created = parameters.map((parameter) => {
      const variable = new InferenceVariable(parameter)
      result.set(variableKey(parameter), variable)
      this.variables.push(variable)
      return variable
    })
    created.forEach((variable, index) => {
      for (const bound of parameters[index].bounds) {
        if (!isClass(bound, OBJECT.name)) this.relations.subtype(variable, substitute(substitute(bound, outer), result))
      }
    })
    return result
  }

  /** Remember the bounds; the returned function takes later ones back. */
  snapshot(): () => void {
    const saved = this.variables.map(({ equal, lower, upper, isIncomplete }) => ({ equal: [...equal], lower: [...lower], upper: [...upper], isIncomplete }))
    const { failed } = this
    return () => {
      this.failed = failed
      saved.forEach((state, index) => Object.assign(this.variables[index], state))
    }
  }

  /** Check a value of a known type against the type a parameter or a target has. */
  relate(type: JavaType | null, target: JavaType): void {
    if (!type || type.kind === 'unknown' || type.kind === 'void') {
      markIncomplete(target)
      return
    }
    let from: JavaType = type
    let to = target
    while (from.kind === 'array' && to.kind === 'array') [from, to] = [from.element, to.element]
    // A raw argument leaves the type arguments of its parameter open.
    if (from.kind === 'class' && from.args.length === 0 && to.kind === 'class' && to.args.length > 0
      && this.relations.asSuper(from, to.name)?.args.length === 0) {
      markIncomplete(to)
      if (to.args.some((arg) => arg.kind !== 'wildcard' || arg.variance !== 'any')) this.uncheckedCount += 1
    }
    if (!this.relations.compatible(type, target)) this.failed = true
  }

  /** Whether an argument or a target has said something about every variable in `type`. */
  isDeterminable(type: JavaType): boolean {
    return !someType(type, (part) => part instanceof InferenceVariable && !part.resolution && !hasOwnBound(part, new Set()))
  }

  /** Settle the variables in `type` so that a lambda parameter can have it. */
  settle(type: JavaType): void {
    someType(type, (part) => {
      if (part instanceof InferenceVariable && !part.resolution) {
        // Java would fall back to Object here; without a hint, not knowing is the better answer.
        if (!hasOwnBound(part, new Set())) part.isIncomplete = true
        this.resolve(part)
      }
      return false
    })
  }

  resolveAll(): void {
    for (const variable of this.variables) this.resolve(variable)
  }

  private resolve(variable: InferenceVariable): JavaType {
    if (variable.resolution) return variable.resolution
    this.resolving.add(variable)
    const result = this.solution(variable)
    this.resolving.delete(variable)
    variable.resolution = result
    return result
  }

  private solution(variable: InferenceVariable): JavaType {
    const equal = this.proper(variable.equal)
    if (equal.length > 0) return equal[0]
    const lower = this.proper(variable.lower)
    if (variable.isIncomplete) return UNKNOWN
    if (lower.length > 0) return this.relations.lub(lower)
    if (variable.isAwaited) return UNKNOWN
    const upper = this.proper(variable.upper).filter((type) => !isClass(type, OBJECT.name))
    return upper.length > 0 ? this.relations.glb(upper) : OBJECT
  }

  /** The bounds without inference variables; ones that lead back to a variable being resolved are left out. */
  private proper(bounds: readonly JavaType[]): JavaType[] {
    const isFree = (type: JavaType): boolean => !someType(type, (part) => part instanceof InferenceVariable)
    const result = bounds.filter(isFree)
    for (const bound of bounds) {
      if (isFree(bound)) continue
      if (bound instanceof InferenceVariable && this.resolving.has(bound)) continue
      const type = this.instantiate(bound)
      if (type.kind !== 'unknown') result.push(type)
    }
    return result
  }

  private instantiate(type: JavaType): JavaType {
    if (type instanceof InferenceVariable) {
      if (this.resolving.has(type) && !type.resolution) return ANY_WILDCARD
      return this.resolve(type)
    }
    if (type instanceof CapturedVariable) return type
    const result = mapType(type, (part) => this.instantiate(part))
    return result.kind === 'wildcard' && result.bound?.kind === 'wildcard' ? ANY_WILDCARD : result
  }
}

function hasOwnBound(variable: InferenceVariable, visited: Set<InferenceVariable>): boolean {
  if (visited.has(variable)) return false
  visited.add(variable)
  const isTelling = (type: JavaType): boolean => type instanceof InferenceVariable
    ? type.resolution !== null || hasOwnBound(type, visited)
    : !someType(type, (part) => part === variable)
  return variable.equal.some(isTelling) || variable.lower.some(isTelling) || variable.upper.some(isTelling)
}

/** Note that an argument which is still to be written may decide these variables. */
export function awaitArgument(type: JavaType): void {
  someType(type, (part) => {
    if (part instanceof InferenceVariable) part.isAwaited = true
    return false
  })
}

/** Note that an argument without a known type takes part in deciding these variables. */
export function markIncomplete(type: JavaType): void {
  someType(type, (part) => {
    if (part instanceof InferenceVariable) part.isIncomplete = true
    return false
  })
}
