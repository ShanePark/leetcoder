import type { JavaMethod, JavaType, JavaTypeModel } from '../../java-types'
import { children, descendants, directChild, textOf } from './analysis'
import { allCalls, candidatesOf, mayPass, type JavaCallSite } from './calls'
import { argumentType, signatureText } from './create-member'
import { importChanges, planEdits, type EditedRange } from './edits'
import { valueType } from './expected'
import { fixesTypeErrors } from './mismatches'
import { expressionName, freeName, isUnresolvedName, unresolvedUses } from './naming'
import type { JavaIntention, JavaIntentionChange, JavaIntentionContext, JavaSyntaxNode } from './types'

/** A method or constructor declared in this file, with everything a change of its parameters touches. */
export interface JavaSignature {
  method: JavaMethod
  node: JavaSyntaxNode
  list: JavaSyntaxNode
  parameters: JavaSyntaxNode[]
  body: JavaSyntaxNode
  /** What calls the method, whether or not the arguments fit. */
  calls: JavaCallSite[]
}

/** Read a signature that can be changed together with every use of it; null when some use would be missed. */
export function signatureOf(context: JavaIntentionContext, method: JavaMethod): JavaSignature | null {
  const { source, root, model } = context
  if (!method.declaration || method.isVarargs || method.typeParameters.length > 0) return null
  const { from } = method.declaration
  const definition = root.resolveInner(from, 1)
  const node = definition.parent
  const list = node && directChild(node, 'FormalParameters')
  const body = node && (directChild(node, 'Block') ?? directChild(node, 'ConstructorBody'))
  const parameters = list?.getChildren('FormalParameter') ?? []
  if (!node || !list || !body || parameters.length !== method.parameters.length) return null
  const name = textOf(source, definition)
  const isUsed = (other: JavaMethod | null): boolean => other?.declaration?.from === from
  if (method.isConstructor) {
    // `this(...)` and `super(...)` call a constructor without naming it.
    if (descendants(root, (child) => child.name === 'ExplicitConstructorInvocation').length > 0) return null
  } else {
    if (model.superMethods(method).length > 0) return null
    const isReferenced = descendants(root, (child) => child.name === 'MethodReference')
      .some((reference) => reference.lastChild && textOf(source, reference.lastChild) === name)
    const isOverridden = descendants(root, (child) => child.name === 'MethodDeclaration').some((declaration) => {
      const other = directChild(declaration, 'Definition')
      if (!other || other.from === from || textOf(source, other) !== name) return false
      const declared = model.methodOf(other)
      return declared !== null && model.superMethods(declared).some(isUsed)
    })
    if (isReferenced || isOverridden) return null
  }
  const calls = allCalls(context).filter((call) => call.name === name && candidatesOf(model, call).some(isUsed))
  return { method, node, list, parameters, body, calls }
}

function ordinal(index: number): string {
  const position = index + 1
  const suffix = position % 100 >= 11 && position % 100 <= 13
    ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[position % 10] ?? 'th'
  return `${position}${suffix}`
}

/** `1st parameter`, `1st and 2nd parameters`. */
function ordinals(indexes: readonly number[]): string {
  return `${indexes.map(ordinal).join(' and ')} parameter${indexes.length > 1 ? 's' : ''}`
}

/** Every way to leave `count` of `length` items out, as the indexes left out. */
function omissions(length: number, count: number, from = 0): number[][] {
  if (count === 0) return [[]]
  const result: number[][] = []
  for (let index = from; index <= length - count; index += 1) {
    for (const rest of omissions(length, count - 1, index + 1)) result.push([index, ...rest])
  }
  return result
}

/** The candidate with the highest score, comparing one criterion after the other; the last one of equals. */
function best<T>(candidates: readonly T[], score: (candidate: T) => readonly number[]): T | null {
  let result: { candidate: T; score: readonly number[] } | null = null
  for (const candidate of candidates) {
    const current = score(candidate)
    const difference = result ? current.map((value, index) => value - result!.score[index]!).find((value) => value !== 0) ?? 0 : 0
    if (difference >= 0) result = { candidate, score: current }
  }
  return result?.candidate ?? null
}

