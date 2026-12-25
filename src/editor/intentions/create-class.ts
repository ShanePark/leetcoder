import { JAVA_TYPE_IMPORTS } from '../../completions/imports'
import type { JavaType } from '../../java-types'
import { children, leadingIndent, lineBreakFor, nearestAncestor, textOf } from './analysis'
import { allCalls, isInRecord, memberPlace } from './calls'
import { argumentType, generatedType, memberPlan } from './create-member'
import { importChanges } from './edits'
import { expressionName, freeName } from './naming'
import { indentationUnit, insertionBeforeClassClose, memberText, type JavaGeneratedParameter } from './render'
import type { JavaIntention, JavaIntentionContext, JavaSyntaxNode } from './types'

/** Places that a class generated here would not fit. */
const OTHER_PLACES = new Set([
  'ImportDeclaration', 'PackageDeclaration', 'Superclass', 'SuperInterfaces', 'ExtendsInterfaces', 'Throws',
  'Annotation', 'MarkerAnnotation', 'ScopedTypeName', 'TypeParameter', 'CatchType', 'ThrowStatement',
])

/** The undeclared class whose name the cursor touches. */
function undeclaredClassAt({ source, root, model, position }: JavaIntentionContext): JavaSyntaxNode | null {
  for (const side of [1, -1] as const) {
    let node = root.resolveInner(position, side)
    // On `new`, the class is the one that is created.
    if (node.name === 'new') node = children(node.parent!).find((child) => child.name === 'TypeName') ?? node
    const name = textOf(source, node)
    if (node.name !== 'TypeName' || !/^\p{Lu}/u.test(name) || isInRecord(source, node)) continue
    const isElsewhere = Object.hasOwn(JAVA_TYPE_IMPORTS, name) || nearestAncestor(node, OTHER_PLACES) !== null
      // Its type arguments would have to become type parameters.
      || (node.parent?.name === 'GenericType' && node.parent.firstChild!.from === node.from)
    if (!isElsewhere && model.typeNameOf(node) === null) return node
  }
  return null
}

/** Whether the file may take the class from somewhere else. */
function mayBeImported({ source, root }: JavaIntentionContext, name: string): boolean {
  return root.getChildren('ImportDeclaration').some((declaration) => {
    const text = textOf(source, declaration)
    return !/^import\s+static\b/.test(text) && (new RegExp(`\\.${name}\\s*;`).test(text) || (text.includes('*') && !/\bjava\.util\s*\./.test(text)))
  })
}

/** Create the class that `new Pair(1, 2)` or `Pair pair` names, with the fields and the constructor its creation shows. */
export function createClass(context: JavaIntentionContext): JavaIntention | null {
  const { source, model } = context
  const node = undeclaredClassAt(context)
  const name = node && textOf(source, node)
  if (!node || !name || mayBeImported(context, name)) return null
  let body: JavaSyntaxNode | null = null
  for (let outer: JavaSyntaxNode | null = node; outer; outer = outer.parent) if (outer.name === 'ClassBody') body = outer
  if (!body) return null
  const place = memberPlace(body)
  // The creation at the cursor comes first, then the first one that has arguments.
  const creations = allCalls(context).filter((call) => call.isCreation && call.name === name)
  const creation = creations.find((call) => call.nameFrom === node.from) ?? creations.find((call) => call.arguments.length > 0)
  if (creations.some((call) => call.arguments.length !== creation!.arguments.length)) return null
  const types: (JavaType | null)[] = creation?.arguments.map((argument) => argumentType(model, argument)) ?? []
  const names = new Set<string>()
  const parameters: JavaGeneratedParameter[] = (creation?.arguments ?? []).map((argument, index) => {
    const parameter = freeName(expressionName(context, argument, types[index]!), (candidate) => names.has(candidate))
    names.add(parameter)
    return { ...generatedType(model, types[index]!, place), name: parameter }
  })

  const lineBreak = lineBreakFor(source)
  const unit = indentationUnit(source, body)
  const indent = leadingIndent(source, body.to - 1) + unit
  const header = `${indent}private static class ${name} {`
  const constructor = parameters.length > 0 ? memberText(source, {
    modifiers: '',
    returnType: null,
    name,
    parameters,
    statements: parameters.map((parameter) => `this.${parameter.name} = ${parameter.name};`),
  }, indent + unit, unit) : null
  const lines = constructor
    ? [...parameters.map((parameter) => `${indent}${unit}${parameter.type} ${parameter.name};`), '', constructor.text]
    : [indent + unit]
  const text = [header, ...lines, `${indent}}`].join(lineBreak)
  const end = constructor ? text.indexOf(';') : header.length + lineBreak.length + indent.length + unit.length
  return {
    id: 'create-class',
    label: `Create class '${name}'`,
    detail: `class ${name}${parameters.length > 0 ? ` { ${parameters.map((parameter) => `${parameter.type} ${parameter.name};`).join(' ')} }` : ''}`,
    anchor: node.from,
    plan: memberPlan(
      source,
      insertionBeforeClassClose(source, body, text),
      { text, selection: { from: end, to: end }, fields: [] },
      importChanges(source, types.flatMap((type) => (type ? model.importsFor(type, place) : []))),
    ),
  }
}
