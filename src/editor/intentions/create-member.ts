import { sameType, unboxed, type JavaType, type JavaTypeModel, type JavaTypeVariable } from '../../java-types'
import { children, descendants, directChild, leadingIndent, lineBreakFor, PUNCTUATION_NODES, textOf } from './analysis'
import { accepts, allCalls, candidatesOf, memberPlace, ownerOf, type JavaCallOwner, type JavaCallSite } from './calls'
import { importChanges, planEdits } from './edits'
import { valueType, wantedType } from './expected'
import { expressionName, freeName } from './naming'
import {
  indentationUnit,
  insertionAfterMember,
  insertionBeforeClassClose,
  memberText,
  type JavaGeneratedMember,
  type JavaGeneratedParameter,
  type JavaGeneratedType,
} from './render'
import type { JavaIntention, JavaIntentionChange, JavaIntentionContext, JavaMethodCreationPlan, JavaSyntaxNode } from './types'

/** A type as it is written at `position`. One that is not known becomes `Object`, for the user to correct. */
export function generatedType(model: JavaTypeModel, type: JavaType | null, position: number): JavaGeneratedType {
  const text = type ? model.format(type, position) : 'Object'
  return { type: text, isGuess: text === 'Object' }
}

/** The type of the parameter that takes an argument. */
export function argumentType(model: JavaTypeModel, argument: JavaSyntaxNode): JavaType | null {
  const type = valueType(model, argument)
  // `list.get(0)` is an `Integer` only because a list cannot hold an `int`.
  return type && argument.name === 'MethodInvocation' ? unboxed(type) ?? type : type
}

function typeVariables(type: JavaType): JavaTypeVariable[] {
  switch (type.kind) {
    case 'typeVariable': return [type]
    case 'array': return typeVariables(type.element)
    case 'class': return type.args.flatMap(typeVariables)
    case 'wildcard': return type.bound ? typeVariables(type.bound) : []
    default: return []
  }
}

/** `<T extends Comparable<T>> ` for the type variables that do not mean the same at `position`. */
function typeParameters(model: JavaTypeModel, types: readonly JavaType[], position: number, isStatic: boolean): string {
  const used = new Map(types.flatMap(typeVariables).map((variable) => [variable.name, variable]))
  const missing = [...used.values()].filter((variable) => {
    const known = model.resolveType(variable.name, position)
    return isStatic || !known || !sameType(known, variable)
  })
  if (missing.length === 0) return ''
  const declared = missing.map(({ name, bounds }) => (
    bounds.length > 0 ? `${name} extends ${bounds.map((bound) => model.format(bound, position)).join(' & ')}` : name
  ))
  return `<${declared.join(', ')}> `
}

export function signatureText(name: string, returnType: string, parameters: readonly { type: string; name: string }[]): string {
  return `${returnType}${returnType && ' '}${name}(${parameters.map((parameter) => `${parameter.type} ${parameter.name}`).join(', ')})`
}

/** The member of a type body that a node is in. */
export function memberAround(node: JavaSyntaxNode, body: JavaSyntaxNode): JavaSyntaxNode | null {
  let member: JavaSyntaxNode | null = node
  const isBody = ({ name, from }: JavaSyntaxNode): boolean => name === 'EnumBodyDeclarations' || from === body.from
  while (member?.parent && !isBody(member.parent)) member = member.parent
  return member
}

/** The calls of the method that a call names, in all of which nothing takes the arguments; that call comes first. */
function callsOfMissing(context: JavaIntentionContext, call: JavaCallSite, owner: JavaCallOwner): JavaCallSite[] {
  const { model } = context
  return [call, ...allCalls(context).filter((other) => (
    other.name === call.name && !other.isCreation && other.arguments.length === call.arguments.length && other.node.from !== call.node.from
    && ownerOf(context, other)?.body.from === owner.body.from
    && !candidatesOf(model, other).some((method) => accepts(model, method, other.arguments))
  ))]
}

/** The first of the types that stands in the given relation to all of them. */
function typeForAll(types: readonly (JavaType | null)[], fits: (type: JavaType, other: JavaType) => boolean): JavaType | null {
  const known = types.filter((type): type is JavaType => type !== null && type.kind !== 'void')
  return known.find((type) => known.every((other) => fits(type, other))) ?? known[0] ?? null
}

