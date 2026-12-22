import { isPrimitive, sameType, type JavaMethod, type JavaType, type JavaTypeModel } from '../java-types'
import type { JavaRefactorChange, JavaRefusal, JavaSyntaxNode } from './types'
import { BrokenCode } from './broken-code'
import { followJavaFlow, traceJavaFlow } from './control-flow'
import { children, descendants, forHeaderPart, isClassLiteral, leadingIndent, lineStart, nearestAncestor, statementEnd } from './syntax'
import { enclosingJavaCallable, isJavaExpression, isMember, readJavaCode, variableAt } from './scope'
import { COMMENTS, covers, LOOPS, sameRange, STATEMENT_LISTS } from './selection'
import { accessOf, argumentsOf, codeOf, JavaCodeIndex, operandsOf, outsideParentheses, receiverOf, withoutParentheses } from './evaluation/code-index'
import { createJavaEvaluation, hasSideEffects } from './evaluation'
import { inputCheck, mayThrow } from './evaluation/throwing'
import { checkReadable, InliningRefusal } from './inlining-refusal'
import { isJavaLiteral, JavaConstants } from './inline-constants'
import { inlinedReplacements, resolvesAlike } from './inline-conversions'
import { planVariableInlining } from './inline-field'
import { bodyAround, MethodCopy, returnedValue, statementsOf } from './inline-method-copy'
import { declaratorRemoval, linesRemoval, memberRemoval } from './inline-text'
import { planJavaVariableIntroduction } from './introduce-variable'
import { lineColumn, type JavaDraftChange } from './layout'
import { javaExpressionName } from './names'
import { JavaRewrite, type JavaMark } from './rewrite'
import { thrownJavaTypes } from './thrown-types'

export interface JavaMethodInlining {
  changes: JavaRefactorChange[]
  name: string
  usageCount: number
  /** Where the code of the selected call, or else of the first one, starts in the changed document. */
  position: number
}

type Node = JavaSyntaxNode

/** Expressions that Java allows as statements. */
const STATEMENT_EXPRESSIONS = new Set(['MethodInvocation', 'AssignmentExpression', 'UpdateExpression', 'ObjectCreationExpression'])
const FUNCTIONS = new Set(['LambdaExpression', 'MethodReference'])
const NESTED_CODE = new Set(['LambdaExpression', 'ClassBody'])
/** Annotations that only the compiler reads. */
const HARMLESS_ANNOTATIONS = /^(?:SuppressWarnings|Deprecated|SafeVarargs)$/
const RESULT = '$result'

function refuse(reason: string): never {
  throw new InliningRefusal(reason)
}

/** The name of a method where it is declared, called, or referred to. */
function isMethodName(node: Node): boolean {
  const { parent } = node
  if (node.name === 'Definition') return parent?.name === 'MethodDeclaration'
  return node.name === 'Identifier' && (parent?.name === 'MethodName'
    || (parent?.name === 'MethodReference' && parent.lastChild!.from === node.from))
}

/**
 * Plan to replace every call of the method at a selection with its code, and
 * to remove the method. Null when the selection is not the name of a method.
 */
export function planJavaMethodInlining(types: JavaTypeModel, from: number, to = from): JavaMethodInlining | JavaRefusal | null {
  const code = new JavaCodeIndex(readJavaCode(types))
  const selected = code.nodes.find((node) => isMethodName(node)
    && (from === to ? node.from <= from && from <= node.to : node.from === from && node.to === to))
  if (!selected) return null
  try {
    return new MethodInlining(code, selected).plan(selected)
  } catch (error) {
    if (error instanceof InliningRefusal) return { reason: error.message }
    throw error
  }
}

class MethodInlining {
  private readonly rewrite: JavaRewrite
  private readonly name: string
  private readonly info: JavaMethod
  private readonly definition: JavaMark

