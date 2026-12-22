import type { Callable } from './members'
import type { ExpressionNode, JavaNode, VariableNode } from './syntax'
import type { JavaType } from './types'

export interface ResolvedCall {
  /** Null when the arguments do not single out one of the candidates. */
  callable: Callable | null
  /** The best guess when an argument without a known type leaves several candidates. */
  likely: Callable | null
  candidates: readonly Callable[]
  /** The type each argument was checked against; may hold inference variables. */
  formals: readonly JavaType[]
}

/** The type of an expression, or a way to work it out once the call around it is solved. */
export type RecordedType = JavaType | null | (() => JavaType | null)

interface Layer {
  types: Map<ExpressionNode, RecordedType>
  variables: Map<VariableNode, JavaType | null>
  calls: Map<JavaNode, ResolvedCall>
  /** Calls whose type depends on where they stand. */
  poly: Set<ExpressionNode>
  roots: Set<ExpressionNode>
}

function newLayer(): Layer {
  return { types: new Map(), variables: new Map(), calls: new Map(), poly: new Set(), roots: new Set() }
}

/** Results of attribution. Trying out an overload writes to a layer that can be dropped. */
export class Records {
  private readonly layers: Layer[] = [newLayer()]

  private get top(): Layer {
    return this.layers[this.layers.length - 1]
  }

  /** Run `attempt` on a new layer and keep what it recorded when `keep` accepts the result. */
  speculate<T>(attempt: () => T, keep: (result: T) => boolean): T {
    this.layers.push(newLayer())
    let accepted = false
    try {
      const result = attempt()
      accepted = keep(result)
      return result
    } finally {
      const layer = this.layers.pop()!
      if (accepted) {
        const { top } = this
        for (const [node, type] of layer.types) top.types.set(node, type)
        for (const [node, type] of layer.variables) top.variables.set(node, type)
        for (const [node, call] of layer.calls) top.calls.set(node, call)
        for (const node of layer.poly) top.poly.add(node)
        for (const node of layer.roots) top.roots.add(node)
      }
    }
  }

  setType(node: ExpressionNode, type: RecordedType): void {
    this.top.types.set(node, type)
  }

  type(node: ExpressionNode): RecordedType | undefined {
    for (let index = this.layers.length - 1; index >= 0; index -= 1) {
      const type = this.layers[index].types.get(node)
      if (type !== undefined) return type
    }
    return undefined
  }

  setVariable(node: VariableNode, type: JavaType | null): void {
    this.top.variables.set(node, type)
  }

  variable(node: VariableNode): JavaType | null | undefined {
    for (let index = this.layers.length - 1; index >= 0; index -= 1) {
      const type = this.layers[index].variables.get(node)
      if (type !== undefined) return type
    }
    return undefined
  }

  setCall(node: JavaNode, call: ResolvedCall): void {
    this.top.calls.set(node, call)
  }

  call(node: JavaNode): ResolvedCall | null {
    for (let index = this.layers.length - 1; index >= 0; index -= 1) {
      const call = this.layers[index].calls.get(node)
      if (call) return call
    }
    return null
  }

  setPoly(node: ExpressionNode): void {
    this.top.poly.add(node)
  }

  isPoly(node: ExpressionNode): boolean {
    return this.layers.some((layer) => layer.poly.has(node))
  }

  finishRoot(node: ExpressionNode): void {
    this.top.roots.add(node)
  }

  isFinished(node: ExpressionNode): boolean {
    return this.layers.some((layer) => layer.roots.has(node))
  }
}
