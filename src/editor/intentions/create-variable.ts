import type { JavaType } from '../../java-types'
import { directChild, isStaticContext, leadingIndent, lineBreakFor, nearestAncestor, statementEnd, textOf, TYPE_BODIES } from './analysis'
import { isInRecord, memberPlace, typeBody, typeNameOfBody } from './calls'
import { insertionAtClassStart, memberAround } from './create-member'
import { importChanges, planEdits } from './edits'
import { wantedType } from './expected'
import { isUnresolvedName, unresolvedUses } from './naming'
import { defaultValueOf, indentationUnit } from './render'
import { insertItems, isInside, signatureOf } from './signature'
import { isInTest } from './type-fixes'
import type { JavaIntention, JavaIntentionChange, JavaIntentionContext, JavaSyntaxNode } from './types'

const BLOCKS = new Set(['Block', 'ConstructorBody'])
const METHODS = new Set(['MethodDeclaration', 'ConstructorDeclaration'])

/** What a new variable is called and what its uses say about its type. */
interface NewVariable {
  name: string
  type: JavaType
  uses: readonly JavaSyntaxNode[]
}

/** Declare the name at the cursor as a local variable, a parameter, or a field. */
export function createVariable(context: JavaIntentionContext): JavaIntention[] {
  const { source, root, position } = context
  for (const side of [1, -1] as const) {
    const node = root.resolveInner(position, side)
    if (node.name !== 'Identifier' || isInRecord(source, node)) continue
    if (node.parent?.name === 'FieldAccess' && node.parent.lastChild!.from === node.from) {
      const field = createAccessedField(context, node.parent, node)
      return field ? [field] : []
    }
    // A name in front of a dot that starts like a class is one.
    const isClassName = ['FieldAccess', 'MethodInvocation'].includes(node.parent!.name) && /^\p{Lu}/u.test(textOf(source, node))
    if (isClassName || !isUnresolvedName(context, node)) continue
    const body = nearestAncestor(node, TYPE_BODIES)
    const member = body && memberAround(node, body)
    if (!member) return []
    const name = textOf(source, node)
    const uses = unresolvedUses(context, member, name)
    const type = typeOfUses(context, [node, ...uses])
    if (!type) return []
    const variable = { name, type, uses }
    return [
      createLocal(context, node, variable),
      createParameter(context, node, member, variable),
      createField(context, node, body, variable, isStaticContext(source, node) ? 'private static ' : 'private '),
    ].filter((action): action is JavaIntention => action !== null)
  }
  return []
}

function typeOfUses(context: JavaIntentionContext, uses: readonly JavaSyntaxNode[]): JavaType | null {
  for (const use of uses) {
    const type = wantedType(context, use)
    if (type && type.kind !== 'void') return type
  }
  return null
}

/** `int count = 0;` in front of the statement, or the type in front of an assignment that can declare the variable. */
function createLocal(context: JavaIntentionContext, node: JavaSyntaxNode, { name, type, uses }: NewVariable): JavaIntention | null {
  const { source, model } = context
  // One declaration in front of the first use has to reach all of them.
  const first = uses[0] ?? node
  let statement = first
  const reaches = (block: JavaSyntaxNode): boolean => BLOCKS.has(block.name) && uses.every((use) => isInside(use, block))
  while (statement.parent && !reaches(statement.parent)) statement = statement.parent
  if (!statement.parent) return null
  const text = model.format(type, statement.from)
  const value = defaultValueOf(text)!
  const imports = importChanges(source, model.importsFor(type, statement.from))
  const action = { id: 'create-variable', label: `Create local variable '${name}'`, anchor: node.from } as const
  const assignment = first.parent?.name === 'AssignmentExpression' && first.parent.firstChild!.from === first.from ? first.parent : null
  const operator = assignment && directChild(assignment, 'AssignOp')
  const place = assignment?.parent
  const isDeclaring = operator && textOf(source, operator) === '=' && ((place?.name === 'ExpressionStatement' && place.from === statement.from)
    || (place?.name === 'ForSpec' && place.parent!.from === statement.from && uses.every((use) => isInside(use, statement))
      && !source.slice(place.from + 1, first.from).trim()))
  if (isDeclaring) {
    const change = { from: first.from, to: first.from, insert: `${text} ` }
    return {
      ...action,
      detail: `${text} ${textOf(source, assignment!)};`,
      plan: planEdits(source, [change, ...imports], {
        selection: { from: assignment!.to, to: assignment!.to },
        fields: [{ change, from: 0, to: text.length }],
      }),
    }
  }
  const change = {
    from: statement.from,
    to: statement.from,
    insert: `${text} ${name} = ${value};${lineBreakFor(source)}${leadingIndent(source, statement.from)}`,
  }
  const start = `${text} ${name} = `.length
  const end = start + value.length
  return {
    ...action,
    detail: `${text} ${name} = ${value};`,
    plan: planEdits(source, [change, ...imports], {
      selection: { change, from: end + 1, to: end + 1 },
      fields: [{ change, from: 0, to: text.length }, { change, from: start, to: end }],
    }),
  }
}