/** Insert items in front of the item at each position of a parenthesized list. */
export function insertItems(
  list: JavaSyntaxNode,
  items: readonly JavaSyntaxNode[],
  added: ReadonlyMap<number, readonly string[]>,
): JavaIntentionChange[] {
  return [...added].map(([position, texts]) => {
    const next = items[position]
    const previous = items[position - 1]
    const text = texts.join(', ')
    const from = next?.from ?? previous?.to ?? list.from + 1
    return { from, to: from, insert: next ? `${text}, ` : previous ? `, ${text}` : text }
  })
}

/** Remove items of a list with the commas that separate them. */
function removeItems(items: readonly JavaSyntaxNode[], removed: readonly number[]): JavaIntentionChange[] {
  const changes: JavaIntentionChange[] = []
  for (let index = 0; index < items.length; index += 1) {
    if (!removed.includes(index)) continue
    let last = index
    while (removed.includes(last + 1)) last += 1
    const next = items[last + 1]
    const from = next || index === 0 ? items[index]!.from : items[index - 1]!.to
    changes.push({ from, to: next?.from ?? items[last]!.to, insert: '' })
    index = last
  }
  return changes
}

export function isInside(node: JavaSyntaxNode, outer: JavaSyntaxNode): boolean {
  return outer.from <= node.from && node.to <= outer.to
}

/** Whether a type uses a type variable that means something else at `position`. */
export function hasForeignVariable(model: JavaTypeModel, type: JavaType, position: number): boolean {
  switch (type.kind) {
    case 'typeVariable': {
      const known = model.resolveType(type.name, position)
      return known?.kind !== 'typeVariable' || known.owner !== type.owner
    }
    case 'array': return hasForeignVariable(model, type.element, position)
    case 'class': return type.args.some((arg) => hasForeignVariable(model, arg, position))
    case 'wildcard': return type.bound !== null && hasForeignVariable(model, type.bound, position)
    default: return false
  }
}

function described(method: JavaMethod, call: JavaCallSite): string {
  return `${method.isConstructor ? 'constructor' : 'method'} '${call.name}()'`
}

/** The parameters a call would add, and the ones the method keeps. */
interface AddedParameters { source: JavaCallSite; indexes: number[]; types: (JavaType | null)[] }

function kept(length: number, omitted: readonly number[]): number[] {
  return Array.from({ length }, (_, index) => index).filter((index) => !omitted.includes(index))
}

/** The parameters that let a method take all of the given calls, with the types that one of them gives. */
function addedBy(
  context: JavaIntentionContext,
  call: JavaCallSite,
  calls: readonly JavaCallSite[],
  { method, node, parameters }: JavaSignature,
): AddedParameters | null {
  const { source, model, cursor } = context
  const { arguments: given } = call
  const types = given.map((argument) => argumentType(model, argument))
  const takes = (added: readonly number[], other: JavaCallSite): boolean => (
    kept(given.length, added).every((index, parameter) => mayPass(model, method, other.arguments[index]!, method.parameters[parameter]!.type))
      && added.every((index) => !types[index] || mayPass(model, method, other.arguments[index]!, types[index]))
  )
  const indexes = best(
    omissions(given.length, given.length - parameters.length).filter((added) => calls.every((other) => takes(added, other))),
    (added) => {
      const rest = kept(given.length, added)
      return [
        // What nothing declares is more likely new than one of the arguments the method always took.
        calls.flatMap((other) => rest.filter((index) => valueType(model, other.arguments[index]!))).length,
        rest.filter((index, parameter) => textOf(source, given[index]!) === method.parameters[parameter]!.name).length,
        added.filter((index) => given[index]!.from <= cursor && cursor <= given[index]!.to).length,
        rest.filter((index, parameter) => (
          types[index] && model.format(types[index]!) === model.format(method.parameters[parameter]!.type)
        )).length,
      ]
    },
  )
  const canAdd = indexes?.every((index) => types[index] && !hasForeignVariable(model, types[index], node.from))
  return indexes && canAdd ? { source: call, indexes, types } : null
}

