import type { JavaSyntax } from '../java-recovery'
import type { JavaSyntaxNode } from './types'
import { children, descendants, TYPE_NODES } from './syntax'

type Node = JavaSyntaxNode

const BLOCKS = ['Block', 'ConstructorBody']
const CLASS_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody', 'AnnotationTypeBody'])
const DECLARATIONS = ['MethodDeclaration', 'ConstructorDeclaration', 'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'RecordDeclaration']

function hasError(node: Node): boolean {
  return descendants(node).some((part) => part.type.isError)
}

/** Tells where syntax errors leave the tree of a file too uncertain to rely on. */
export class BrokenCode {
  private readonly isIntact: boolean

  constructor(private readonly syntax: JavaSyntax, private readonly nodes: readonly Node[]) {
    this.isIntact = !nodes.some((node) => node.type.isError)
  }

  isReliable(node: Node): boolean {
    if (this.isIntact) return true
    const isName = node.name === 'Identifier'
    if (isName) {
      if (hasError(node.parent?.name === 'FieldAccess' && node.parent.lastChild!.from === node.from ? node.parent : node)) return false
    }
    for (let context = isName ? node.parent : node; context && !BLOCKS.includes(context.name) && !CLASS_BODIES.has(context.name); context = context.parent) {
      if (isName ? this.misreadsNames(context) : this.hasErrorBeside(context, node)) return false
    }
    for (let owner = node.parent; owner; owner = owner.parent) {
      if (DECLARATIONS.includes(owner.name)
        && children(owner).some((part) => !BLOCKS.includes(part.name) && !CLASS_BODIES.has(part.name) && hasError(part))) return false
    }
    return true
  }

  /** Broken casts and conditions that the parser reads as other expressions. */
  private misreadsNames(context: Node): boolean {
    return (context.name === 'ExpressionStatement' && context.getChild('TernaryExpression') !== null && hasError(context))
      || descendants(context).some((part) => part.name === 'MethodReference' && children(part).some((child) => TYPE_NODES.has(child.name)) && hasError(part))
  }

  /** An error in a context of a node, unless it is confined to another statement. */
  private hasErrorBeside(context: Node, node: Node): boolean {
    return descendants(context).some((part) => {
      if (!part.type.isError) return false
      let branch = part
      while (branch.parent && (branch.parent.name !== context.name || branch.parent.from !== context.from || branch.parent.to !== context.to)) branch = branch.parent
      return !(BLOCKS.includes(branch.name) || /Statement$/.test(branch.name)) || (branch.from <= node.from && node.to <= branch.to)
    })
  }

  /** Whether the tree accounts for every place in a range where a name is written. */
  coversName(name: string, range: { from: number; to: number }): boolean {
    const { source, unfinished } = this.syntax
    if (this.isIntact && unfinished.length === 0) return true
    for (const token of source.matchAll(/[$_\p{ID_Start}][$_\p{ID_Continue}]*/gu)) {
      const from = token.index
      const to = from + name.length
      if (token[0] !== name || from < range.from || to > range.to) continue
      if (this.nodes.some((node) => node.from <= from && to <= node.to && this.isText(node))) continue
      if (from > 0 && /[0-9]/.test(source[from - 1])) return false
      const parsed = this.nodes.find((node) => ['Identifier', 'Definition', 'TypeName'].includes(node.name) && node.from === from && node.to === to)
      if (!parsed || !this.isReliable(parsed)) return false
      // Whatever still becomes of `int a = `, the name means something else below it.
      if (parsed.name === 'Definition' && this.syntax.unfinishedIn(parsed)) return false
    }
    return true
  }

  /** A comment or literal that ends where it should. */
  private isText(node: Node): boolean {
    const end = { LineComment: '', IntegerLiteral: '', FloatingPointLiteral: '', BlockComment: '*/', TextBlock: '"""', CharacterLiteral: "'", StringLiteral: '"' }[node.name]
    return end !== undefined && this.syntax.source.slice(node.from, node.to).endsWith(end) && !hasError(node)
  }
}