  constructor(code: JavaCodeIndex, selected: Node) {
    this.rewrite = new JavaRewrite(code)
    this.name = code.text(selected)
    const info = code.types.methodOf(selected.parent!.name === 'MethodReference' ? selected.parent! : selected)
    const method = info?.declaration && code.definitionAt(info.declaration.from)!.parent!
    // The parser knows `synchronized` only as a statement.
    if (method && [method.getChild('Modifiers'), method.prevSibling].some((node) => (
      node && descendants(node).some((part) => part.name === 'synchronized' && part.parent!.type.isError)))) {
      refuse(`${this.name} is synchronized, and its code would run without the lock.`)
    }
    checkReadable(code, selected)
    if (!new BrokenCode(code.syntax, code.nodes).isReliable(selected)) refuse(`Fix syntax errors around ${this.name} before inlining.`)
    if (!info) refuse(`Could not tell which method ${this.name} on line ${code.line(selected.from)} refers to.`)
    if (!info.declaration) refuse(`${this.name} is not declared in this file.`)
    this.info = info
    this.definition = this.rewrite.mark(info.declaration.from)
    this.checkMethod()
  }

  plan(selected: Node): JavaMethodInlining {
    const { rewrite, name } = this
    const calls = this.calls()
    if (calls.length === 0) refuse(`${name} is never called.`)
    const nameOf = (call: Node): number => call.getChild('MethodName')!.from
    const target = rewrite.mark(calls.some((call) => nameOf(call) === selected.from) ? selected.from : Math.min(...calls.map(nameOf)))
    let position: JavaMark | null = null
    for (let left = calls.length; left > 0; left -= 1) {
      const [call] = this.calls()
      const isTarget = position === null && nameOf(call) === target.at
      const at = this.inlineCall(call)
      if (isTarget) position = rewrite.mark(at)
    }
    if (this.calls().length > 0) refuse(`${name} is called by its own arguments.`)
    rewrite.apply([memberRemoval(rewrite.code.source, this.method)])

    const changes: JavaRefactorChange[] = []
    rewrite.changes.iterChanges((from, to, _fromNew, _toNew, inserted) => { changes.push({ from, to, insert: inserted.toString() }) })
    const { at } = position!
    return { changes, name, usageCount: calls.length, position: at + /^[ \t]*/.exec(rewrite.code.source.slice(at))![0].length }
  }

  // --- the method ----------------------------------------------------------------

  private get method(): Node {
    return this.rewrite.code.definitionAt(this.definition.at)!.parent!
  }

  private get isVoid(): boolean {
    return this.info.returnType.kind === 'void'
  }

  private checkMethod(): void {
    const { method, name, info, rewrite: { code } } = this
    const { types } = code
    const body = method.getChild('Block')
    if (!body) refuse(`${name} has no code to inline.`)
    const modifiers = method.getChild('Modifiers')
    checkReadable(code, method)
    if (method.prevSibling!.type.isError || descendants(method).some((node) => node.type.isError && !(node.parent && isClassLiteral(node.parent)))) {
      refuse(`${name} contains code that could not be read, so it cannot be inlined.`)
    }
    if (name === 'main' && info.isStatic) refuse('main is where the program starts.')
    const annotation = modifiers && children(modifiers).filter((node) => /Annotation$/.test(node.name))
      .map((node) => /[\w$.]+/.exec(code.text(node))![0]).find((text) => !HARMLESS_ANNOTATIONS.test(text) && text !== 'Override')
    if (annotation) refuse(`${name} has the annotation @${annotation}, so other code may run it.`)
    if (method.getChild('TypeParameters')) refuse(`${name} has type parameters of its own.`)

    const [overridden] = types.superMethods(info)
    if (overridden) refuse(`${name} overrides a method of ${overridden.declaringType.split('.').at(-1)}.`)
    if (!info.isStatic && !modifiers?.getChild('private')) {
      const body = bodyAround(method)!
      if (body.name === 'InterfaceBody') refuse(`${name} can be overridden, so a call may run other code.`)
      const owner = body.parent!
      if ((owner.name === 'ObjectCreationExpression' || owner.getChild('Superclass') || owner.getChild('SuperInterfaces'))
        && types.mayInheritUnknown(method.from, name)) refuse(`${name} may override a method of a class that is not known.`)
      const overriding = code.nodes.find((node) => {
        const other = node.name === 'Definition' && node.parent!.name === 'MethodDeclaration' && code.text(node) === name ? types.methodOf(node) : null
        return other && types.superMethods(other).some(({ declaration }) => declaration?.from === info.declaration!.from)
      })
      if (overriding) refuse(`${name} is overridden on line ${code.line(overriding.from)}.`)
    }

    const recursive = this.calls().find((call) => covers(method, call))
    if (recursive) refuse(`${name} calls itself on line ${code.line(recursive.from)}.`)
    if (descendants(body).some((node) => /^(?:Class|Interface|Enum|Record)Declaration$/.test(node.name))) refuse(`${name} declares a class of its own.`)
  }

