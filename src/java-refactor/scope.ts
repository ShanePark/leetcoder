import { JAVA_TYPE_IMPORTS } from '../completions/model'
import { readJavaSyntax, type JavaSyntax } from '../java-recovery'
import type { JavaType, JavaTypeModel, JavaVariable } from '../java-types'
import type { JavaRange, JavaSyntaxNode } from './types'
import { EXPRESSION_NODES } from './syntax'
import { groupJavaOperands, javaOperandGroupAt, javaOperandRun, type JavaOperandGroup } from './operators'

/** A file with the meaning of its names and expressions. */
export interface JavaCode {
  readonly source: string
  readonly root: JavaSyntaxNode
  readonly types: JavaTypeModel
}

/** A whole file. `root` and `types` know it with every statement that is still being written completed, `source` as it is. */
export interface JavaFile extends JavaCode {
  readonly syntax: JavaSyntax
  /** The number of the line that a position is on. */
  readonly line: (position: number) => number
}

export function readJavaCode(types: JavaTypeModel): JavaFile {
  const { source } = types
  const syntax = readJavaSyntax(source)
  return {
    source,
    syntax,
    root: syntax.tree.topNode,
    types: syntax.source === source ? types : types.withSource(syntax.source),
    line: (position) => source.slice(0, position).split(/\r\n|\r|\n/).length,
  }
}

/** Why the code at a node cannot be relied on, or null when it can. `range` is the part of it that has to be finished. */
export function whyUnreadable({ line, syntax }: JavaFile, node: JavaSyntaxNode, range?: JavaRange): string | null {
  const error = syntax.errorAt(node, range)
  if (!error) return null
  return error.isKnown ? `Fix the syntax error on line ${line(error.at)} first.` : `The code on line ${line(error.at)} could not be read.`
}

const OPERATIONS = new Set(['BinaryExpression', 'InstanceofExpression'])
const TYPE_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody', 'EnumBodyDeclarations', 'AnnotationTypeBody'])
const CALLABLES = new Set(['MethodDeclaration', 'ConstructorDeclaration', 'StaticInitializer', 'LambdaExpression'])

export function textOf(code: JavaCode, node: { from: number; to: number }): string {
  return code.source.slice(node.from, node.to)
}

/**
 * A type as a declaration at `position` writes it, null when it is not known.
 * A class that nothing imports for the editor is written in full.
 */
export function javaTypeText({ types }: JavaCode, type: JavaType | null, position: number): string | null {
  if (!type || type.kind === 'null' || type.kind === 'void') return null
  let text = types.format(type, position)
  for (const qualifiedName of types.importsFor(type, position)) {
    const simpleName = qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
    if (JAVA_TYPE_IMPORTS[simpleName] === qualifiedName) continue
    text = text.replace(new RegExp(`(?<![\\w$.])${simpleName}(?![\\w$])`, 'g'), qualifiedName)
  }
  return text
}

/** The last name of `a.b`, which is a member and not a variable of its own. */
function isJavaMemberName(node: JavaSyntaxNode): boolean {
  return node.parent?.name === 'FieldAccess' && node.parent.firstChild?.from !== node.from
}

/** Whether a node is an expression, not a name that belongs to a call, a member, a label, or an annotation. */
export function isJavaExpression(node: JavaSyntaxNode): boolean {
  if (!EXPRESSION_NODES.has(node.name) || node.name === 'ArrayInitializer' || node.type.isError) return false
  if (node.name !== 'Identifier' && node.name !== 'this') return true
  const parent = node.parent?.name
  return !isJavaMemberName(node)
    // The method of `Integer::compare`.
    && !(parent === 'MethodReference' && node.from !== node.parent!.from)
    && parent !== 'MethodName' && parent !== 'Annotation' && parent !== 'MarkerAnnotation' && parent !== 'ElementValuePair'
    && parent !== 'BreakStatement' && parent !== 'ContinueStatement'
}

/** Whether a name can stand for a variable, unlike the name of a method, a label, or an annotation. */
export function isJavaVariableName(node: JavaSyntaxNode): boolean {
  return node.name === 'Identifier' && (isJavaExpression(node) || isJavaMemberName(node))
}

/** The variable a name reads, writes, or declares; null for the name of a type, package, method, or label. */
export function variableAt(code: JavaCode, node: JavaSyntaxNode): JavaVariable | null {
  return node.name === 'Definition' || isJavaVariableName(node) ? code.types.variableOf(node) : null
}

/** Whether a variable lives in an object or class, where other methods can reach it. */
export function isMember(variable: JavaVariable): boolean {
  return variable.kind === 'field' || variable.kind === 'enumConstant' || variable.kind === 'recordComponent'
}

/** Whether a name stands for a class, as `Math` and `Map.Entry` do in `Math.max(a, b)` and `Map.Entry.comparingByKey()`. */
export function isTypeName(code: JavaCode, node: JavaSyntaxNode): boolean {
  const name = node.name === 'FieldAccess' ? node.lastChild! : node
  if (name.name !== 'Identifier' || code.types.variableOf(name)) return false
  return code.types.typeNameOf(node) !== null || /^[A-Z]/.test(textOf(code, name))
}

/** The expression a node stands for, or null when Java groups its operators in another way. */
export function javaExpressionOf(source: string, node: JavaSyntaxNode): JavaOperandGroup | null {
  if (!OPERATIONS.has(node.name)) return { from: node.from, to: node.to, operand: node }
  const run = javaOperandRun(source, node)
  return run && javaOperandGroupAt(run, node.from, node.to)
}

/** Every expression inside a node, outer ones before the ones they contain. */
export function collectJavaExpressions(source: string, root: JavaSyntaxNode): JavaOperandGroup[] {
  const result: JavaOperandGroup[] = []
  const addOperations = (group: JavaOperandGroup): void => {
    if (!('operator' in group)) return
    result.push(group)
    addOperations(group.left)
    addOperations(group.right)
  }
  const visit = (node: JavaSyntaxNode): void => {
    if (OPERATIONS.has(node.name)) {
      if (!node.parent || !OPERATIONS.has(node.parent.name) || (node.from === root.from && node.to === root.to)) {
        const run = javaOperandRun(source, node)
        if (run) addOperations(groupJavaOperands(run))
      }
    } else if (isJavaExpression(node)) {
      result.push({ from: node.from, to: node.to, operand: node })
    }
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child)
  }
  visit(root)
  return result
}

/** The innermost method, constructor, initializer, or lambda around a node. */
export function enclosingJavaCallable(node: JavaSyntaxNode, lambdas = true): JavaSyntaxNode | null {
  let current: JavaSyntaxNode | null = node.parent
  while (current) {
    if (CALLABLES.has(current.name) && (lambdas || current.name !== 'LambdaExpression')) return current
    if (current.name === 'Block' && current.parent && TYPE_BODIES.has(current.parent.name)) return current
    current = current.parent
  }
  return null
}

/** The method, constructor, field, or initializer of the innermost type around a node. */
export function enclosingJavaMember(node: JavaSyntaxNode): JavaSyntaxNode | null {
  let current: JavaSyntaxNode | null = node
  while (current && !TYPE_BODIES.has(current.parent?.name ?? '')) current = current.parent
  return current
}
