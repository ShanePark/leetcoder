import { readJavaSyntax } from '../../java-recovery'
import { createJavaTypeModel, erasure, sameType, type JavaMethod, type JavaTypeModel } from '../../java-types'
import { lineStart, readJava } from './analysis'
import { braceIntentions } from './braces'
import { accepts, callsAt, candidatesOf, declaringBody, memberPlace, ownerOf, typeNameOfBody, type JavaCallOwner, type JavaCallSite } from './calls'
import { conditionIntentions } from './conditions'
import { createClass } from './create-class'
import { argumentType, createConstructor, createMethod, signatureText } from './create-member'
import { createVariable } from './create-variable'
import { ifIntentions } from './if-statements'
import { loopIntention } from './loops'
import { addReturn, initializeVariable } from './missing-code'
import { addParameters, changeParameter, removeParameters, signatureOf } from './signature'
import { typeFixes } from './type-fixes'
import type { JavaIntention, JavaIntentionContext, JavaMethodCreationPlan, JavaProblem } from './types'

/** A call that no method or constructor takes, and the ones with its name. */
interface UnknownCall {
  call: JavaCallSite
  owner: JavaCallOwner
  candidates: readonly JavaMethod[]
}

/** The likeliest call around the cursor that does not compile and whose class this file declares. */
function unknownCallAt(context: JavaIntentionContext): UnknownCall | null {
  const { source, model } = context
  for (const call of callsAt(context)) {
    const owner = ownerOf(context, call)
    if (!owner) continue
    const candidates = candidatesOf(model, call)
    if (candidates.some((method) => accepts(model, method, call.arguments))) continue
    // Without a declared constructor there is one that takes nothing.
    if (call.isCreation && candidates.length === 0 && call.arguments.length === 0) continue
    const place = owner.isQualified ? memberPlace(owner.body) : call.node.from
    if (!call.isCreation && candidates.length === 0 && (model.mayInheritUnknown(place, call.name)
      || typeNameOfBody(source, owner.body) === call.name)) continue
    return { call, owner, candidates }
  }
  return null
}

/** Whether a new method in the class of a call would be one more overload: it must not hide or repeat another one. */
function canOverload(context: JavaIntentionContext, { owner, candidates, call }: UnknownCall): boolean {
  const { model } = context
  const types = call.arguments.map((argument) => argumentType(model, argument))
  const own = candidates.filter((method) => declaringBody(context, method)?.from === owner.body.from)
  const isRepeated = own.some(({ parameters }) => parameters.length === types.length && parameters.every(({ type }, index) => (
    types[index] !== null && sameType(erasure(type), erasure(types[index]!))
  )))
  return candidates.length === 0 || (own.length > 0 && !isRepeated)
}

function methodCreation(context: JavaIntentionContext, unknown: UnknownCall): JavaMethodCreationPlan | null {
  return !unknown.call.isCreation && canOverload(context, unknown) ? createMethod(context, unknown.call, unknown.owner) : null
}

/** Fixes for a call that no method takes: another signature, or a new method. */
function callFixes(context: JavaIntentionContext): (JavaIntention | null)[] {
  const unknown = unknownCallAt(context)
  if (!unknown) return []
  const { call, owner, candidates } = unknown
  const [method, ...others] = candidates
  const signature = method && others.length === 0 ? signatureOf(context, method) : null
  const changes = signature ? [
    addParameters(context, call, signature),
    removeParameters(context, call, signature),
    changeParameter(context, call, signature),
  ] : []
  const plan = methodCreation(context, unknown)
  const creation: JavaIntention | null = plan ? {
    id: 'create-method',
    label: `Create method '${plan.name}'`,
    detail: signatureText(plan.name, plan.returnType, plan.parameters),
    anchor: call.node.from,
    plan,
  } : call.isCreation ? createConstructor(context, call, owner.body) : null
  // A call on another object says more about the class it needs than about the method there is.
  return owner.isQualified ? [creation, ...changes] : [...changes, creation]
}

interface PlannerOptions {
  /** What the compiler reported for this text. */
  problems?: readonly JavaProblem[]
  /** A model of the same text that knows more classes than the bundled ones. */
  model?: JavaTypeModel
}

function contextAt(source: string, cursor: number, model = createJavaTypeModel(source)): JavaIntentionContext | null {
  if (!source || cursor < 0 || cursor > source.length) return null
  // A cursor in the indentation acts on the code the line starts with.
  const from = lineStart(source, cursor)
  const indentation = /^[ \t]*(?=\S)/.exec(source.slice(from))?.[0].length ?? 0
  const position = Math.max(cursor, from + indentation)
  // What stands for the rest of a statement would say something about the types in it that its author did not.
  const syntax = readJavaSyntax(source)
  const isWriting = syntax.unfinished.some((part) => part.from <= position && /^[ \t]*$/.test(source.slice(part.to, position)))
  return { ...readJava(source, model, !isWriting, syntax), cursor, position }
}

/** Plan a create-method intention for the invocation under, or nearest to, a cursor. */
export function planJavaMethodCreation(source: string, position: number): JavaMethodCreationPlan | null {
  const context = contextAt(source, position)
  const unknown = context && unknownCallAt(context)
  return unknown ? methodCreation(context, unknown) : null
}

/** Actions that only write the code in another way, where nothing speaks against how it is. */
const REWRITES = new Set<JavaIntention['id']>(['flip-comparison', 'invert-if', 'add-braces', 'remove-braces', 'unwrap'])

/** The actions at a cursor: fixes for code that does not compile first, then improvements, then rewrites. */
export function javaIntentionsAt(
  source: string,
  position: number,
  { problems = [], model }: PlannerOptions = {},
): JavaIntention[] {
  const context = contextAt(source, position, model)
  if (!context) return []
  const types = typeFixes(context)
  const variable = createVariable(context)
  const improvements = [
    ...conditionIntentions(context),
    ...ifIntentions(context),
    ...braceIntentions(context),
    loopIntention(context),
  ].filter((intention): intention is JavaIntention => intention !== null)
  return [
    ...callFixes(context),
    createClass(context),
    ...(variable.isUntyped ? [] : variable.actions),
    ...types.fixes,
    initializeVariable(context, problems),
    addReturn(context),
    ...(variable.isUntyped ? variable.actions : []),
    ...improvements.filter(({ id }) => !REWRITES.has(id)),
    ...improvements.filter(({ id }) => REWRITES.has(id)),
    ...types.last,
  ].filter((intention): intention is JavaIntention => intention !== null)
}
