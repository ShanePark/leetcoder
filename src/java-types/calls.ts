import type { Attribution, Qualifier } from './attribution'
import type { JavaMethodInfo } from './class-info'
import { InferenceContext, awaitArgument, type PendingFunction } from './inference'
import type { Callable } from './members'
import { Overloads, formalAt, returnedValues, type Argument, type Selection } from './overloads'
import { mentionsInference, solved } from './relations'
import { walkScopes } from './scope'
import type { CallNode, ExpressionNode, JavaNode, LambdaNode, MethodRefNode, NewNode, TypeNode } from './syntax'
import {
  UNKNOWN,
  VOID,
  classType,
  erasure,
  sameType,
  someType,
  substitute,
  unboxed,
  variableKey,
  type JavaClassType,
  type JavaSubstitution,
  type JavaType,
} from './types'

/** Overload resolution, type argument inference, lambdas and method references. */
export class Calls {
  readonly overloads: Overloads
  /** Arguments looked at so far. Working them out again for every call around them would double the time with each level. */
  private readonly seen = new Map<ExpressionNode, Argument>()

  constructor(private readonly attribution: Attribution) {
    this.overloads = new Overloads(attribution.relations)
  }

  // --- what a call may refer to ----------------------------------------------

  methodsForCall(node: CallNode): Callable[] {
    const { members, classes } = this.attribution
    if (node.name === 'this' || node.name === 'super') {
      const owner = classes.enclosingClass(node)
      if (!owner) return []
      const own = classes.ownType(owner)
      const type = node.name === 'this' ? own : this.attribution.superclassOf(own)
      return (type && members.constructors(type, false)) ?? []
    }
    if (!node.target) return this.unqualifiedMethods(node, node.name, node.from)
    const qualifier = this.attribution.qualifier(node.target)
    return qualifier && qualifier.kind !== 'package' ? members.methods(qualifier.type, node.name) : []
  }

  /** Methods named `name` in the nearest class that has one, or statically imported. */
  unqualifiedMethods(place: JavaNode, name: string, position: number): Callable[] {
    const { classes, members } = this.attribution
    let result: Callable[] = []
    walkScopes(place, position, this.attribution.hosts, {
      variables: () => false,
      classBody: (node) => {
        result = members.methods(classes.ownType(classes.nameOf(node)), name)
        return result.length > 0
      },
    })
    if (result.length > 0) return result
    return this.attribution.staticImports(name).flatMap((owner) => members.methods(classType(owner), name)
      .filter((callable) => callable.method.isStatic))
  }

  // --- calls -----------------------------------------------------------------

  /** With a `context` the result may mention its inference variables, and the caller relates it to a parameter. */
  call(node: CallNode, target: JavaType | null, context: InferenceContext | null): JavaType | null {
    const callables = this.methodsForCall(node)
    const typeArguments = node.typeArgs.map((type) => this.attribution.typeOfTypeNode(type))
    const result = this.resolve(node, callables, node.args, typeArguments, target, context)
    return node.name === 'this' || node.name === 'super' ? VOID : result
  }

  create(node: NewNode, target: JavaType | null, context: InferenceContext | null): JavaType | null {
    const { classes, members } = this.attribution
    const type = this.createdType(node)
    if (type?.kind !== 'class') {
      this.attributeLoosely(node.args)
      return null
    }
    const info = classes.info(type.name)
    const isDiamond = node.type.segments.at(-1)?.args?.length === 0 && (info?.typeParameters.length ?? 0) > 0
    const callables = info?.form === 'interface'
      ? [this.implicitConstructor(type, isDiamond)] : members.constructors(type, isDiamond)
    if (!callables) {
      this.attributeLoosely(node.args)
      return type
    }
    const result = this.resolve(node, callables, node.args, [], target, context)
    if (!isDiamond) return type
    return result ?? classType(type.name, info!.typeParameters.map(() => UNKNOWN))
  }