/** Give a method the parameters for which a call already has arguments. */
export function addParameters(context: JavaIntentionContext, call: JavaCallSite, signature: JavaSignature): JavaIntention | null {
  const { source, model } = context
  const { method, node, list, parameters, body, calls } = signature
  const count = call.arguments.length - parameters.length
  if (count < 1 || count > 2) return null
  const others = calls.filter((other) => other.node.from !== call.node.from)
  const updated = [call, ...others.filter((other) => other.arguments.length === call.arguments.length)]

  // Another caller supplies the type when the recursive call at the cursor
  // refers to the parameter that has not been declared yet.
  let added: AddedParameters | null = null
  for (const candidate of updated) added ??= addedBy(context, candidate, updated, signature)
  if (!added) return null
  const { source: given, indexes, types } = added

  const taken = new Set([
    ...method.parameters.map(({ name }) => name),
    ...descendants(body, (child) => child.name === 'Definition').map((child) => textOf(source, child)),
  ])
  const place = node.from
  const news = indexes.map((index) => {
    const argument = given.arguments[index]!
    const type = types[index]!
    // `dfs(node.left, depth + 1)` inside the method already uses the name.
    const used = argument.name === 'Identifier' ? undefined : updated.filter((other) => isInside(other.node, body))
      .flatMap((other) => descendants(other.arguments[index]!, (child) => isUnresolvedName(context, child)))[0]
    const name = freeName(used ? textOf(source, used) : expressionName(context, argument, type), (candidate) => taken.has(candidate))
    taken.add(name)
    return { index, type, name, text: `${model.format(type, place)} ${name}`, argument: textOf(source, argument) }
  })

  const atPositions = (text: (added: typeof news[number]) => string): Map<number, string[]> => {
    const result = new Map<number, string[]>()
    for (const [order, item] of news.entries()) {
      const position = item.index - order
      result.set(position, [...result.get(position) ?? [], text(item)])
    }
    return result
  }
  const declarations = insertItems(list, parameters, atPositions(({ text }) => text))
  // Like IntelliJ, calls that still use the old signature receive the
  // triggering argument's text; inside the method it names the new parameter.
  const outdated = others.filter((other) => other.arguments.length === parameters.length)
  const passed = outdated.map((other) => ({
    isRecursive: isInside(other.node, body),
    changes: insertItems(other.argumentList, other.arguments, atPositions(({ name, argument }) => (
      isInside(other.node, body) ? name : argument
    ))),
  }))
  const changes = [
    ...declarations,
    ...passed.flatMap((other) => other.changes),
    ...importChanges(source, news.flatMap(({ type }) => model.importsFor(type, place))),
  ]

  const inserted = (change: JavaIntentionChange, before: string, name: string): EditedRange => {
    const from = change.insert.indexOf(before + name) + before.length
    return { change, from, to: from + name.length }
  }
  const declared = news.map(({ text, name }) => (
    inserted(declarations.find(({ insert }) => insert.includes(text))!, text.slice(0, -name.length), name)
  ))
  const [{ name: first }] = news as [typeof news[number]]
  const uses = [
    ...unresolvedUses(context, body, first),
    ...passed.filter(({ isRecursive }) => isRecursive).flatMap((other) => other.changes.map((change) => inserted(change, '', first))),
  ]
  const all = method.parameters.map(({ type, name }) => ({ type: model.format(type, place), name: name ?? '' }))
  for (const { index, type, name } of news) all.splice(index, 0, { type: model.format(type, place), name })
  return {
    id: 'add-method-parameter',
    label: `Add ${news.map(({ type }) => `'${model.format(type, place)}'`).join(' and ')} as ${ordinals(indexes)} to ${described(method, call)}`,
    detail: signatureText(call.name, method.isConstructor ? '' : model.format(method.returnType, place), all),
    anchor: call.node.from,
    plan: planEdits(source, changes, news.length === 1
      ? { selection: declared[0]!, linked: { ranges: [declared[0]!, ...uses], primary: declared[0]! } }
      : { selection: declared.at(-1)!, fields: declared }),
  }
}

