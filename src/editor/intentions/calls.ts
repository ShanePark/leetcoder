import type { JavaMethod, JavaType, JavaTypeModel } from '../../java-types'
import {
  children,
  descendants,
  directChild,
  isStaticContext,
  JAVA_KEYWORDS,
  lineEnd,
  lineStart,
  nearestAncestor,
  PUNCTUATION_NODES,
  textOf,
  TYPE_BODIES,
} from './analysis'
import type { JavaIntentionContext, JavaSyntaxNode } from './types'

/** A method call, or the creation of an object, in the source. */
export interface JavaCallSite {
  node: JavaSyntaxNode
  isCreation: boolean
  /** The method, or the simple name of the created class. */
  name: string
  nameFrom: number
  nameTo: number
  argumentList: JavaSyntaxNode
  arguments: JavaSyntaxNode[]
}

/** The type declared in this file whose member a call names. */
export interface JavaCallOwner {
  body: JavaSyntaxNode
  isStatic: boolean
  /** The call names an object or a class, so the member can belong to a class other than the caller's. */
  isQualified: boolean
}

const CALL_NODES = new Set(['MethodInvocation', 'ObjectCreationExpression'])
const TYPE_DECLARATIONS = new Set(['ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration'])
const CREATED_TYPES = new Set(['TypeName', 'ScopedTypeName', 'GenericType'])

function calledName(node: JavaSyntaxNode): JavaSyntaxNode | null {
  if (node.name === 'MethodInvocation') {
    const name = directChild(node, 'MethodName')
    return name && (directChild(name, 'Identifier') ?? name)
  }
  let type = children(node).find((child) => CREATED_TYPES.has(child.name)) ?? null
  if (type?.name === 'GenericType') type = type.firstChild
  return type?.name === 'ScopedTypeName' ? type.lastChild : type
}

/** Whether a child of an argument list is one of the arguments. */
export function isArgument(child: JavaSyntaxNode): boolean {
  return !PUNCTUATION_NODES.has(child.name) && child.name !== 'LineComment' && child.name !== 'BlockComment' && !child.type.isError
}

export function argumentsOf(argumentList: JavaSyntaxNode): JavaSyntaxNode[] {
  return children(argumentList).filter(isArgument)
}

export function callSite(source: string, node: JavaSyntaxNode): JavaCallSite | null {
  const nameNode = calledName(node)
  const argumentList = directChild(node, 'ArgumentList')
  if (!nameNode || !argumentList) return null
  const name = textOf(source, nameNode)
  if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) || JAVA_KEYWORDS.has(name)) return null
  return {
    node,
    isCreation: node.name === 'ObjectCreationExpression',
    name,
    nameFrom: nameNode.from,
    nameTo: nameNode.to,
    argumentList,
    arguments: argumentsOf(argumentList),
  }
}

/** Every call and creation in the file. */
export function allCalls({ source, root }: JavaIntentionContext): JavaCallSite[] {
  return descendants(root, (node) => CALL_NODES.has(node.name))
    .map((node) => callSite(source, node))
    .filter((call): call is JavaCallSite => call !== null)
}

/**
 * The calls a cursor may mean, the likeliest first. On a method name it is that
 * call alone; elsewhere the calls around the cursor, then the others on its line,
 * because the cursor is commonly at the start of the line a compiler error names.
 */
export function callsAt(context: JavaIntentionContext): JavaCallSite[] {
  const { source, cursor } = context
  const from = lineStart(source, cursor)
  const to = lineEnd(source, cursor)
  const candidates = allCalls(context).flatMap((call) => {
    const around = call.node.from <= cursor && cursor <= call.node.to
    if (!around && (call.nameFrom < from || call.nameTo > to)) return []
    // The `new` of a creation belongs to the name.
    const start = call.isCreation ? call.node.from : call.nameFrom
    return [{ call, around, distance: Math.max(start - cursor, cursor - call.nameTo, 0) }]
  })
  const exact = candidates.filter((candidate) => candidate.distance === 0)
  const size = ({ call: { node } }: { call: JavaCallSite }): number => node.to - node.from
  return (exact.length > 0 ? exact : candidates)
    .sort((left, right) => (
      Number(right.around) - Number(left.around)
      || (left.around ? size(left) - size(right) : left.distance - right.distance)
      || left.call.node.from - right.call.node.from
    ))
    .map(({ call }) => call)
}

/** The body of a type that this file declares. */
export function typeBody({ source, root, model }: JavaIntentionContext, qualifiedName: string): JavaSyntaxNode | null {
  const simpleName = qualifiedName.slice(qualifiedName.lastIndexOf('.') + 1)
  for (const declaration of descendants(root, (node) => TYPE_DECLARATIONS.has(node.name))) {
    const name = directChild(declaration, 'Definition')
    if (!name || textOf(source, name) !== simpleName || model.typeNameOf(name)?.qualifiedName !== qualifiedName) continue
    return children(declaration).find((child) => TYPE_BODIES.has(child.name)) ?? null
  }
  return null
}

