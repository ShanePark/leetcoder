import { createJavaTypeModel, sameType, type JavaTypeModel, type JavaVariable } from '../java-types'
import type { JavaRefactorChange, JavaSyntaxNode } from './types'
import { BrokenCode } from './broken-code'
import { children, descendants, nearestAncestor } from './syntax'
import { isJavaVariableName, isMember, isTypeName, readJavaCode } from './scope'
import {
  accessedName, accessOf, codeOf, hasValue, JavaCodeIndex, outsideParentheses, receiverOf,
} from './evaluation/code-index'
import { EffectAnalysis, type Access, type Effects } from './evaluation/effects'
import { evaluationPath, type EvaluationPath } from './evaluation/path'
import { hasContents, JavaPlaces } from './evaluation/places'
import { inputCheck } from './evaluation/throwing'
import { JavaConstants } from './inline-constants'
import { inlinedReplacements } from './inline-conversions'
import { declaratorRemoval } from './inline-text'
import { checkReadable, InliningRefusal } from './inlining-refusal'
import { JAVA_PRECEDENCE, javaExpressionPrecedence } from './operators'

export interface JavaFieldInliningPlan {
  changes: JavaRefactorChange[]
  name: string
  usageCount: number
}

export type JavaFieldInliningResult = JavaFieldInliningPlan | { reason: string }

type Node = JavaSyntaxNode

const CLASS_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody', 'AnnotationTypeBody'])
const CALLABLES = new Set(['MethodDeclaration', 'ConstructorDeclaration', 'LambdaExpression'])
const CURSOR_ERROR = 'Place the cursor on a variable or method, where it is declared or used.'
const SYNTAX_ERROR = 'Fix syntax errors around the variable declaration, initializer, or usages before inlining.'

/** The variable to inline, with the nodes that declare it. */
interface Target {
  name: string
  variable: JavaVariable
  definition: Node
  declarator: Node
  declaration: Node
  initializer: Node
  /** Its value is a constant expression, though the variable itself need not be a constant. */
  isLiteral: boolean
  /** Reads of the variable are constant expressions already. */
  isConstant: boolean
}

/** Replace reads in this document only; a failed safety check never returns partial edits. */
export function planJavaFieldInlining(
  source: string,
  selectionFrom: number,
  selectionTo = selectionFrom,
  types: JavaTypeModel = createJavaTypeModel(source),
): JavaFieldInliningResult {
  return planVariableInlining(new JavaCodeIndex(readJavaCode(types)), selectionFrom, selectionTo)
}

/** The same for a file that is indexed already. */
export function planVariableInlining(code: JavaCodeIndex, from: number, to = from): JavaFieldInliningResult {
  try {
    return new Inlining(code).plan(from, to)
  } catch (error) {
    if (error instanceof InliningRefusal) return { reason: error.message }
    throw error
  }
}

function refuse(reason: string): never {
  throw new InliningRefusal(reason)
}

class Inlining {
  private readonly places: JavaPlaces
  private readonly effects: EffectAnalysis
  private readonly broken: BrokenCode
  private readonly constants: JavaConstants

  constructor(private readonly code: JavaCodeIndex) {
    this.places = new JavaPlaces(code)
    this.effects = new EffectAnalysis(code, this.places)
    this.broken = new BrokenCode(code.syntax, code.nodes)
    this.constants = new JavaConstants(code)
  }

  plan(from: number, to: number): JavaFieldInliningPlan {
    const target = this.targetAt(from, to)
    const { name, declaration, declarator, initializer, variable } = target
    const uses = this.usesOf(target)
    if (isMember(variable)) this.checkField(target, uses)
    for (const use of uses) {
      this.checkUnfinished(target, use)
      this.checkNames(target, use)
      this.constants.checkUse({ ...target, type: variable.type, value: initializer }, use)
      if (!isMember(variable)) this.checkEvaluation(target, use, uses.length)
    }
    const changes = inlinedReplacements(this.code, { name, origin: this.code, initializer, declaration, declared: variable.type }, uses,
      [declaratorRemoval(this.code.source, declaration, declarator, initializer)])
    return { changes, name, usageCount: uses.length }
  }

  // --- the variable and its uses -----------------------------------------------