  private returnsOf(method: Node): Node[] {
    const body = method.getChild('Block')!
    return descendants(body, (node) => node.name === 'ReturnStatement' && covers(nearestAncestor(node, NESTED_CODE)!, method))
  }

  /** Every call of the method, those inside the arguments of another one first. */
  private calls(): Node[] {
    const { name, info, method, definition, rewrite: { code } } = this
    const { types } = code
    const result: Node[] = []
    for (const node of code.nodes) {
      if (node.name === 'MethodReference' && code.text(node.lastChild!) === name) {
        const referred = types.methodOf(node)
        if (!referred || referred.declaration?.from === definition.at) refuse(`${name} is used as a method reference on line ${code.line(node.from)}.`)
      }
      if (node.name !== 'MethodInvocation' || code.nameOf(node) !== name) continue
      const called = types.methodOf(node)
      if (called ? called.declaration?.from === definition.at : code.methodsRunBy(node).includes(method) || (info.isVarargs && !receiverOf(node))) {
        if (!called) refuse(`Could not tell which method the call of ${name} on line ${code.line(node.from)} runs.`)
        result.push(node)
      }
    }
    return result.sort((left, right) => left.to - right.to)
  }

  // --- one call --------------------------------------------------------------------

  /** Replace a call and tell where the code that replaces it starts. */
  private inlineCall(call: Node): number {
    const { rewrite, name } = this
    const { code } = rewrite
    const line = code.line(call.getChild('MethodName')!.from)
    checkReadable(code, call)
    if (!new BrokenCode(code.syntax, code.nodes).isReliable(call)) refuse(`Fix syntax errors around the call of ${name} on line ${line} before inlining.`)
    const place = outsideParentheses(call)
    if (this.isVoid && !isDiscarded(place) && !this.isIgnoredByLambda(place)) refuse(`${name} does not return the value that line ${line} uses.`)
    this.checkPlace(call, line)
    const at = this.inlineExpression(call, line, false)
    if (at !== null) return at
    try {
      return rewrite.attempt(() => this.inlineStatements(call, line))
    } catch (error) {
      // Without a variable for it, an argument may have to be written several times.
      const repeated = error instanceof InliningRefusal ? this.inlineExpression(call, line, true) : null
      if (repeated === null) throw error
      return repeated
    }
  }

