import { javaLanguage } from '../../java-language'
import { readJavaSyntax } from '../../java-recovery'
import type { JavaTypeModel } from '../../java-types'
import type { JavaIntentionContext, JavaSyntaxNode } from './types'

export { JAVA_KEYWORDS } from '../../java-refactor/names'
export { statementEnd } from '../../java-refactor/syntax'

/** Class members, and the class body itself for an initializer block. */
export const MEMBER_NODES = new Set([
  'MethodDeclaration', 'ConstructorDeclaration', 'StaticInitializer', 'FieldDeclaration', 'ClassBody',
])
/** Bodies of the types that a member can be added to. */
export const TYPE_BODIES = new Set(['ClassBody', 'InterfaceBody', 'EnumBody'])
export const PUNCTUATION_NODES = new Set(['(', ')', ',', '[', ']', '{', '}', '.', ';'])

/** Read a file, either with every statement that is still being written completed, or as it is. */
export function readJava(
  source: string, model: JavaTypeModel, completes: boolean, syntax = readJavaSyntax(source),
): Pick<JavaIntentionContext, 'source' | 'syntax' | 'root' | 'model'> {
  const read = completes || syntax.source === source ? syntax : { source, tree: javaLanguage.parser.parse(source) }
  return { source, syntax, root: read.tree.topNode, model: model.source === read.source ? model : model.withSource(read.source) }
}

export function children(node: JavaSyntaxNode): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    result.push(child)
  }
  return result
}

export function directChild(node: JavaSyntaxNode, name: string): JavaSyntaxNode | null {
  return children(node).find((child) => child.name === name) ?? null
}

export function descendants(node: JavaSyntaxNode, predicate?: (candidate: JavaSyntaxNode) => boolean): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = []
  const visit = (current: JavaSyntaxNode): void => {
    if (!predicate || predicate(current)) {
      result.push(current)
    }
    for (let child = current.firstChild; child; child = child.nextSibling) {
      visit(child)
    }
  }
  visit(node)
  return result
}

export function nearestAncestor(node: JavaSyntaxNode | null, names: ReadonlySet<string>): JavaSyntaxNode | null {
  let current = node
  while (current) {
    if (names.has(current.name)) {
      return current
    }
    current = current.parent
  }
  return null
}

export function lineBreakFor(source: string): string {
  return source.match(/\r\n|\r|\n/)?.[0] ?? '\n'
}

export function lineStart(source: string, position: number): number {
  let result = Math.max(0, Math.min(position, source.length))
  while (result > 0 && source[result - 1] !== '\n' && source[result - 1] !== '\r') {
    result -= 1
  }
  return result
}

export function lineEnd(source: string, position: number): number {
  let result = Math.max(0, Math.min(position, source.length))
  while (result < source.length && source[result] !== '\n' && source[result] !== '\r') result += 1
  return result
}

export function leadingIndent(source: string, position: number): string {
  const prefix = source.slice(lineStart(source, position), position)
  return /^[ \t]*/.exec(prefix)?.[0] ?? ''
}

export function textOf(source: string, node: JavaSyntaxNode): string {
  return source.slice(node.from, node.to)
}

/** The name a type, method, or variable declaration declares. */
export function declaredName(source: string, declaration: JavaSyntaxNode): string | null {
  const definition = directChild(declaration, 'Definition')
  return definition && textOf(source, definition)
}

export function classBodyFor(node: JavaSyntaxNode): JavaSyntaxNode | null {
  return nearestAncestor(node, new Set(['ClassBody']))
}

/** Whether code at a node runs without an instance of its class. */
export function isStaticContext(source: string, node: JavaSyntaxNode): boolean {
  const member = nearestAncestor(node, MEMBER_NODES)
  if (member?.name === 'StaticInitializer') return true
  const modifiers = member && member.name !== 'ClassBody' ? directChild(member, 'Modifiers') : null
  return modifiers !== null && /\bstatic\b/.test(source.slice(modifiers.from, modifiers.to))
}