  private createdType(node: NewNode): JavaType | null {
    if (!node.outer) return this.attribution.typeOfTypeNode(node.type)
    const outer = this.attribution.attribute(node.outer)
    const name = node.type.segments[0]?.name
    return outer?.kind === 'class' && name ? this.attribution.classes.memberType(outer.name, name) : null
  }

  private implicitConstructor(type: JavaClassType, isDiamond: boolean): Callable {
    const { classes } = this.attribution
    const method: JavaMethodInfo = {
      name: '<init>', owner: type.name, typeParameters: [], parameters: [], returnType: VOID, isVarargs: false, isStatic: false,
      isAbstract: false, access: 'public', node: null,
    }
    const parameters = isDiamond ? classes.info(type.name)!.typeParameters : []
    return { method, typeParameters: parameters, parameters: [], returnType: isDiamond ? classes.ownType(type.name) : type, substitution: new Map() }
  }

  resolve(
    node: JavaNode,
    callables: readonly Callable[],
    args: readonly ExpressionNode[],
    typeArguments: readonly JavaType[],
    target: JavaType | null,
    context: InferenceContext | null,
  ): JavaType | null {
    const { records } = this.attribution
    const selection = this.select(callables, args)
    if (selection.isPartial) return this.invoke(node, selection, callables, args, typeArguments, target, context)
    if (!selection.callable || selection.ambiguous) {
      const { likely } = selection
      const fitting = selection.ambiguous ?? callables
      const formals = args.map((_, index) => likely ? formalAt(likely, index, selection.isVariable) ?? UNKNOWN : sharedParameter(fitting, index))
      records.setCall(node, { callable: null, likely, candidates: callables, formals })
      this.attributeLoosely(args)
      const [first] = fitting
      const isSettled = first && first.returnType.kind !== 'unknown'
        && fitting.every((other) => other.typeParameters.length === 0 && sameType(other.returnType, first.returnType))
      return isSettled ? first.returnType : null
    }
    return this.invoke(node, selection, callables, args, typeArguments, target, context)
  }

  private select(callables: readonly Callable[], args: readonly ExpressionNode[]): Selection {
    const counted = callables.filter((callable) => Overloads.fitsCount(callable, args.length))
    const candidates = counted.filter((callable) => args.every((arg, index) => this.shapeFits(callable, arg, index, args.length)))
    if (candidates.length === 0) {
      // The body of a lambda that is being written may not return its value yet.
      const functional = counted.filter((callable) => args.every((arg, index) => this.shapeFits(callable, arg, index, args.length, true)))
      if (functional.length === 1) return { callable: null, likely: functional[0], isVariable: false, isPartial: true }
      return this.selectPartial(callables, args)
    }
    if (candidates.length === 1) {
      const [callable] = candidates
      return { callable, likely: callable, isVariable: callable.method.isVarargs && !this.passesArray(callable, args) }
    }
    return this.overloads.select(candidates, args.map((arg) => this.argument(arg)))
  }

  /** The nearest overload that takes further arguments after the ones written so far. */
  private selectPartial(callables: readonly Callable[], args: readonly ExpressionNode[]): Selection {
    const longer = callables.filter(({ parameters }) => parameters.length > args.length && args.every((arg, index) => {
      const node = withoutParentheses(arg)
      return node.kind !== 'Lambda' || this.overloads.lambdaFits(node, parameters[index])
    }))
    const count = Math.min(...longer.map((callable) => callable.parameters.length))
    const nearest = longer.filter((callable) => callable.parameters.length === count)
    if (nearest.length <= 1) return { callable: null, likely: nearest[0] ?? null, isVariable: false, isPartial: nearest.length === 1 }
    const missing: Argument = { shape: 'unknown', node: null, type: null }
    const written = args.map((arg) => this.argument(arg))
    const { likely } = this.overloads.select(nearest, Array.from({ length: count }, (_, index) => written[index] ?? missing))
    return { callable: null, likely, isVariable: false, isPartial: likely !== null }
  }