  /** What depends on where the call stands, but not on how it is replaced. */
  private checkPlace(call: Node, line: number): void {
    const { name, info, method, rewrite: { code } } = this
    const { types } = code
    const callable = enclosingJavaCallable(call, false)
    const isOutside = !covers(bodyAround(method)!, call)
    if (info.isStatic && isOutside && method.parent!.getChild('StaticInitializer')) {
      refuse(`Without the call on line ${line}, the static initializer of ${info.declaringType.split('.').at(-1)} may not run.`)
    }
    if (callable?.name !== 'MethodDeclaration' && !isOutside) {
      const unset = descendants(method).find((node) => {
        const variable = node.name === 'Identifier' && accessOf(node) === node ? variableAt(code, node) : null
        return variable?.declaration && isMember(variable) && variable.declaringType === info.declaringType
          && ((variable.isFinal && !variable.hasInitializer) || (callable?.name !== 'ConstructorDeclaration' && variable.declaration.from > call.from))
      })
      if (unset) refuse(`Java does not allow ${code.text(unset)} on line ${line}, where it may not be set yet.`)
    }
    const declared = method.getChild('Throws')
    const handler = nearestAncestor(call, new Set(['TryStatement', 'TryWithResourcesStatement']))
    if (declared && handler?.getChild('CatchClause') && callable && covers(callable, handler)) {
      const thrown = thrownJavaTypes(code, [method.getChild('Block')!], method).map((type) => types.format(type))
      const missing = children(declared).filter((node) => /TypeName$/.test(node.name))
        .find((node) => { const type = types.resolveType(code.text(node), node.from); return !type || !thrown.includes(types.format(type)) })
      if (missing) refuse(`${name} declares ${code.text(missing)}, which its code may not throw, and line ${line} catches it.`)
    }
  }

  // --- in the place of the call --------------------------------------------------------

  /** Put the only expression of the method in the place of a call. Null when it needs statements in front of it. */
  private inlineExpression(call: Node, line: number, repeats: boolean): number | null {
    const { rewrite, method, isVoid, info, name } = this
    const { code } = rewrite
    const { returnType } = code.types.methodOf(call)!
    const statements = statementsOf(method)
    const [statement] = statements
    const only = statements.length !== 1 ? null : isVoid ? statement.name === 'ExpressionStatement' && statement.firstChild
      : statement.name === 'ReturnStatement' && returnedValue(statement)
    if (!only) return null

    // The method as a function around its own variables, which stands for the call until they are gone.
    const trial = rewrite.branch()
    const copy = new MethodCopy(code, method, info, call, new Set())
    const parameters = copy.declareParameters()
    const result = isVoid ? copy.mark() : copy.copyResult(RESULT, statement)
    if (isVoid) copy.copy(statement)
    const { positions, moved } = trial.applyDraft([copy.replacing(call, '(() -> {\n', '\n})')])
    copy.checkMeaning(positions, trial.code, moved)
    if (copy.hasReceiver) this.checkReceiver(trial.code, positions[parameters[0]], line)
    const at = trial.mark(positions[result])
    this.inlineDeclarations(trial, parameters.map((mark) => positions[mark]), repeats)
    const lambda = trial.code.nodes.find((node) => node.name === 'LambdaExpression' && node.from === call.from + 1)!
    if (codeOf(lambda.lastChild!).length !== 3) return null
    const written = nearestAncestor(trial.code.root.resolveInner(at.at, 1), new Set(['LocalVariableDeclaration', 'ExpressionStatement']))!
    const value = isVoid ? written.firstChild! : trial.code.initializerOf(trial.code.variable(trial.code.definitionAt(at.at)!)!)!

    const place = outsideParentheses(call)
    const isStatement = isDiscarded(place)
    let [change]: JavaRefactorChange[] = [{ from: call.from, to: call.to, insert: trial.code.text(value) }]
    if (isStatement || this.isIgnoredByLambda(place)) {
      if (!STATEMENT_EXPRESSIONS.has(value.name) || (isStatement && !isVoid && followsArrow(code, place.parent!))) return null
      const { source } = code.types
      const changed = code.types.withSource(source.slice(0, change.from) + change.insert + source.slice(change.to))
      if (!isStatement && !resolvesAlike(code, call, { origin: trial.code, initializer: value }, [change], changed)) return null
    } else {
      new JavaConstants(code).checkUse({
        name, type: returnType, value, isLiteral: new JavaConstants(trial.code).isConstantExpression(value), isConstant: false,
      }, call);
      [change] = inlinedReplacements(code, { name, origin: trial.code, declaration: written, initializer: value, declared: returnType }, [call], [])
    }

    const changes: JavaDraftChange[] = [{
      ...change, names: [0], copied: [{ from: 0, to: change.insert.length, column: lineColumn(trial.code.source, value.from) }],
    }]
    const comments = copy.commentsOutside(only)
    if (comments.length > 0) {
      let statement = place
      while (!STATEMENT_LISTS.has(statement.parent!.name) && !/Body$/.test(statement.parent!.name)) statement = statement.parent!
      const start = lineStart(code.source, statement.from)
      const from = start + leadingIndent(code.source, statement.from).length
      changes.push({ from, to: from, insert: comments.map((comment) => `${comment}\n`).join('') })
    }
    return rewrite.applyDraft(changes).positions[0]
  }