/** The type of the result that serves every call. */
function resultType(context: JavaIntentionContext, calls: readonly JavaCallSite[]): JavaType | null {
  const { source, model } = context
  const wanted = calls.map(({ node }) => ({ node, type: wantedType(context, node) }))
  // An assertion takes any type and shows one value of the result; other code limits what the result may be.
  const isAsserted = ({ node }: { node: JavaSyntaxNode }): boolean => {
    const outer = node.parent?.name === 'ArgumentList' ? directChild(node.parent.parent!, 'MethodName') : null
    return outer !== null && textOf(source, outer).startsWith('assert')
  }
  // `Object` is what an assertion that does not name a value asks for.
  const says = (type: JavaType | null): boolean => type?.kind !== 'class' || type.name !== 'java.lang.Object'
  const types = (asserted: boolean) => wanted.filter((use) => isAsserted(use) === asserted && says(use.type)).map(({ type }) => type)
  return typeForAll(types(false), (type, other) => model.isAssignable(type, other) !== false)
    ?? typeForAll(types(true), (type, other) => model.isAssignable(other, type) !== false)
    ?? wanted[0]!.type
}

/** Create the method that a call names. */
export function createMethod(context: JavaIntentionContext, call: JavaCallSite, owner: JavaCallOwner): JavaMethodCreationPlan {
  const { source, model } = context
  const { body, isStatic, isQualified } = owner
  const place = memberPlace(body)
  const calls = callsOfMissing(context, call, owner)
  const types = call.arguments.map((_, index) => typeForAll(
    calls.map((other) => argumentType(model, other.arguments[index]!)),
    (type, other) => model.isAssignable(other, type) !== false,
  ))
  const names = new Set<string>()
  const parameters: JavaGeneratedParameter[] = call.arguments.map((argument, index) => {
    const name = freeName(expressionName(context, argument, types[index]!), (candidate) => names.has(candidate))
    names.add(name)
    return { ...generatedType(model, types[index]!, place), name }
  })
  const wanted = resultType(context, calls)
  const returnType = generatedType(model, wanted, place)
  const known = [...types, wanted].filter((type): type is JavaType => type !== null)
  const isInterface = body.name === 'InterfaceBody'
  const modifiers = `${isInterface ? '' : isQualified ? 'public ' : 'private '}${isStatic ? 'static ' : ''}`

  // A method for the caller's own class goes right after the calling method;
  // one for another class goes at the end of that class.
  const member = isQualified ? null : memberAround(call.node, body)
  const caller = member?.name === 'MethodDeclaration' ? member : null
  const unit = indentationUnit(source, body)
  const memberIndent = caller ? leadingIndent(source, caller.from) : `${leadingIndent(source, body.to - 1)}${unit}`
  const generated = memberText(source, {
    modifiers: modifiers + typeParameters(model, known, place, isStatic),
    returnType,
    name: call.name,
    parameters,
    statements: isInterface && !isStatic ? null : [],
  }, memberIndent, unit)
  const change = caller
    ? insertionAfterMember(source, caller, generated.text)
    : insertionBeforeClassClose(source, body, generated.text)
  return {
    ...memberPlan(source, change, generated, importChanges(source, known.flatMap((type) => model.importsFor(type, place)))),
    name: call.name,
    returnType: returnType.type,
    parameters: parameters.map(({ name, type }) => ({ type, name })),
  }
}

export function memberPlan(
  source: string,
  change: JavaIntentionChange,
  generated: JavaGeneratedMember,
  others: readonly JavaIntentionChange[],
): ReturnType<typeof planEdits> {
  // The change may surround the generated text with line breaks.
  const offset = change.insert.indexOf(generated.text)
  const placed = ({ from, to }: { from: number; to: number }) => ({ change, from: from + offset, to: to + offset })
  return planEdits(source, [change, ...others], { selection: placed(generated.selection), fields: generated.fields.map(placed) })
}

interface InstanceField { name: string; type: JavaType | null; isFinal: boolean }

/** Fields that a constructor may have to set, in their order in the class. */
function unsetFields({ source, model }: JavaIntentionContext, body: JavaSyntaxNode): InstanceField[] {
  return body.getChildren('FieldDeclaration').flatMap((declaration) => {
    const modifiers = directChild(declaration, 'Modifiers')
    if (modifiers && /\bstatic\b/.test(textOf(source, modifiers))) return []
    return declaration.getChildren('VariableDeclarator').filter((variable) => !directChild(variable, 'AssignOp')).flatMap((variable) => {
      const name = directChild(variable, 'Definition')
      const field = name && model.variableOf(name)
      return field ? [{ name: field.name, type: field.type, isFinal: field.isFinal }] : []
    })
  })
}

/**
 * The field that each argument of `new Edge(to, 3)` sets: the one with its name,
 * otherwise the next one that is left. Null when they do not fit together.
 */