  /** Rule out candidates by the form of a lambda alone, which spares typing the other arguments. */
  private shapeFits(callable: Callable, arg: ExpressionNode, index: number, count: number, ignoresBody = false): boolean {
    const node = withoutParentheses(arg)
    if (node.kind !== 'Lambda') return true
    const { length } = callable.parameters
    const formal = formalAt(callable, index, callable.method.isVarargs && (count !== length || index >= length))
    if (!formal) return false
    return this.overloads.lambdaFits(node, formal, ignoresBody)
      || (callable.method.isVarargs && formal.kind === 'array' && this.overloads.lambdaFits(node, formal.element, ignoresBody))
  }

  /** Whether the last argument is the varargs array itself. */
  private passesArray(callable: Callable, args: readonly ExpressionNode[]): boolean {
    if (args.length !== callable.parameters.length) return false
    const { shape, type } = this.argument(args[args.length - 1])
    if (type?.kind === 'null') return true
    if ((shape !== 'value' && shape !== 'poly') || type?.kind !== 'array') return false
    const context = new InferenceContext(this.attribution.relations)
    const opened = context.open(callable.typeParameters, callable.substitution)
    return this.attribution.relations.subtype(type, substitute(callable.parameters[args.length - 1], opened))
  }

  /** What an argument is before a parameter has been chosen for it. */
  private argument(arg: ExpressionNode): Argument {
    const known = this.seen.get(arg)
    if (known) return known
    const result = this.standaloneArgument(arg)
    this.seen.set(arg, result)
    return result
  }

  private standaloneArgument(arg: ExpressionNode): Argument {
    const node = withoutParentheses(arg)
    if (node.kind === 'Lambda') return { shape: 'lambda', node, type: null }
    if (node.kind === 'MethodRef') return { shape: 'methodRef', node, type: null }
    const { records } = this.attribution
    let isPoly = false
    const type = records.type(arg) !== undefined && !this.attribution.isPoly(arg) ? this.attribution.recorded(arg)
      : records.speculate(() => {
        const result = this.attribution.attribute(arg)
        isPoly = this.attribution.isPoly(arg)
        return result
      }, () => !isPoly)
    if (!type || type.kind === 'unknown') return { shape: 'unknown', node, type: null }
    return { shape: isPoly ? 'poly' : 'value', node, type }
  }

  private invoke(
    node: JavaNode,
    selection: Selection,
    candidates: readonly Callable[],
    args: readonly ExpressionNode[],
    typeArguments: readonly JavaType[],
    target: JavaType | null,
    context: InferenceContext | null,
  ): JavaType | null {
    const { records } = this.attribution
    const callable = selection.callable ?? selection.likely!
    const isExplicit = typeArguments.length > 0 && typeArguments.length === callable.typeParameters.length
    const isGeneric = callable.typeParameters.length > 0 && !isExplicit
    const own = new Set(callable.typeParameters.map(variableKey))
    const isPoly = isGeneric && someType(callable.returnType, (part) => part.kind === 'typeVariable' && own.has(variableKey(part)))
    const shared = context && isPoly ? context : new InferenceContext(this.attribution.relations)
    const opened: JavaSubstitution = isGeneric
      ? shared.open(callable.typeParameters, callable.substitution)
      : new Map(callable.typeParameters.map((parameter, index) => [variableKey(parameter), typeArguments[index] ?? UNKNOWN]))
    const formals = args.map((_, index) => substitute(formalAt(callable, index, selection.isVariable) ?? UNKNOWN, opened))
    records.setCall(node, { callable: selection.callable, likely: callable, candidates, formals })
    if (isPoly) records.setPoly(node as ExpressionNode)
    const { uncheckedCount } = shared
    args.forEach((arg, index) => this.checkArgument(arg, formals[index], shared))
    const isUnchecked = shared.uncheckedCount > uncheckedCount
    // What a nested call does is no concern of the call around it.
    shared.uncheckedCount = uncheckedCount
    if (selection.isPartial) for (const parameter of callable.parameters.slice(args.length)) awaitArgument(substitute(parameter, opened))
    // A raw argument for a parameterized type erases the result (JLS 15.12.2.6).
    const erased = isUnchecked ? erasure(callable.returnType) : null
    const returnType = erased && callable.returnType.kind !== 'typeVariable' ? erased : substitute(callable.returnType, opened)
    if (shared === context) return returnType
    this.complete(shared, returnType, target)
    const result = solved(returnType)
    if (!erased) return result
    return result.kind === 'unknown' ? erased : erasure(result)
  }