  private targetAt(from: number, to: number): Target {
    const { code, broken } = this
    const selected = code.nodes.find((node) => (node.name === 'Definition' || isJavaVariableName(node))
      && (from === to ? node.from <= from && from <= node.to : node.from === from && node.to === to))
    if (!selected) refuse(CURSOR_ERROR)
    if (!broken.isReliable(selected)) refuse(SYNTAX_ERROR)
    const variable = code.variable(selected)
    const definition = variable?.declaration && code.definitionAt(variable.declaration.from)
    if (!variable || !definition) refuse(CURSOR_ERROR)
    const declarator = definition.parent!
    const declaration = declarator.parent!
    if (declarator.name !== 'VariableDeclarator' || !['FieldDeclaration', 'LocalVariableDeclaration'].includes(declaration.name)) {
      refuse('Only initialized fields and local variables can be inlined.')
    }
    checkReadable(code, declaration)
    if (!broken.isReliable(declaration)) refuse(SYNTAX_ERROR)
    const scope = declaration.parent!.name === 'ForSpec' ? declaration.parent!.parent! : declaration.parent!
    if (!isMember(variable) && !['Block', 'ConstructorBody', 'SwitchBlock', 'ForStatement'].includes(scope.name)) {
      refuse('A local variable can only be inlined from a block or a loop header.')
    }
    const isClosed = scope.name === 'ForStatement' || scope.getChild('}')?.to === scope.to
    const { name } = variable
    if (!broken.coversName(name, !isMember(variable) && isClosed ? scope : { from: 0, to: code.source.length })) refuse(SYNTAX_ERROR)
    const initializer = code.initializerOf(variable)
    if (!initializer) refuse('The variable has no initializer.')
    const isLiteral = this.constants.isConstantExpression(initializer)
    return { name, variable, definition, declarator, declaration, initializer, isLiteral, isConstant: isLiteral && variable.isFinal }
  }

  /** The places to replace: `count`, `this.count`, or `node.count`. */
  private usesOf({ name, variable, declaration, declarator }: Target): Node[] {
    const { code } = this
    const names = code.references(variable)
    const written = names.find((use) => code.isWrite(use))
    if (written) refuse(`${name} is assigned again on line ${code.line(written.from)}.`)
    const uses = names.map((use) => {
      const access = accessOf(use)
      if (!code.variable(use)) refuse(`Could not tell what ${code.text(access)} on line ${code.line(use.from)} refers to.`)
      if (declarator.from <= use.from && use.to <= declarator.to) refuse(`The value of ${name} refers to ${name} itself.`)
      if (descendants(access).some((part) => /Comment$/.test(part.name))) refuse('A qualified field reference contains comments.')
      return access
    })
    // Names that an unknown superclass of a class in between may declare are not certain.
    for (const use of code.nodes) {
      if (isJavaVariableName(use) && code.text(use) === name && accessOf(use) === use && this.mayMeanMember(use, name, declaration)) {
        refuse(`Could not tell what ${name} on line ${code.line(use.from)} refers to.`)
      }
    }
    if (uses.length === 0) refuse(`${isMember(variable) ? 'Field' : 'Variable'} ${name} is never used.`)
    return uses
  }

  /** Whether a class body between a declaration and a use can inherit another variable of the same name. */
  private mayMeanMember(use: Node, name: string, declaration: Node): boolean {
    for (let body = nearestAncestor(use, CLASS_BODIES); body && !(body.from <= declaration.from && declaration.to <= body.to); body = nearestAncestor(body.parent, CLASS_BODIES)) {
      const owner = body.parent!
      if ((owner.name === 'ObjectCreationExpression' || owner.getChild('Superclass') || owner.getChild('SuperInterfaces'))
        && this.code.types.mayInheritUnknown(use.from, name)) return true
    }
    return false
  }

  // --- fields ------------------------------------------------------------------