/** Drop the parameters for which a call has no argument, when the method does not need them. */
export function removeParameters(context: JavaIntentionContext, call: JavaCallSite, signature: JavaSignature): JavaIntention | null {
  const { source, model } = context
  const { method, node, list, parameters, body, calls } = signature
  const { arguments: given } = call
  const count = parameters.length - given.length
  if (count < 1 || count > 2) return null
  const outdated = calls.filter((other) => other.arguments.length === parameters.length)
  const { parameters: declared } = method
  const isUsed = (index: number): boolean => {
    const definition = directChild(parameters[index]!, 'Definition')
    return descendants(body, (use) => use.name === 'Identifier' && textOf(source, use) === declared[index]!.name).some((use) => (
      model.variableOf(use)?.declaration?.from === definition?.from
        // An argument that only hands the parameter on in a recursive call goes with it.
        && !outdated.some((other) => isInside(use, other.arguments[index]!))
    ))
  }
  const removed = best(
    omissions(parameters.length, count).filter((omitted) => (
      !omitted.some(isUsed) && kept(parameters.length, omitted).every((parameter, index) => (
        mayPass(model, method, given[index]!, declared[parameter]!.type)
      ))
    )),
    (omitted) => [kept(parameters.length, omitted).filter((parameter, index) => declared[parameter]!.name === textOf(source, given[index]!)).length],
  )
  if (!removed) return null
  const start = list.from + 1
  return {
    id: 'remove-method-parameter',
    label: `Remove ${ordinals(removed)} from ${described(method, call)}`,
    detail: signatureText(
      call.name,
      method.isConstructor ? '' : model.format(method.returnType, node.from),
      kept(parameters.length, removed).map((index) => ({ type: model.format(declared[index]!.type, node.from), name: declared[index]!.name ?? '' })),
    ),
    anchor: call.node.from,
    plan: planEdits(source, [
      ...removeItems(parameters, removed),
      ...outdated.flatMap((other) => removeItems(other.arguments, removed)),
    ], { selection: { from: start, to: start } }),
  }
}

/** The written type of a parameter or of the only variable that a declaration declares. */
export function writtenType(declaration: JavaSyntaxNode): JavaSyntaxNode | null {
  const variables = declaration.getChildren('VariableDeclarator')
  const owner = variables[0] ?? declaration
  if (variables.length > 1 || directChild(owner, 'Dimension')) return null
  const before = variables[0]?.from ?? directChild(owner, 'Definition')?.from ?? declaration.from
  return children(declaration).filter((child) => child.to <= before && child.name !== 'Modifiers' && child.name !== '(').at(-1) ?? null
}

/** Change the type of the only parameter that does not take its argument. */
export function changeParameter(context: JavaIntentionContext, call: JavaCallSite, signature: JavaSignature): JavaIntention | null {
  const { source, model } = context
  const { method, node, parameters } = signature
  if (call.arguments.length !== parameters.length) return null
  const wrong = method.parameters.flatMap(({ type }, index) => (
    mayPass(model, method, call.arguments[index]!, type) ? [] : [index]
  ))
  const [index] = wrong
  if (wrong.length !== 1 || index === undefined) return null
  const type = valueType(model, call.arguments[index]!)
  const written = writtenType(parameters[index]!)
  if (!type || !written || hasForeignVariable(model, type, node.from)) return null
  const text = model.format(type, node.from)
  const change = { from: written.from, to: written.to, insert: text }
  const changes = [change, ...importChanges(source, model.importsFor(type, node.from))]
  if (!fixesTypeErrors(context, changes)) return null
  return {
    id: 'change-type',
    label: `Change ${ordinal(index)} parameter of ${described(method, call)} from '${textOf(source, written)}' to '${text}'`,
    anchor: call.node.from,
    plan: planEdits(source, changes, { selection: { change, from: text.length, to: text.length } }),
  }
}