  /** Bring in the target type, then lambdas and method references, and settle every variable. */
  complete(context: InferenceContext, returnType: JavaType | null, target: JavaType | null): void {
    if (returnType && target && mentionsInference(returnType)) {
      const restore = context.snapshot()
      const failedBefore = context.failed
      context.failed = false
      context.relate(returnType, target)
      if (context.failed) restore()
      context.failed ||= failedBefore
    }
    while (context.pending.length > 0) {
      const ready = context.pending.findIndex((pending) => this.inputs(pending).every((type) => context.isDeterminable(type)))
      const [next] = context.pending.splice(Math.max(ready, 0), 1)
      if (next.node.kind === 'Lambda') this.lambda(next.node, next.target, context)
      else this.methodReference(next.node, next.target, context)
    }
    context.resolveAll()
  }

  /** Types that must be settled before a function can be looked at. */
  private inputs({ node, target }: PendingFunction): readonly JavaType[] {
    const functionType = this.attribution.relations.functionType(target)
    if (!functionType) return [target]
    if (node.kind === 'Lambda') return node.parameters.some((parameter) => !parameter.type) ? functionType.parameters : []
    return this.exactMethod(node) ? [] : functionType.parameters
  }

  // --- arguments -------------------------------------------------------------

  /** Check an expression against the type its place has, adding to what `context` knows. */
  checkArgument(node: ExpressionNode, target: JavaType, context: InferenceContext): void {
    const { attribution } = this
    switch (node.kind) {
      case 'Paren':
        this.checkArgument(node.expression, target, context)
        attribution.records.setType(node, () => attribution.recorded(node.expression))
        return
      case 'Lambda':
      case 'MethodRef':
        context.pending.push({ node, target })
        return
      case 'Conditional':
        // Between two numbers or two booleans it has a type of its own: `x > 0 ? x : 2L` is a long wherever it stands.
        if (this.isUnboxed(node)) break
        attribution.attribute(node.condition)
        this.checkArgument(node.whenTrue, target, context)
        this.checkArgument(node.whenFalse, target, context)
        attribution.records.setType(node, () => attribution.conditionalType(node))
        return
      case 'Switch': {
        attribution.attributeSwitchLabels(node)
        const results = attribution.switchResults(node)
        for (const result of results) this.checkArgument(result, target, context)
        attribution.records.setType(node, () => attribution.combinedType(results))
        return
      }
      case 'Call':
      case 'New': {
        if (attribution.records.type(node) !== undefined && !attribution.isPoly(node)) break
        const type = node.kind === 'Call' ? this.call(node, null, context) : this.create(node, null, context)
        attribution.records.setType(node, type)
        context.relate(type, target)
        return
      }
      default: break
    }
    const isKnown = attribution.records.type(node) !== undefined && !attribution.isPoly(node)
    const type = isKnown ? attribution.recorded(node) : attribution.attribute(node, mentionsInference(target) ? null : target)
    context.relate(type, target)
  }

  /** Whether an expression is a primitive value, or a box of one, whatever is expected of it. */
  private isUnboxed(expression: ExpressionNode): boolean {
    const { shape, type } = this.argument(expression)
    return shape === 'value' && type !== null && unboxed(type) !== null
  }

  /** Give the parts of a call that could not be resolved a type of their own. */
  attributeLoosely(args: readonly ExpressionNode[]): void {
    for (const arg of args) {
      if (this.attribution.records.type(arg) === undefined || this.attribution.isPoly(arg)) this.attribution.attribute(arg)
    }
  }

