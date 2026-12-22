import { children, classBodyFor, leadingIndent, MEMBER_NODES, nearestAncestor, statementEnd } from './analysis'
import { indentationUnit } from './render'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

const COMMENT_NODES = new Set(['LineComment', 'BlockComment'])
export const LOOP_NODES = new Set(['WhileStatement', 'DoStatement', 'ForStatement', 'EnhancedForStatement'])
/** Nodes that hold a sequence of statements. */
export const SEQUENCE_NODES = new Set(['Block', 'ConstructorBody', 'SwitchBlock'])
const EXPRESSION_BOUNDARIES = new Set([
  'ArgumentList', 'ArrayInitializer', 'Block', 'ClassBody', 'LambdaExpression', 'ForSpec', 'SwitchBlock',
])

export function isComment(node: JavaSyntaxNode): boolean {
  return COMMENT_NODES.has(node.name)
}

export function hasComment(node: JavaSyntaxNode): boolean {
  return children(node).some(isComment)
}

/** Children without comments, so grammar positions can be destructured. */
export function parts(node: JavaSyntaxNode): JavaSyntaxNode[] {
  return children(node).filter((child) => !isComment(child))
}

export function containsNode(node: JavaSyntaxNode, test: (candidate: JavaSyntaxNode) => boolean): boolean {
  return test(node) || children(node).some((child) => containsNode(child, test))
}

/**
 * Whether all code at a node is written and was parsed cleanly. The grammar does
 * not know every Java statement, and after an error the structure is a guess.
 * With `part` only that much of it has to be finished.
 */
export function isCleanlyParsed({ syntax }: JavaIntentionContext, node: JavaSyntaxNode, part?: JavaSyntaxNode): boolean {
  return nearestAncestor(node, MEMBER_NODES) !== null && syntax.errorAt(node, part) === null
}

/** Whether no code follows a statement in its block, not even the start of another one. */
export function endsBlock({ syntax }: JavaIntentionContext, statement: JavaSyntaxNode): boolean {
  return followingStatements(statement).length === 0 && !syntax.unfinishedIn({ from: statement.to, to: statement.parent!.to })
}

function chainAt(root: JavaSyntaxNode, position: number, side: 1 | -1): JavaSyntaxNode[] {
  const result: JavaSyntaxNode[] = []
  for (let node: JavaSyntaxNode | null = root.resolveInner(position, side); node; node = node.parent) result.push(node)
  return result
}

function smaller(left: JavaSyntaxNode | undefined, right: JavaSyntaxNode | undefined): JavaSyntaxNode | null {
  if (!left || !right) return left ?? right ?? null
  return right.to - right.from < left.to - left.from ? right : left
}

/** The innermost node touching the cursor that passes the test. */
export function enclosingNode(
  { root, position }: JavaIntentionContext,
  test: (node: JavaSyntaxNode) => boolean,
): JavaSyntaxNode | null {
  return smaller(chainAt(root, position, 1).find(test), chainAt(root, position, -1).find(test))
}

/** Like `enclosingNode`, without leaving the arguments or the nested code the cursor is in. */
export function enclosingExpression(
  { root, position }: JavaIntentionContext,
  test: (node: JavaSyntaxNode) => boolean,
): JavaSyntaxNode | null {
  const find = (side: 1 | -1): JavaSyntaxNode | undefined => {
    const chain = chainAt(root, position, side)
    const boundary = chain.findIndex((node) => (
      EXPRESSION_BOUNDARIES.has(node.name) && node.from < position && position < node.to
    ))
    return chain.slice(0, boundary < 0 ? chain.length : boundary).find(test)
  }
  return smaller(find(1), find(-1))
}

/** The expression between the parentheses of a condition. */
export function insideParentheses(node: JavaSyntaxNode): JavaSyntaxNode | null {
  return parts(node).find((child) => child.name !== '(' && child.name !== ')') ?? null
}

export interface IfParts {
  parentheses: JavaSyntaxNode
  condition: JavaSyntaxNode
  then: JavaSyntaxNode
  elseKeyword: JavaSyntaxNode | null
  otherwise: JavaSyntaxNode | null
}

export function ifParts(statement: JavaSyntaxNode): IfParts | null {
  const [, parentheses, then, elseKeyword, otherwise] = parts(statement)
  const condition = parentheses && insideParentheses(parentheses)
  if (!condition || !then || (elseKeyword && !otherwise)) return null
  return { parentheses, condition, then, elseKeyword: elseKeyword ?? null, otherwise: otherwise ?? null }
}