  /** Whether a call is the expression of a lambda that returns nothing, or may do so. */
  private isIgnoredByLambda(expression: Node): boolean {
    const lambda = expression.parent!
    if (lambda.name !== 'LambdaExpression') return false
    if (this.isVoid) return true
    const { types } = this.rewrite.code
    const target = types.expectedTypeOf(lambda) ?? types.typeOf(lambda)
    const signature = target && types.functionalSignature(target)
    return !signature || signature.returnType.kind === 'void'
  }

  /** A call on null fails, so the code of the method has to use the object as well. */
  private checkReceiver(code: JavaCodeIndex, at: number, line: number): void {
    const variable = code.variable(code.definitionAt(at)!)!
    const receiver = code.initializerOf(variable)!
    if (isCreated(code, receiver)) return
    if (!code.references(variable).some((use) => ['FieldAccess', 'MethodInvocation'].includes(use.parent!.name))) {
      refuse(`The call on line ${line} fails when ${code.text(receiver)} is null, but the code of ${this.name} does not.`)
    }
  }

  /** Inline the variables made for parameters where that is safe. With `repeats`, also when more than a name is written several times. */
  private inlineDeclarations(rewrite: JavaRewrite, positions: readonly number[], repeats: boolean): void {
    for (const at of [...positions].reverse()) {
      const { code } = rewrite
      const variable = code.variable(code.definitionAt(at)!)!
      const initializer = code.initializerOf(variable)!
      const declarator = initializer.parent!
      const declaration = declarator.parent!
      const uses = code.references(variable)
      if (uses.length === 0) {
        if (canLeaveOut(code, initializer, variable.type)) {
          rewrite.apply([declaratorRemoval(code.source, declaration, declarator, initializer)])
        } else if (STATEMENT_EXPRESSIONS.has(initializer.name) && isPrimitive(variable.type) === isPrimitive(code.types.typeOf(initializer))) {
          rewrite.apply([{ from: declaration.from, to: declaration.to, insert: `${code.text(initializer)};` }])
        }
        continue
      }
      const isRepeated = uses.length > 1 || this.isRepeated(uses[0], declaration)
      if (!repeats && ((isRepeated && !isShort(initializer))
        || (FUNCTIONS.has(initializer.name) && uses.some((use) => outsideParentheses(use).parent!.name === 'MethodInvocation')))) continue
      const plan = planVariableInlining(code, at)
      if (!('reason' in plan)) rewrite.apply(plan.changes)
    }
  }

  private isRepeated(use: Node, declaration: Node): boolean {
    for (let node = use; node.parent && !covers(node.parent, declaration); node = node.parent) {
      if (NESTED_CODE.has(node.parent.name) || (LOOPS.has(node.parent.name)
        && !(node.name === 'ForSpec' && node.parent.name === 'EnhancedForStatement'))) return true
    }
    return false
  }

  // --- as statements in front of the call --------------------------------------------------