  // --- lambdas and method references -----------------------------------------

  /** A lambda or method reference whose target is known from its context. */
  functionExpression(node: LambdaNode | MethodRefNode, target: JavaType | null): JavaType | null {
    const context = new InferenceContext(this.attribution.relations)
    context.pending.push({ node, target: target ?? UNKNOWN })
    this.complete(context, null, null)
    return this.attribution.recorded(node)
  }

  private functionTypeOf(target: JavaType, context: InferenceContext): ReturnType<typeof this.attribution.relations.functionType> {
    const direct = this.attribution.relations.functionType(target)
    if (direct || !mentionsInference(target)) return direct
    context.settle(target)
    return this.attribution.relations.functionType(solved(target))
  }

  private lambda(node: LambdaNode, target: JavaType, context: InferenceContext): void {
    const { records, classes, relations } = this.attribution
    const functionType = this.functionTypeOf(target, context)
    // What the body holds depends on the parameter types, which each overload may set anew.
    for (const arg of this.seen.keys()) if (arg.from >= node.body.from && arg.to <= node.body.to) this.seen.delete(arg)
    node.parameters.forEach((parameter, index) => {
      const formal = functionType?.parameters[index]
      const declared = classes.variableDeclaredType(parameter)
      if (declared) {
        if (formal) relations.equate(formal, declared)
        records.setVariable(parameter, declared)
        return
      }
      if (formal) context.settle(formal)
      const type = formal ? solved(formal) : null
      records.setVariable(parameter, type?.kind === 'unknown' ? null : type)
    })
    records.setType(node, functionType ? () => this.functionalTarget(target) : null)
    const returnType = functionType && functionType.returnType.kind !== 'void' ? functionType.returnType : null
    const values = node.body.kind === 'Block' ? returnedValues(node.body) : [node.body]
    // Unless the body ends in a `throw`, its `return` still has to be written.
    if (returnType && node.body.kind === 'Block' && values.length === 0 && node.body.statements.at(-1)?.kind !== 'Throw') context.relate(null, returnType)
    for (const value of values) {
      if (returnType) this.checkArgument(value, returnType, context)
      else this.attribution.attribute(value)
    }
  }

  /** The type a lambda has: its target with wildcards replaced by their bounds. */
  private functionalTarget(target: JavaType): JavaType | null {
    const type = solved(target)
    if (type.kind !== 'class') return null
    const parameters = this.attribution.classes.info(type.name)?.typeParameters ?? []
    return classType(type.name, type.args.map((arg, index) => arg.kind === 'wildcard' ? arg.bound ?? parameters[index]?.bounds[0] ?? UNKNOWN : arg))
  }

  private referenceTarget(node: MethodRefNode): Qualifier | null {
    if (node.target.kind === 'Type') return { kind: 'type', type: this.attribution.typeOfTypeNode(node.target as TypeNode) }
    return this.attribution.qualifier(node.target)
  }

  /** The only method a reference can mean, whose parameter types then tell something about the target. */
  private exactMethod(node: MethodRefNode): { callable: Callable; qualifier: Qualifier & { type: JavaType } } | null {
    const qualifier = this.referenceTarget(node)
    if (!qualifier || qualifier.kind === 'package') return null
    const { type } = qualifier
    const callables = this.referencedMethods(node, type)
    if (callables.length !== 1 || callables[0].method.isVarargs || callables[0].typeParameters.length > 0) return null
    return qualifier.kind === 'type' && !callables[0].method.isStatic && this.isRaw(type) ? null : { callable: callables[0], qualifier: { ...qualifier, type } }
  }

  private isRaw(type: JavaType): boolean {
    return type.kind === 'class' && type.args.length === 0 && (this.attribution.classes.info(type.name)?.typeParameters.length ?? 0) > 0
  }