  private checkField({ name, variable, declaration, declarator, initializer, isConstant }: Target, uses: Node[]): void {
    const { code } = this
    const body = declaration.parent!
    const owner = body.parent?.getChild('Definition')
    if (owner && code.nodes.some((node) => {
      const path = /^importstatic(.*)\.([^.]+);$/.exec(node.name === 'ImportDeclaration' ? code.text(node).replace(/\s+/g, '') : '')
      return path && path[1].split('.').at(-1) === code.text(owner) && [name, '*'].includes(path[2])
    })) refuse('A static import may refer to this field; it cannot be resolved safely.')
    if (declaration.getChild('Modifiers')?.getChild('volatile')) refuse('Volatile fields cannot be inlined safely.')
    if (this.places.creates(initializer)) refuse(`${name} would be a new object at every use.`)
    const { reads, writes } = this.effects.of(initializer)
    const changing = [...writes.values(), ...reads.values()][0]
    if (changing) refuse(`The value of ${code.text(changing.node)} can change after ${name} is set.`)
    if (isConstant) return
    const call = descendants(initializer).find((node) => node.name === 'MethodInvocation' && !code.isLibraryCall(node))
    if (call) refuse(`Every use of ${name} would call ${shortened(code.text(call))} again.`)

    // The remaining values exist only once the initializer has run.
    if (body.parent?.getChild('Superclass')) refuse('A superclass constructor may read the field before it is initialized.')
    if (children(body).some((node) => ['FieldDeclaration', 'Block', 'StaticInitializer'].includes(node.name) && node.from < declarator.from
      && descendants(node).some((part) => part.from < declarator.from && ['MethodInvocation', 'ObjectCreationExpression'].includes(part.name)))) {
      refuse('An earlier initializer may read the field before it is initialized.')
    }
    for (const part of descendants(initializer)) {
      const dependency = isJavaVariableName(part) ? code.variable(part) : null
      if (dependency && isMember(dependency) && !this.constants.isConstantVariable(dependency) && dependency.name !== 'length'
        && !(dependency.hasInitializer && dependency.declaringType === variable.declaringType && dependency.declaration!.from < declarator.from)) {
        refuse(`${dependency.name} may not be set yet when ${name} is.`)
      }
    }
    for (const use of uses) {
      if (use.from < declarator.from && !nearestAncestor(use, CALLABLES)) refuse('The field is read before its initializer.')
      if (variable.isStatic && nearestAncestor(use, CLASS_BODIES)?.from !== body.from) refuse('Inlining this read could skip class initialization.')
    }
  }

  // --- names -------------------------------------------------------------------

  /** Everything the value mentions must mean the same where it is written instead of the variable. */
  private checkNames({ name, declaration, initializer }: Target, use: Node): void {
    const { code } = this
    const line = code.line(use.from)
    const visible = new Map(code.types.visibleVariables(use.from).map((candidate) => [candidate.name, candidate]))
    const bodyOf = (node: Node): number | undefined => nearestAncestor(node, CLASS_BODIES)?.from
    const isMoved = bodyOf(use) !== bodyOf(declaration)
    const receiver = use.name === 'FieldAccess' && use.firstChild!.name !== 'this' ? use.firstChild! : null
    const isOther = receiver !== null && !isTypeName(code, receiver) && !/\bthis$/.test(code.text(receiver))
    if (isOther && !accessedName(receiver)) refuse(`${code.text(receiver)} on line ${line} would no longer run.`)
    for (const part of descendants(initializer)) {
      if (part.name === 'Definition') {
        const hidden = visible.get(code.text(part))
        if (hidden && !isMember(hidden)) refuse(`${hidden.name} is already declared where ${name} is used on line ${line}.`)
      }
      const isInstanceMember = part.name === 'this' || part.name === 'super'
        || (part.name === 'MethodInvocation' && !receiverOf(part) && !code.types.methodOf(part)?.isStatic)
      if (isInstanceMember && (isMoved || isOther)) refuse(`${code.text(part)} means another object where ${name} is used on line ${line}.`)
      if (!isJavaVariableName(part) || accessOf(part) !== part) continue
      const dependency = code.variable(part)
      if (dependency?.declaration && initializer.from <= dependency.declaration.from && dependency.declaration.to <= initializer.to) continue
      if (isOther && dependency && isMember(dependency) && !dependency.isStatic) refuse(`${dependency.name} means another object where ${name} is used on line ${line}.`)
      if (!this.broken.coversName(code.text(part), { from: declaration.to, to: use.from })) refuse(SYNTAX_ERROR)
      const found = visible.get(code.text(part))
      const isSame = found && dependency ? found.name === dependency.name && found.declaration?.from === dependency.declaration?.from
        && found.declaringType === dependency.declaringType : !found && !dependency
      if (!isSame || (isMoved && this.mayMeanMember(use, code.text(part), declaration))) {
        refuse(`${code.text(part)} means another variable where ${name} is used on line ${line}.`)
      }
    }
  }

  /** What follows `return a *` is not known yet, so the value has to be one that means the same with anything behind it. */
  private checkUnfinished({ initializer, variable }: Target, use: Node): void {
    const { code } = this
    const type = code.types.typeOf(initializer)
    const isInterchangeable = javaExpressionPrecedence(code.source, initializer) === JAVA_PRECEDENCE.primary
      && type !== null && variable.type !== null && sameType(type, variable.type)
    if (!code.syntax.unfinishedIn(use) || !isInterchangeable) checkReadable(code, use)
  }

  // --- evaluation --------------------------------------------------------------