  /** Put the statements of the method in front of a call, and its result in the place of the call. */
  private inlineStatements(call: Node, line: number): number {
    const { rewrite, name, isVoid, info } = this
    const { types } = rewrite.code
    const { returnType } = types.methodOf(call)!
    let statement = outsideParentheses(call).parent!
    const isIgnored = statement.name === 'ExpressionStatement'
    const last = statementsOf(this.method).at(-1)
    const early = this.returnsOf(this.method).find((candidate) => candidate.from !== last?.from)
    /** Every `return` of the method can stay, because the call ends the code around it as well. */
    const keepsReturns = isVoid ? isIgnored && isLastStatement(statement)
      : statement.name === 'ReturnStatement' && (early !== undefined || last?.name !== 'ReturnStatement')
    if (!keepsReturns) this.checkEnd(line, early)
    const place = isIgnored || keepsReturns ? statement : call
    const obstacle = obstacleBefore(rewrite.code, place) ?? (isVoid && !isIgnored ? "in the header of a 'for' loop" : null)
    if (obstacle) refuse(`The code of ${name} needs a statement of its own, and the call on line ${line} is ${obstacle}.`)
    if (keepsReturns && !isVoid) {
      const isResultType = (type: JavaType | null): boolean => type !== null && sameType(type, returnType)
      if (!isResultType(types.expectedTypeOf(call)) && !this.returnsOf(this.method).every((end) => isResultType(types.typeOf(returnedValue(end)!)))) {
        refuse(`${name} has several results, and line ${line} converts them to another type.`)
      }
    }

    let target = call
    let result: string | null = null
    if (!isIgnored && !keepsReturns) {
      const { source } = rewrite.code
      const plan = planJavaVariableIntroduction(types.source === source ? types : types.withSource(source), call.from, call.to)
      if ('reason' in plan) refuse(`The code of ${name} cannot run before line ${line}. ${plan.reason}`)
      rewrite.apply(plan.changes)
      const { code } = rewrite
      const [{ from }] = plan.nameRanges
      // Inlined again, the variable shows whether anything runs before the call that the call depends on.
      if ('reason' in planVariableInlining(code, from)) {
        refuse(`Line ${line} runs other code before it calls ${name}, and the order could matter.`)
      }
      target = withoutParentheses(code.initializerOf(code.variable(code.definitionAt(from)!)!)!)
      statement = nearestAncestor(target, new Set(['LocalVariableDeclaration']))!
      result = plan.name
    }

    const { code } = rewrite
    const { method } = this
    this.checkLabels(method, statement, line)
    const list = STATEMENT_LISTS.has(statement.parent!.name) ? statement.parent! : statement
    const following = descendants(list, (node) => node.from >= statement.from
      && (node.name === 'Definition' || (node.name === 'Identifier' && isJavaExpression(node))))
    const copy = new MethodCopy(code, method, info, target, new Set(following.map((node) => code.text(node))))
    const start = copy.mark()
    const parameters = copy.declareParameters()
    let resultMark: number | null = null
    copy.copyStatements(keepsReturns && !isVoid ? null : (end) => {
      const value = returnedValue(end)
      if (!value) return
      const inner = withoutParentheses(value)
      if (result !== null) resultMark = copy.copyResult(result, end)
      else if (STATEMENT_EXPRESSIONS.has(inner.name)) {
        copy.copy(inner)
        copy.write(';')
      } else if (!canLeaveOut(code, value, returnType)) {
        copy.copyResult(copy.freeName(javaExpressionName(code, { from: call.from, to: call.to, operand: target }, returnType)), end)
      }
    })
    if (copy.isEmpty() && list !== statement) {
      rewrite.apply([linesRemoval(code.source, statement)])
      return statement.from
    }
    const { positions, moved } = rewrite.applyDraft(statementChanges(code, statement, copy))
    copy.checkMeaning(positions, rewrite.code, moved)
    if (copy.hasReceiver) this.checkReceiver(rewrite.code, positions[parameters[0]], line)
    const position = rewrite.mark(positions[start])
    const resultPosition = resultMark === null ? null : rewrite.mark(positions[resultMark])
    this.inlineDeclarations(rewrite, parameters.map((mark) => positions[mark]), false)
    if (resultPosition) {
      const plan = planVariableInlining(rewrite.code, resultPosition.at)
      if (!('reason' in plan)) rewrite.apply(plan.changes)
    }
    return position.at
  }

