import type { SyntaxNode, Tree } from '@lezer/common'

/**
 * A syntax node whose children also include the tokens the grammar leaves out
 * of the tree, such as `->`, `::`, and the brackets of type arguments. An
 * unnamed token is named by its text. Children are read on first use, so
 * following one position down the tree stays cheap in a long document.
 */
export class JavaNode {
  private read: readonly JavaNode[] | null = null

  constructor(
    private readonly source: string,
    readonly syntax: SyntaxNode | null,
    readonly name: string,
    readonly from: number,
    readonly to: number,
    readonly parent: JavaNode | null = null,
    /** Position among the children of `parent`. */
    readonly index = 0,
  ) {}

  get children(): readonly JavaNode[] {
    this.read ??= this.readChildren()
    return this.read
  }

  /** What the parser could not read, or an empty node where something is missing. */
  get isError(): boolean {
    return this.name === '⚠'
  }

  get isComment(): boolean {
    return this.name === 'LineComment' || this.name === 'BlockComment'
  }

  private readChildren(): JavaNode[] {
    const children: JavaNode[] = []
    const first = this.syntax?.firstChild ?? null
    // `< >` is one node without children, unlike every other pair of brackets.
    if (!first && this.name !== 'TypeArguments') return children

    const add = (syntax: SyntaxNode | null, name: string, from: number, to: number): void => {
      // The spaces at the end of a line comment belong to no token, and in a file that ends too early the
      // parser stretches the last token over the line break after it. What `readJavaSyntax` completed the
      // code with stands over spaces as well.
      const end = isSpace(this.source, to - 1) ? from + this.source.slice(from, to).trimEnd().length : to
      if (end > from || to === from) children.push(new JavaNode(this.source, syntax, name, from, end, this, children.length))
    }
    let position = this.from
    const addUnnamedTokens = (to: number): void => {
      for (const match of this.source.slice(position, to).matchAll(/\S+/g)) {
        const from = position + match.index
        add(null, match[0], from, from + match[0].length)
      }
    }
    for (let node: SyntaxNode | null = first; node; node = node.nextSibling) {
      if (node.from > position) addUnnamedTokens(node.from)
      add(node, node.name, node.from, node.to)
      position = Math.max(position, node.to)
    }
    if (this.to > position) addUnnamedTokens(this.to)
    return children
  }
}

function isSpace(source: string, at: number): boolean {
  return /\s/.test(source.charAt(at))
}

/** The tokens of a file. The tree can also be the one that `readJavaSyntax` reads for it. */
export function javaRoot(source: string, tree: Tree): JavaNode {
  return new JavaNode(source, tree.topNode, tree.topNode.name, 0, tree.length)
}

/** Nodes that hold statements or members between braces. */
const BODIES: ReadonlySet<string> = new Set([
  'ClassBody', 'InterfaceBody', 'AnnotationTypeBody', 'EnumBody', 'Block', 'ConstructorBody', 'SwitchBlock',
])

export function isBody(node: JavaNode): boolean {
  return BODIES.has(node.name)
}

export const DECLARATIONS: ReadonlySet<string> = new Set([
  'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'AnnotationTypeDeclaration',
  'MethodDeclaration', 'ConstructorDeclaration', 'FieldDeclaration', 'ConstantDeclaration',
])

/** Statements that own another statement without a block around it. */
export const CONTROL_STATEMENTS: ReadonlySet<string> = new Set([
  'IfStatement', 'WhileStatement', 'ForStatement', 'EnhancedForStatement', 'DoStatement',
])

/** Nodes whose content stands between parentheses. */
export const PARENTHESES: ReadonlySet<string> = new Set([
  'ArgumentList', 'FormalParameters', 'InferredParameters', 'ParenthesizedExpression', 'CatchFormalParameter',
  'ResourceSpecification', 'ForSpec', 'AnnotationArgumentList', 'CastExpression',
])