/** Add a parameter at the end of the method and pass a default value in the other calls. */
function createParameter(
  context: JavaIntentionContext,
  node: JavaSyntaxNode,
  member: JavaSyntaxNode,
  { name, type }: NewVariable,
): JavaIntention | null {
  const { source, model } = context
  const method = nearestAncestor(node, METHODS)
  const definition = method && directChild(method, 'Definition')
  if (!definition || method.from !== member.from || isInTest(source, node)) return null
  const declared = model.methodOf(definition)
  const signature = declared && signatureOf(context, declared)
  if (!signature) return null
  const { list, parameters, body, calls } = signature
  const text = model.format(type, method.from)
  const [declaration] = insertItems(list, parameters, new Map([[parameters.length, [`${text} ${name}`]]])) as [JavaIntentionChange]
  const passed = calls.filter((call) => call.arguments.length === parameters.length).flatMap((call) => (
    insertItems(call.argumentList, call.arguments, new Map([
      [parameters.length, [isInside(call.node, body) ? name : defaultValueOf(text)!]],
    ]))
  ))
  const start = declaration.insert.indexOf(text)
  return {
    id: 'create-variable',
    label: `Create parameter '${name}'`,
    detail: `${text} ${name}`,
    anchor: node.from,
    plan: planEdits(source, [declaration, ...passed, ...importChanges(source, model.importsFor(type, method.from))], {
      selection: { from: node.to, to: node.to },
      fields: [{ change: declaration, from: start, to: start + text.length }],
    }),
  }
}

/** `node.next` where the class of `node`, declared in this file, has no such field. */
function createAccessedField(context: JavaIntentionContext, access: JavaSyntaxNode, node: JavaSyntaxNode): JavaIntention | null {
  const { source, model } = context
  const receiver = access.firstChild!
  if (model.variableOf(node) || model.variableOf(access) || model.typeOf(access)) return null
  const type = model.typeOf(receiver)
  const named = type ? null : model.typeNameOf(receiver)
  const qualifiedName = type?.kind === 'class' ? type.name : named?.kind === 'class' && named.declaration ? named.qualifiedName : null
  const body = receiver.name === 'this' ? nearestAncestor(node, TYPE_BODIES) : qualifiedName && typeBody(context, qualifiedName)
  if (!body || model.mayInheritUnknown(memberPlace(body), textOf(source, node))) return null
  const wanted = wantedType(context, access)
  if (!wanted || wanted.kind === 'void') return null
  const variable = { name: textOf(source, node), type: wanted, uses: [] }
  return createField(context, node, body, variable, `${isInside(node, body) ? 'private ' : ''}${named ? 'static ' : ''}`)
}

/** Declare a field below the others of a class. */
function createField(
  context: JavaIntentionContext,
  node: JavaSyntaxNode,
  body: JavaSyntaxNode,
  { name, type }: NewVariable,
  modifiers: string,
): JavaIntention | null {
  const { source, model } = context
  if (body.name !== 'ClassBody') return null
  const text = model.format(type, memberPlace(body))
  const last = body.getChildren('FieldDeclaration').at(-1)
  const indent = last ? leadingIndent(source, last.from) : leadingIndent(source, body.to - 1) + indentationUnit(source, body)
  const declaration = `${modifiers}${text} ${name};`
  const end = last && statementEnd(source, last)
  const change = end !== undefined
    ? { from: end, to: end, insert: `${lineBreakFor(source)}${indent}${declaration}` }
    : insertionAtClassStart(source, body, indent + declaration)
  const start = change.insert.indexOf(declaration) + modifiers.length
  const owner = isInside(node, body) ? null : typeNameOfBody(source, body)
  return {
    id: 'create-variable',
    label: `Create field '${name}'${owner ? ` in '${owner}'` : ''}`,
    detail: declaration,
    anchor: node.from,
    plan: planEdits(source, [change, ...importChanges(source, model.importsFor(type, memberPlace(body)))], {
      selection: { from: node.to, to: node.to },
      fields: [{ change, from: start, to: start + text.length }],
    }),
  }
}