/** The condition or `for` header, or null for `do`, and the body of a loop. */
export function loopParts(statement: JavaSyntaxNode): { header: JavaSyntaxNode | null; body: JavaSyntaxNode } | null {
  const [, second, third] = parts(statement)
  if (statement.name === 'DoStatement') return second ? { header: null, body: second } : null
  return second && third ? { header: second, body: third } : null
}

/** The end of the code that introduces a body, the opening brace included. */
export function headerEnd(header: JavaSyntaxNode, body: JavaSyntaxNode): number {
  return body.name === 'Block' ? body.from + 1 : header.to
}

/** The statements of a block, or the single statement that stands without one. */
export function statementsIn(node: JavaSyntaxNode): JavaSyntaxNode[] {
  if (!SEQUENCE_NODES.has(node.name)) return [node]
  return parts(node).filter((child) => child.name !== '{' && child.name !== '}')
}

/** The only statement of a branch, looking through its braces, unless a comment would be lost with them. */
export function onlyStatement(branch: JavaSyntaxNode): JavaSyntaxNode | null {
  if (branch.name !== 'Block') return branch
  const statements = statementsIn(branch)
  return statements.length === 1 && !hasComment(branch) ? statements[0]! : null
}

/** Statements that follow in the same block or the same `case`. */
export function followingStatements(statement: JavaSyntaxNode): JavaSyntaxNode[] {
  if (!statement.parent || !SEQUENCE_NODES.has(statement.parent.name)) return []
  const rest = statementsIn(statement.parent).filter((child) => child.from >= statement.to)
  const label = rest.findIndex((child) => child.name === 'SwitchLabel')
  return label < 0 ? rest : rest.slice(0, label)
}

/** Names declared by local variable statements directly in the list. */
export function declaredNames(source: string, statements: readonly JavaSyntaxNode[]): string[] {
  return statements
    .filter((statement) => statement.name === 'LocalVariableDeclaration')
    .flatMap((statement) => statement.getChildren('VariableDeclarator'))
    .flatMap((declarator) => declarator.getChildren('Definition'))
    .map((definition) => source.slice(definition.from, definition.to))
}

/**
 * Source text moved to another indentation. The first line comes without any.
 * Null when it holds a text block, whose value depends on its indentation.
 */
export function movedText(
  source: string,
  from: number,
  to: number,
  indent: string,
  base = leadingIndent(source, from),
): string | null {
  const text = source.slice(from, statementEnd(source, { from, to }))
  if (text.includes('"""')) return null
  return text.split('\n')
    .map((line, index) => index > 0 && line.trim() !== '' && line.startsWith(base) ? indent + line.slice(base.length) : line)
    .join('\n')
}

/** The code and comments of a branch without its braces, moved to another indentation; null when it has none. */
export function movedBody(source: string, branch: JavaSyntaxNode, indent: string): string | null {
  if (branch.name !== 'Block') return movedText(source, branch.from, branch.to, indent)
  const content = children(branch).slice(1, -1)
  if (content.length === 0) return null
  const first = content[0]!
  // A comment behind the opening brace says nothing about the indentation below it.
  const behindBrace = isComment(first) && !source.slice(branch.from, first.from).includes('\n')
  const measured = behindBrace ? content[1] ?? first : first
  return movedText(source, first.from, content.at(-1)!.to, indent, leadingIndent(source, measured.from))
}

/** The indentation of the line a statement starts on, and one level deeper. */
export function indentationAt(source: string, node: JavaSyntaxNode): { indent: string; inner: string } {
  const indent = leadingIndent(source, node.from)
  const classBody = classBodyFor(node)
  return { indent, inner: indent + (classBody ? indentationUnit(source, classBody) : '    ') }
}

/** An action that replaces one piece of code and leaves the cursor at its start. */
export function replacement(
  { source }: JavaIntentionContext,
  action: Pick<JavaIntention, 'id' | 'label' | 'detail'>,
  range: { from: number; to: number },
  insert: string,
): JavaIntention {
  // `return(a) == b` has no space of its own before the expression.
  const space = /[\w$]/.test(source.charAt(range.from - 1)) && /^[\w$]/.test(insert) ? ' ' : ''
  return {
    ...action,
    anchor: range.from,
    plan: {
      source,
      changes: [{ from: range.from, to: range.to, insert: space + insert }],
      selection: { from: range.from, to: range.from },
    },
  }
}