function fieldsForArguments(
  { source, model }: JavaIntentionContext,
  call: JavaCallSite,
  fields: readonly InstanceField[],
): InstanceField[] | null {
  const fits = (argument: JavaSyntaxNode, { type }: InstanceField): boolean => {
    const given = model.typeOf(argument)
    return !given || !type || typeVariables(type).length > 0 || model.isAssignable(given, type) !== false
  }
  const named = call.arguments.map((argument) => (
    fields.find((field) => field.name === textOf(source, argument) && fits(argument, field)) ?? null
  ))
  const rest = fields.filter((field) => !named.includes(field))
  const result = named.map((field, index) => {
    const next = field ?? rest.shift()
    return next && fits(call.arguments[index]!, next) ? next : null
  })
  const isComplete = result.every((field) => field !== null) && !rest.some((field) => field.isFinal)
  return isComplete && result.length > 0 ? result as InstanceField[] : null
}

/** Create the constructor that `new Node(1, next)` calls, which sets the fields the arguments fit. */
export function createConstructor(context: JavaIntentionContext, call: JavaCallSite, body: JavaSyntaxNode): JavaIntention | null {
  const { source, model } = context
  if (body.name !== 'ClassBody') return null
  const place = memberPlace(body)
  const fields = fieldsForArguments(context, call, unsetFields(context, body))
  const types = call.arguments.map((argument, index) => fields?.[index]!.type ?? argumentType(model, argument))
  const names = new Set<string>()
  const parameters: JavaGeneratedParameter[] = call.arguments.map((argument, index) => {
    const base = fields?.[index]!.name ?? expressionName(context, argument, types[index]!)
    const name = freeName(base, (candidate) => names.has(candidate))
    names.add(name)
    return { ...generatedType(model, types[index]!, place), name }
  })
  const unit = indentationUnit(source, body)
  const memberIndent = `${leadingIndent(source, body.to - 1)}${unit}`
  const constructor = { modifiers: '', returnType: null, name: call.name }
  const generated = memberText(source, {
    ...constructor,
    parameters,
    statements: fields ? parameters.map(({ name }) => `this.${name} = ${name};`) : [],
  }, memberIndent, unit)

  const constructors = body.getChildren('ConstructorDeclaration')
  // Declaring a constructor takes away the default one, which other code may use.
  const needsDefault = constructors.length === 0 && usesDefaultConstructor(context, call, body)
  const defaultText = needsDefault ? memberText(source, { ...constructor, parameters: [], statements: [] }, memberIndent, unit).text : ''
  const separator = needsDefault ? lineBreakFor(source).repeat(2) : ''
  const before = constructors.at(-1) ?? body.getChildren('FieldDeclaration').at(-1)
  const text = defaultText + separator + generated.text
  const change = before ? insertionAfterMember(source, before, text) : insertionAtClassStart(source, body, text)
  const imports = importChanges(source, types.flatMap((type) => (type ? model.importsFor(type, place) : [])))
  return {
    id: 'create-constructor',
    label: `Create constructor '${call.name}'`,
    detail: signatureText(call.name, '', parameters),
    anchor: call.node.from,
    plan: memberPlan(source, change, generated, imports),
  }
}

function usesDefaultConstructor(context: JavaIntentionContext, call: JavaCallSite, body: JavaSyntaxNode): boolean {
  const { model } = context
  const created = (site: JavaCallSite): string | undefined => model.typeNameOf({ from: site.nameFrom, to: site.nameTo })?.qualifiedName
  return allCalls(context).some((other) => other.isCreation && other.arguments.length === 0 && other.name === call.name
    && created(other) === created(call))
    || descendants(context.root, (node) => node.name === 'Superclass').some((superclass) => (
      children(superclass).some((type) => model.typeNameOf(type)?.declaration?.from === directChild(body.parent!, 'Definition')?.from)
    ))
}

/** Put a member in front of the others of a class. */
export function insertionAtClassStart(source: string, body: JavaSyntaxNode, generated: string): JavaIntentionChange {
  const first = children(body).find((child) => !PUNCTUATION_NODES.has(child.name))
  if (!first) return insertionBeforeClassClose(source, body, generated)
  const lineBreak = lineBreakFor(source)
  const from = body.from + 1
  const gap = /^\s*/.exec(source.slice(from))![0]
  const indent = gap.includes('\n') ? '' : leadingIndent(source, body.to - 1) + indentationUnit(source, body)
  return { from, to: from, insert: `${lineBreak}${generated}${lineBreak}${gap.includes('\n') ? '' : lineBreak + indent}` }
}
