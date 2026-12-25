import { isPrimitive, type JavaType, type JavaVariable } from '../java-types'
import type { JavaSyntaxNode } from './types'
import { descendants, nearestAncestor } from './syntax'
import { accessedName, operandsOf, outsideParentheses, withoutParentheses, type JavaCodeIndex } from './evaluation/code-index'
import { isLibraryClass } from './evaluation/places'
import { InliningRefusal } from './inlining-refusal'
import { javaOperandRun } from './operators'

type Node = JavaSyntaxNode

const LOOPS = new Set(['WhileStatement', 'DoStatement', 'ForStatement'])
const LITERALS = /^(?:(?:Integer|FloatingPoint|Boolean|Character|String)Literal|TextBlock)$/
const OPERATIONS = /^(?:Parenthesized|Binary|Unary|Ternary|Cast)Expression$/

/** A value that is written where a variable was read or a method called. */
interface InlinedRead {
  name: string
  type: JavaType | null
  value: Node
  /** The value is a constant expression, though what it replaces need not be one. */
  isLiteral: boolean
  /** What it replaces is a constant expression already. */
  isConstant: boolean
}

export function isJavaLiteral(node: Node): boolean {
  return LITERALS.test(node.name)
}

/** Tells which expressions Java works out while it compiles, and treats differently because of that. */
export class JavaConstants {
  private readonly known = new Map<number, boolean>()

  constructor(private readonly code: JavaCodeIndex) {}

  isConstantVariable(variable: JavaVariable): boolean {
    const initializer = variable.isFinal ? this.code.initializerOf(variable) : null
    if (!initializer) return false
    let result = this.known.get(initializer.from)
    if (result === undefined) {
      // For a variable that is defined through itself.
      this.known.set(initializer.from, false)
      result = (isPrimitive(variable.type) || isLibraryClass(variable.type, /^java\.lang\.String$/)) && this.isConstantExpression(initializer)
      this.known.set(initializer.from, result)
    }
    return result
  }

  isConstantExpression(node: Node): boolean {
    if (isJavaLiteral(node)) return true
    const name = accessedName(node)
    const variable = name && this.code.variable(name)
    if (variable) return this.isConstantVariable(variable)
    return OPERATIONS.test(node.name) && operandsOf(node).every((operand) => this.isConstantExpression(operand))
      && (node.name !== 'CastExpression' || isPrimitive(this.code.types.typeOf(node)) || isLibraryClass(this.code.types.typeOf(node), /^java\.lang\.String$/))
  }

  /** Refuse a place where it matters that the value is a constant, or an object of its own. */
  checkUse({ name, type, value, isLiteral, isConstant }: InlinedRead, use: Node): void {
    const { code } = this
    const line = code.line(use.from)
    const expression = outsideParentheses(use)
    const parent = expression.parent!
    const becomesConstant = isLiteral && !isConstant
    const isUse = (node: Node): boolean => node.from >= use.from && node.to <= use.to
    // `flag ? letter : 98` is a `char`, `flag ? letter : number` an `int`.
    if (becomesConstant && parent.name === 'TernaryExpression' && operandsOf(parent)[0].from !== expression.from) {
      const other = operandsOf(parent).slice(1).find((branch) => branch.from !== expression.from)
      const theirs = other ? code.types.typeOf(other) : null
      if (!type || !theirs || code.types.format(type) !== code.types.format(theirs)) {
        throw new InliningRefusal(`The literal would change the type of the expression on line ${line}.`)
      }
    }
    if (becomesConstant) {
      const loop = nearestAncestor(use, LOOPS)
      const condition = loop && (loop.name === 'ForStatement' ? operandsOf(loop.getChild('ForSpec')!)[0] : loop.getChild('ParenthesizedExpression'))
      const isConstantWithUse = (node: Node): boolean => isUse(node) || this.isConstantExpression(node)
        || (OPERATIONS.test(node.name) && operandsOf(node).every(isConstantWithUse))
      if (condition && condition.from <= use.from && use.to <= condition.to && isConstantWithUse(condition)) {
        throw new InliningRefusal(`The condition of the loop on line ${line} would always be the same, which Java can reject.`)
      }
    }
    if (isConstant || !isLibraryClass(type, /^java\.lang\.String$/)
      || ['Identifier', 'FieldAccess', 'ArrayAccess', 'null'].includes(withoutParentheses(value).name)) return
    // Equal strings are not always the same object, but equal constant ones are.
    let root = expression
    while (root.parent && ['BinaryExpression', 'ParenthesizedExpression'].includes(root.parent.name)) root = root.parent
    const run = descendants(root).map((node) => javaOperandRun(code.source, node)).find((found) => found?.operators.some(({ text }) => /^[=!]=$/.test(text)))
    if (run && !run.operands.some((operand) => operand.name === 'null')) {
      throw new InliningRefusal(`Line ${line} compares ${name} by identity, which inlining can change.`)
    }
  }
}