/** A position where names mean what they mean in the members of a type. The model reads a gap between two as the header. */
export function memberPlace(body: JavaSyntaxNode): number {
  return children(body).find(({ name }) => !PUNCTUATION_NODES.has(name) && !/Comment$/.test(name))?.from ?? body.from + 1
}

/** The name of the type a body belongs to, or null for an anonymous class. */
export function typeNameOfBody(source: string, body: JavaSyntaxNode): string | null {
  const declaration = body.parent
  const name = declaration && TYPE_DECLARATIONS.has(declaration.name) ? directChild(declaration, 'Definition') : null
  return name && textOf(source, name)
}

/** The grammar reads a record as a method, so its members look like local variables. */
export function isInRecord(source: string, node: JavaSyntaxNode): boolean {
  for (let current: JavaSyntaxNode | null = node; current; current = current.parent) {
    if (current.name !== 'MethodDeclaration') continue
    const type = directChild(current, 'TypeName')
    if (type && textOf(source, type) === 'record') return true
  }
  return false
}

/** Where the member a call names is or would be declared; null when that is outside this file. */
export function ownerOf(context: JavaIntentionContext, call: JavaCallSite): JavaCallOwner | null {
  const { source, model } = context
  const { node } = call
  if (isInRecord(source, node)) return null
  if (call.isCreation) {
    const type = model.typeNameOf({ from: call.nameFrom, to: call.nameTo })
    const body = type?.kind === 'class' && type.declaration ? typeBody(context, type.qualifiedName) : null
    return body && { body, isStatic: false, isQualified: true }
  }
  const receiver = children(node).find((child) => child.name !== 'TypeArguments' && child.name !== '.')
  if (!receiver || receiver.name === 'MethodName' || receiver.name === 'this') {
    const body = nearestAncestor(node, TYPE_BODIES)
    return body && { body, isStatic: isStaticContext(source, node), isQualified: false }
  }
  const type = model.typeOf(receiver)
  if (type) {
    const body = type.kind === 'class' ? typeBody(context, type.name) : null
    return body && { body, isStatic: false, isQualified: true }
  }
  const named = model.typeNameOf(receiver)
  const body = named?.kind === 'class' && named.declaration ? typeBody(context, named.qualifiedName) : null
  return body && { body, isStatic: true, isQualified: true }
}

/** Methods or constructors with the name of a call, whether or not they take its arguments. */
export function candidatesOf(model: JavaTypeModel, call: Pick<JavaCallSite, 'argumentList'>): readonly JavaMethod[] {
  return model.callAt(call.argumentList.from + 1)?.candidates ?? []
}

/** The body of the type that declares a method, when this file does. */
export function declaringBody({ root }: JavaIntentionContext, method: JavaMethod): JavaSyntaxNode | null {
  return method.declaration && nearestAncestor(root.resolveInner(method.declaration.from, 1), TYPE_BODIES)
}

function mentionsVariable(type: JavaType, method: JavaMethod): boolean {
  switch (type.kind) {
    case 'typeVariable': return method.typeParameters.some(({ name, owner }) => name === type.name && owner === type.owner)
    case 'array': return mentionsVariable(type.element, method)
    case 'class': return type.args.some((arg) => mentionsVariable(arg, method))
    case 'wildcard': return type.bound !== null && mentionsVariable(type.bound, method)
    default: return false
  }
}

/** What an argument offers a parameter. The parameter decides on what `new ArrayList<>()` and `List.of()` leave open. */
function passedType(model: JavaTypeModel, argument: JavaSyntaxNode): JavaType | null {
  const type = model.typeOf(argument)
  const isOpen = type?.kind === 'class' && CALL_NODES.has(argument.name)
    && type.args.some((arg) => arg.kind === 'class' && arg.name === 'java.lang.Object')
  return isOpen ? { ...type, args: [] } : type
}

/** Whether an argument may be passed where a method takes `parameter`; true when a type is not known. */
export function mayPass(model: JavaTypeModel, method: JavaMethod, argument: JavaSyntaxNode, parameter: JavaType): boolean {
  if (mentionsVariable(parameter, method)) return true
  const type = passedType(model, argument)
  return type === null || model.isAssignable(type, parameter) !== false
}

/** Whether a method can be called with these arguments; one whose type is not known fits everywhere. */
export function accepts(model: JavaTypeModel, method: JavaMethod, given: readonly JavaSyntaxNode[]): boolean {
  const { parameters, isVarargs } = method
  if (given.length === parameters.length && given.every((argument, index) => mayPass(model, method, argument, parameters[index]!.type))) return true
  if (!isVarargs || given.length < parameters.length - 1) return false
  const last = parameters.at(-1)!.type
  const element = last.kind === 'array' ? last.element : last
  return given.every((argument, index) => mayPass(model, method, argument, index < parameters.length - 1 ? parameters[index]!.type : element))
}
