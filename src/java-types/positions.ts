import { forEachChild, isExpression, type ExpressionNode, type JavaNode, type UnitNode } from './syntax'
import { TOKEN_CHAR, TOKEN_NUMBER, TOKEN_STRING, type JavaTokens } from './tokens'

/** Finds tokens and nodes by source offset. */
export class Positions {
  constructor(private readonly source: string, readonly tokens: JavaTokens, private readonly unit: UnitNode) {}

  /** Index of the first token that starts at or after `position`. */
  tokenAfter(position: number): number {
    const { from, count } = this.tokens
    let low = 0
    let high = count
    while (low < high) {
      const middle = (low + high) >> 1
      if (from[middle] < position) low = middle + 1
      else high = middle
    }
    return low
  }

  /** Index of the last token that ends by `position`, or with `touching` the last one that starts before it. */
  tokenBefore(position: number, touching = false): number {
    let index = this.tokenAfter(position) - 1
    if (!touching && index >= 0 && this.tokens.to[index] > position) index -= 1
    return index
  }

  /** Whether `position` lies within a literal, where nothing can be completed. */
  isInsideToken(index: number, position: number): boolean {
    const { kind, from, to, text } = this.tokens
    if (kind[index] === TOKEN_NUMBER) return to[index] >= position
    if (kind[index] !== TOKEN_STRING && kind[index] !== TOKEN_CHAR) return false
    const quote = text[index][0]
    const isTerminated = text[index].length > 1 && text[index].endsWith(quote)
    return position > from[index] && (position < to[index] || (position === to[index] && !isTerminated))
  }

  isInComment(position: number): boolean {
    return this.tokens.comments.some((comment) => comment.from < position && (position < comment.to
      || (position === comment.to && !this.source.slice(comment.from, comment.to).endsWith('*/'))))
  }

  /** The innermost node around `position`; with `starting`, one that starts there wins over one that ends there. */
  nodeAt(position: number, starting = false): JavaNode {
    let node: JavaNode = this.unit
    for (;;) {
      let next: JavaNode | null = null
      forEachChild(node, (child) => {
        if (child.from > position || child.to < position) return
        if (child.to === position && child.from < position && (starting || this.isFinished(child))) return
        if (child.from === position && next && !starting) return
        next = child
      })
      if (!next) return node
      node = next
    }
  }

  /** Whether nothing typed at the end of a node can still belong to it. */
  private isFinished(node: JavaNode): boolean {
    const last = this.source[node.to - 1]
    return last === ';' || last === '}'
  }

  /** The outermost expression that covers exactly this range. */
  expressionAt(from: number, to: number): ExpressionNode | null {
    let result: ExpressionNode | null = null
    const visit = (node: JavaNode): void => {
      if (result || node.from > from || node.to < to) return
      if (node.from === from && node.to === to && isExpression(node)) result = node
      else forEachChild(node, visit)
    }
    visit(this.unit)
    return result
  }
}