  private referencedMethods(node: MethodRefNode, type: JavaType): readonly Callable[] {
    const { members } = this.attribution
    if (node.name !== 'new') return members.methods(type, node.name)
    return type.kind === 'class' ? members.constructors(type, this.isRaw(type)) ?? [] : []
  }

  private methodReference(node: MethodRefNode, target: JavaType, context: InferenceContext): void {
    const { records, relations } = this.attribution
    const functionType = this.functionTypeOf(target, context)
    const qualifier = this.referenceTarget(node)
    records.setType(node, functionType ? () => this.functionalTarget(target) : null)
    if (!functionType) return
    const { parameters, returnType } = functionType
    const yields = (result: JavaType | null): void => {
      if (returnType.kind !== 'void') context.relate(result, returnType)
    }
    if (!qualifier || qualifier.kind === 'package') return yields(null)
    let { type } = qualifier
    if (node.name === 'new' && type.kind === 'array') return yields(type)

    const exact = this.exactMethod(node)
    if (!exact) for (const parameter of parameters) context.settle(parameter)
    // `Map.Entry::getValue` takes its type arguments from the value it is applied to.
    if (!exact && node.name !== 'new' && qualifier.kind === 'type' && type.kind === 'class' && this.isRaw(type) && parameters.length > 0) {
      type = relations.asSuper(solved(parameters[0]), type.name) ?? type
    }
    const callables = this.referencedMethods(node, type)
    const selection = exact
      ? { callable: exact.callable, isCertain: true, hasReceiver: node.name !== 'new' && qualifier.kind === 'type' && !exact.callable.method.isStatic }
      : this.selectReference(callables, parameters.map((parameter) => solved(parameter)), qualifier.kind === 'type' && node.name !== 'new' ? type : null)
    records.setCall(node, {
      callable: selection?.isCertain ? selection.callable : null, likely: selection?.callable ?? callables[0] ?? null, candidates: callables, formals: [],
    })
    if (!selection) {
      if (node.name === 'new' && !this.isRaw(type)) return yields(type)
      return yields(null)
    }
    const { callable, hasReceiver } = selection
    const opened = context.open(callable.typeParameters, callable.substitution)
    if (hasReceiver && parameters.length > 0) context.relate(parameters[0], type)
    const passed = hasReceiver ? parameters.slice(1) : parameters
    const isVariable = callable.method.isVarargs && passed.length !== callable.parameters.length
    passed.forEach((parameter, index) => {
      const formal = formalAt(callable, index, isVariable)
      if (formal) context.relate(parameter, substitute(formal, opened))
    })
    yields(relations.capture(substitute(callable.returnType, opened)))
  }

  /** `receiver` is the type in front of the `::` when the first argument may be the object that the method is called on. */
  private selectReference(callables: readonly Callable[], types: readonly JavaType[], receiver: JavaType | null): {
    callable: Callable
    isCertain: boolean
    hasReceiver: boolean
  } | null {
    const args = types.map((type): Argument => type.kind === 'unknown'
      ? { shape: 'unknown', node: null, type: null } : { shape: 'value', node: null, type })
    const direct = this.overloads.select(callables.filter((callable) => !receiver || callable.method.isStatic), args)
    const applied = receiver && types.length > 0 && this.attribution.relations.subtype(types[0], receiver)
      ? this.overloads.select(callables.filter((callable) => !callable.method.isStatic), args.slice(1)) : null
    if (direct.callable && applied?.callable) return null
    const found = direct.callable ? direct : applied
    return found?.callable ? { callable: found.callable, isCertain: !found.ambiguous, hasReceiver: found === applied } : null
  }
}

/** The type that every overload gives the parameter at `index`; unknown when they differ. */
function sharedParameter(callables: readonly Callable[], index: number): JavaType {
  const [first, ...others] = callables.map((callable) => callable.parameters[index])
  return first && others.every((other) => other && sameType(other, first)) ? first : UNKNOWN
}

export function withoutParentheses(node: ExpressionNode): ExpressionNode {
  let result = node
  while (result.kind === 'Paren') result = result.expression
  return result
}