  /** Whether code can follow the statements of the method. */
  private checkEnd(line: number, early: Node | undefined): void {
    const { method, name, isVoid, rewrite: { code } } = this
    if (early) {
      refuse(`${name} returns early on line ${code.line(early.from)}. Only a call that is returned or that ends a method can be replaced then, not the one on line ${line}.`)
    }
    const completes = isVoid
      ? [...followJavaFlow([traceJavaFlow(code, method, createJavaEvaluation(code)).start])].some(({ kind, from, to }) => (
        kind === 'other' && from === method.from && to === method.from))
      : statementsOf(method).at(-1)?.name === 'ReturnStatement'
    if (!completes) refuse(`${name} never ends normally, so the code after the call on line ${line} could not follow it.`)
  }

  private checkLabels(method: Node, statement: Node, line: number): void {
    const { code } = this.rewrite
    const labelOf = (node: Node): string | null => (node.name === 'LabeledStatement' ? code.text(node.getChild('Label')!) : null)
    const labels = new Set(descendants(method).map(labelOf).filter(Boolean))
    for (let around = statement.parent; around; around = around.parent) {
      if (labels.has(labelOf(around))) refuse(`The label ${labelOf(around)} of ${this.name} is already in use on line ${line}.`)
    }
  }
}

/** Whether a value is certainly an object: a new one, or a variable that only ever holds one. */
function isCreated(code: JavaCodeIndex, value: Node): boolean {
  const inner = withoutParentheses(value)
  if (inner.name === 'ObjectCreationExpression') return true
  const variable = variableAt(code, inner)
  if (variable?.declaration && code.definitionAt(variable.declaration.from)?.parent!.name === 'EnumConstant') return true
  const initializer = variable && code.initializerOf(variable)
  return Boolean(initializer && withoutParentheses(initializer).name === 'ObjectCreationExpression'
    && !code.references(variable).some((use) => code.isWrite(use)))
}

/** Whether nothing is lost when a value of `type` is not computed. */
function canLeaveOut(code: JavaCodeIndex, value: Node, type: JavaType | null): boolean {
  const canThrow = value.name === 'ObjectCreationExpression' ? inputCheck(code, value) !== null || argumentsOf(value).some((argument) => mayThrow(code, argument))
    : mayThrow(code, value)
  return !hasSideEffects(createJavaEvaluation(code).effectsOf(value)) && !canThrow
    && !(isPrimitive(type) && !isPrimitive(code.types.typeOf(value)))
}

/** Whether nothing uses the value of an expression, as in a statement or after the condition of a `for` loop. */
function isDiscarded(expression: Node): boolean {
  const parent = expression.parent!
  if (parent.name !== 'ForSpec' || parent.parent!.name !== 'ForStatement') return parent.name === 'ExpressionStatement'
  return forHeaderPart(expression) !== 1
}

/** Whether an argument reads well when it is written several times. */
function isShort(node: Node): boolean {
  const inner = withoutParentheses(node)
  if (inner.name === 'FieldAccess') return isShort(inner.firstChild!)
  if (inner.name === 'UnaryExpression') return isJavaLiteral(operandsOf(inner)[0])
  return isJavaLiteral(inner) || ['Identifier', 'this', 'null'].includes(inner.name)
}

/** Whether a method or lambda ends with a statement, so that a `return` in its place changes nothing. */
function isLastStatement(statement: Node): boolean {
  let node = statement
  for (let parent = node.parent; parent; node = parent, parent = parent.parent) {
    if (parent.name === 'ConstructorBody' || parent.name === 'Block') {
      if (codeOf(parent).at(-2)!.from !== node.from) return false
      if (['MethodDeclaration', 'ConstructorDeclaration', 'LambdaExpression'].includes(parent.parent!.name)) return true
    } else if (parent.name !== 'IfStatement') return false
  }
  return false
}