  private checkEvaluation({ name, declarator, initializer }: Target, use: Node, useCount: number): void {
    const { code, places } = this
    const line = code.line(use.from)
    const value = this.effects.of(initializer)
    const path = evaluationPath(code, this.effects, declarator, use)
    const broken = value.unreadable ?? (value.reads.size + value.writes.size > 0 ? path.effects.unreadable : null)
    if (broken) refuse(`Fix the syntax error on line ${code.line(broken.from)} first; it hides what runs before ${name} is used.`)
    if (path.captured) this.checkCapture(name, initializer, value, path)

    if (value.writes.size > 0) {
      const action = shortened(code.text([...value.writes.values()][0].node))
      if (useCount > 1) refuse(`Inlining would run ${action} ${useCount} times.`)
      if (path.captured) refuse(`Inlining would run ${action} only when the code on line ${code.line(path.captured.from)} runs.`)
      if (path.repeated) refuse(`Inlining would run ${action} on every pass of the loop on line ${code.line(path.repeated.from)}.`)
    } else if ((useCount > 1 || path.repeated) && this.effects.isRecursive(initializer)) {
      refuse(`Inlining would repeat the recursive call ${shortened(code.text(initializer))}.`)
    }
    const checked = value.writes.size > 0 ? [...value.writes.values()][0].node : inputCheck(code, initializer)
    if (checked) {
      const action = shortened(code.text(checked))
      const skipped = path.conditional ?? path.effects.exits[0]
      if (skipped) refuse(`Inlining would no longer always run ${action}; line ${code.line(skipped.from)} can skip it.`)
      if (path.guarded) refuse(`Inlining would move ${action} into the try block on line ${code.line(path.guarded.from)}.`)
    }
    if (places.creates(initializer) && !(useCount === 1 && this.isOnlyIterated(use))) {
      if (useCount > 1) refuse(`${name} is used ${useCount} times, and each use could be a different object.`)
      if (path.repeated) refuse(`Inlining would create a new object each time the code on line ${code.line(path.repeated.from)} repeats.`)
    }

    const conflicts = (before: Map<string, Access>, after: Map<string, Access>): { first: Access; second: Access; isSure: boolean }[] => (
      [...before.values()].flatMap((first) => [...after.values()].flatMap((second) => {
        const overlap = places.overlap(first.place, second.place)
        return overlap ? [{ first, second, isSure: overlap === 'sure' }] : []
      })))
    const changes = conflicts(path.effects.writes, value.reads)
    const change = changes.find(({ isSure }) => isSure) ?? changes[0]
    if (change) {
      const { place } = change.second
      const isContents = place.kind === 'contents' && place.name !== ''
      const subject = place.kind === 'variable' || place.kind === 'field' ? place.name : isContents ? `The contents of ${shortened(place.name)}`
        : `What ${shortened(code.text(change.second.node))} reads`
      const verb = isContents ? 'change' : 'changes'
      refuse(`${subject} ${change.isSure ? verb : 'may change'} on line ${code.line(change.first.node.from)}, before ${name} is used on line ${line}.`)
    }
    const order = [...conflicts(path.effects.writes, value.writes), ...conflicts(path.effects.reads, value.writes)][0]
    if (order) refuse(`${shortened(code.text(order.second.node))} would run after line ${code.line(order.first.node.from)}, which may depend on it.`)
  }

  /** A lambda or class body can run at another time, and can only use variables that never change. */
  private checkCapture(name: string, initializer: Node, value: Effects, path: EvaluationPath): void {
    const { code } = this
    const line = code.line(path.captured!.from)
    for (const { place } of value.reads.values()) {
      if (place.kind === 'variable') {
        const variable = code.variable(code.definitionAt(place.declaration)!)
        if (variable && code.isWritten(variable)) refuse(`${place.name} changes, so the code on line ${line} cannot use it.`)
      } else if (path.outlives) refuse(`The code on line ${line} may run later, when what ${name} was made from has changed.`)
    }
  }

  /** Whether a loop only reads the elements of an array, so that a new array for each run of the loop makes no difference. */
  private isOnlyIterated(use: Node): boolean {
    const { code } = this
    const spec = outsideParentheses(use).parent!
    const type = code.types.typeOf(use)
    const element = spec.name === 'ForSpec' && type?.kind === 'array' ? spec.getChild('Definition') : null
    const variable = element && code.variable(element)
    if (!variable) return false
    return !hasContents(variable.type) || (variable.type?.kind === 'array' && !hasContents(variable.type.element) && code.references(variable).every((name) => {
      const access = name.parent!
      return access.name === 'ArrayAccess' && codeOf(access).find(hasValue)?.from === name.from
        && !['UpdateExpression', 'AssignmentExpression'].includes(outsideParentheses(access).parent!.name)
    }))
  }
}

function shortened(text: string): string {
  const line = text.replace(/\s+/g, ' ')
  return line.length > 40 ? `${line.slice(0, 39)}…` : line
}