/** Whether a statement stands after the arrow of a `switch` case, which the parser does not know. */
function followsArrow(code: JavaCodeIndex, statement: Node): boolean {
  let first = statement
  while (first.prevSibling && COMMENTS.has(first.prevSibling.name)) first = first.prevSibling
  return code.source.slice(0, first.from).trimEnd().endsWith('->')
}

/** Why no statement can go in front of a call, as in `while (next(i))`; null when one can. */
function obstacleBefore(code: JavaCodeIndex, call: Node): string | null {
  for (let node = call, parent = node.parent; parent; node = parent, parent = parent.parent) {
    if (STATEMENT_LISTS.has(parent.name)) return followsArrow(code, node) ? "the only statement after '->'" : null
    const operands = codeOf(parent)
    switch (parent.name) {
      case 'BinaryExpression': {
        const operator = code.text(operands[1])
        if (node.from > operands[1].from && /^(?:&&|\|\|)$/.test(operator)) return `on the right side of '${operator}'`
        break
      }
      case 'TernaryExpression': if (operands[0].from !== node.from) return "in one branch of '?:'"
        break
      case 'WhileStatement':
      case 'DoStatement': if (node.name === 'ParenthesizedExpression') return 'in the condition of a loop'
        break
      case 'ForSpec': if (parent.parent!.name === 'ForStatement' && forHeaderPart(node) > 0) return "in the header of a 'for' loop"
        break
      case 'LambdaExpression': return 'the result of a lambda expression'
      case 'AssertStatement': return 'in an assertion'
      case 'ExplicitConstructorInvocation': return 'an argument of another constructor'
      case 'LabeledStatement': return 'a labeled statement'
      case 'ClassBody':
      case 'EnumBody':
      case 'InterfaceBody':
      case 'EnumConstant': return 'not inside a method'
    }
  }
  return 'not inside a method'
}

/** Write statements in the place of one, which gets braces or a line of its own when they need it. */
function statementChanges(code: JavaCodeIndex, statement: Node, copy: MethodCopy): JavaDraftChange[] {
  const { source } = code
  const parent = statement.parent!
  const end = statementEnd(source, statement)
  const isBlank = (from: number, to: number): boolean => source.slice(from, to).trim() === ''
  if (!STATEMENT_LISTS.has(parent.name)) {
    const parts = codeOf(parent)
    const header = parts.filter((part) => part.to <= statement.from).at(-1)!
    const next = parts.find((part) => part.from >= end)
    const joins = isBlank(header.to, statement.from)
    const joinsNext = next !== undefined && isBlank(end, next.from)
    return [copy.replacing({ from: joins ? header.to : statement.from, to: joinsNext ? next.from : end }, joins ? ' {\n' : '{\n', joinsNext ? '\n} ' : '\n}')]
  }
  const parts = children(parent).filter((part) => part.name !== '{' && part.name !== '}')
  const isOneLine = parent.name !== 'SwitchBlock' && !code.text(parent).includes('\n')
  const index = parts.findIndex((part) => sameRange(part, statement))
  // The end of a statement that is still being written stands over the space behind it.
  const ends = [parent.from + 1, ...parts.map((part) => statementEnd(source, part))]
  const gaps = ends.map((from, position) => ({ from, to: parts[position]?.from ?? parent.to - 1 }))
  const breaks = gaps.filter(({ from, to }, position) => !source.slice(from, to).includes('\n')
    && (isOneLine || position === index || (position === index + 1 && !COMMENTS.has(parts[position]?.name))))
  return [copy.replacing({ from: statement.from, to: end }), ...breaks.map((gap) => ({ ...gap, insert: '\n' }))]
}
