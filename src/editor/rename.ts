import { java } from '@codemirror/lang-java'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type SelectionRange,
} from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import {
  JAVA_TYPE_BODIES,
  javaReceiverTypes,
  planJavaVariableRename,
  type JavaReceiverClass,
  type JavaReceiverTypes,
} from './variable-rename'

export { planJavaVariableRename } from './variable-rename'

export interface JavaMethodRenameRange {
  from: number
  to: number
}

export interface JavaMethodRenamePlan {
  name: string
  ranges: JavaMethodRenameRange[]
}

export interface JavaMethodRenameFailure {
  reason: string
}

export type JavaMethodRenameResult = JavaMethodRenamePlan | JavaMethodRenameFailure

type JavaSyntaxNode = ReturnType<typeof syntaxTree>['topNode']

interface JavaOwner {
  from: number
  to: number
  className: string | null
}

interface JavaMethodInfo {
  name: string
  from: number
  to: number
  owner: JavaOwner | null
  parameterCount: number
  varargs: boolean
  static: boolean
}

interface JavaMethodUse {
  name: string
  from: number
  to: number
  owner: JavaOwner | null
  node: JavaSyntaxNode
}

interface JavaSourceAnalysis {
  methods: JavaMethodInfo[]
  invocations: JavaMethodUse[]
  references: JavaMethodUse[]
}

type ReceiverKind = 'unqualified' | 'this' | 'class' | 'new' | 'unknown'

interface ReceiverResolution {
  kind: ReceiverKind
  staticOnly: boolean
  receiverName?: string | null
}

const UNSUPPORTED_RECEIVER = 'Could not resolve every method call safely.'
const CURSOR_ERROR = 'Place the cursor on a method declaration or same-file call.'
const AMBIGUOUS_CALL = 'The method call is ambiguous; rename was cancelled.'

function directChildren(node: JavaSyntaxNode): JavaSyntaxNode[] {
  const children: JavaSyntaxNode[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) {
    children.push(child)
  }
  return children
}

function directChild(node: JavaSyntaxNode, name: string): JavaSyntaxNode | null {
  return directChildren(node).find((child) => child.name === name) ?? null
}

function simpleTypeName(source: string, node: JavaSyntaxNode | null): string | null {
  if (!node) return null
  const text = source.slice(node.from, node.to)
  const names = text.replace(/<.*>/gs, '').match(/[A-Za-z_$][\w$]*/g)
  return names?.at(-1) ?? null
}

function ownerForTypeBody(
  source: string,
  node: JavaSyntaxNode,
  parent: JavaSyntaxNode | null,
): JavaOwner {
  if (parent && ['ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration'].includes(parent.name)) {
    const definition = directChild(parent, 'Definition')
    return {
      from: node.from,
      to: node.to,
      className: definition ? source.slice(definition.from, definition.to) : null,
    }
  }
  if (parent?.name === 'ObjectCreationExpression') {
    const type = directChildren(parent).find((child) => (
      child.name === 'TypeName' || child.name === 'ScopedTypeName' || child.name === 'GenericType'
    )) ?? null
    return {
      from: node.from,
      to: node.to,
      className: simpleTypeName(source, type),
    }
  }
  return { from: node.from, to: node.to, className: null }
}

function sameOwner(left: JavaOwner | null, right: JavaOwner | null): boolean {
  return left !== null && right !== null && left.from === right.from && left.to === right.to
}

function nestedOwner(owner: JavaOwner | null, outer: JavaOwner | null): boolean {
  return owner !== null && outer !== null
    && outer.from < owner.from
    && owner.to < outer.to
}

function methodParameters(node: JavaSyntaxNode): { count: number, varargs: boolean } {
  const parameters = directChild(node, 'FormalParameters')
  if (!parameters) return { count: 0, varargs: false }
  const entries = directChildren(parameters).filter((child) => (
    child.name === 'FormalParameter' || child.name === 'SpreadParameter'
  ))
  return {
    count: entries.length,
    varargs: entries.some((entry) => entry.name === 'SpreadParameter'),
  }
}

function isStaticMethod(node: JavaSyntaxNode): boolean {
  const modifiers = directChild(node, 'Modifiers')
  return Boolean(modifiers && directChild(modifiers, 'static'))
}

function methodNameNode(node: JavaSyntaxNode): JavaSyntaxNode | null {
  return directChild(node, 'Definition')
}

function useNameNode(node: JavaSyntaxNode, kind: 'MethodName' | 'MethodReference'): JavaSyntaxNode | null {
  const parent = directChild(node, kind)
  if (parent) return directChild(parent, 'Identifier') ?? parent
  const children = directChildren(node)
  return [...children].reverse().find((child) => child.name === 'Identifier') ?? null
}

function analyzeJavaSource(state: EditorState, bodies: readonly string[]): JavaSourceAnalysis {
  const source = state.doc.toString()
  const methods: JavaMethodInfo[] = []
  const invocations: JavaMethodUse[] = []
  const references: JavaMethodUse[] = []
  const root = syntaxTree(state).topNode

  const walk = (
    node: JavaSyntaxNode,
    owner: JavaOwner | null,
    parent: JavaSyntaxNode | null,
  ): void => {
    const nextOwner = bodies.includes(node.name)
      ? ownerForTypeBody(source, node, parent)
      : owner
    if (node.name === 'MethodDeclaration') {
      const name = methodNameNode(node)
      if (name) {
        const parameters = methodParameters(node)
        methods.push({
          name: state.doc.sliceString(name.from, name.to),
          from: name.from,
          to: name.to,
          owner,
          parameterCount: parameters.count,
          varargs: parameters.varargs,
          static: isStaticMethod(node),
        })
      }
    } else if (node.name === 'MethodInvocation') {
      const name = useNameNode(node, 'MethodName')
      if (name) {
        invocations.push({
          name: state.doc.sliceString(name.from, name.to),
          from: name.from,
          to: name.to,
          owner,
          node,
        })
      }
    } else if (node.name === 'MethodReference') {
      const name = useNameNode(node, 'MethodReference')
      if (name) {
        references.push({
          name: state.doc.sliceString(name.from, name.to),
          from: name.from,
          to: name.to,
          owner,
          node,
        })
      }
    }
    for (const child of directChildren(node)) {
      walk(child, nextOwner, node)
    }
  }
  walk(root, null, null)
  return { methods, invocations, references }
}

function sourceState(source: string): EditorState | null {
  const state = EditorState.create({ doc: source, extensions: [java()] })
  return completeAnalysisState(state)
}

function completeAnalysisState(state: EditorState): EditorState | null {
  if (!ensureSyntaxTree(state, state.doc.length, 1000)) return null
  // ensureSyntaxTree advances the mutable parse context, while syntaxTree
  // reads the immutable tree published on the state field. Publish the
  // completed context before walking it, or a large document can expose only
  // the initial viewport and silently omit later references.
  const parsedState = state.update({}).state
  return syntaxTree(parsedState).length >= parsedState.doc.length ? parsedState : null
}

function analysisState(sourceOrState: string | EditorState): EditorState | null {
  if (typeof sourceOrState === 'string') return sourceState(sourceOrState)
  return completeAnalysisState(sourceOrState)
}

function methodAtPosition(methods: readonly JavaMethodInfo[], position: number): JavaMethodInfo | null {
  return methods.find((method) => method.from <= position && position <= method.to) ?? null
}

function useAtPosition(uses: readonly JavaMethodUse[], position: number): JavaMethodUse | null {
  return uses.find((use) => use.from <= position && position <= use.to) ?? null
}

function methodArgumentCount(node: JavaSyntaxNode): number | null {
  const argumentsNode = directChild(node, 'ArgumentList')
  if (!argumentsNode) return null
  return directChildren(argumentsNode).filter((child) => (
    child.name !== '(' && child.name !== ')' && child.name !== ','
  )).length
}

function methodMatchesCall(method: JavaMethodInfo, argumentCount: number | null): boolean {
  if (argumentCount === null) return true
  return method.varargs
    ? argumentCount >= Math.max(0, method.parameterCount - 1)
    : method.parameterCount === argumentCount
}

function methodCandidates(
  analysis: JavaSourceAnalysis,
  name: string,
  owner: JavaOwner | null,
  argumentCount: number | null,
  staticOnly: boolean,
): JavaMethodInfo[] {
  return analysis.methods.filter((method) => (
    sameOwner(method.owner, owner)
      && method.name === name
      && (!staticOnly || method.static)
      && methodMatchesCall(method, argumentCount)
  ))
}

function receiverResolution(
  source: string,
  node: JavaSyntaxNode,
  owner: JavaOwner | null,
): ReceiverResolution {
  const children = directChildren(node)
  const methodName = directChild(node, 'MethodName')
  const nameIndex = methodName
    ? children.findIndex((child) => child.from === methodName.from && child.to === methodName.to)
    : -1
  const meaningful = children.slice(0, nameIndex).filter((child) => (
    child.name !== '.' && child.name !== 'TypeArguments'
  ))
  if (meaningful.length === 0) return { kind: 'unqualified', staticOnly: false }
  if (meaningful.length === 1 && meaningful[0]?.name === 'this') {
    return { kind: 'this', staticOnly: false }
  }
  if (meaningful.length === 1 && meaningful[0]?.name === 'ObjectCreationExpression') {
    const type = directChildren(meaningful[0]).find((child) => (
      child.name === 'TypeName' || child.name === 'ScopedTypeName' || child.name === 'GenericType'
    )) ?? null
    const receiverName = simpleTypeName(source, type)
    return receiverName === owner?.className
      ? { kind: 'new', staticOnly: false, receiverName }
      : { kind: 'unknown', staticOnly: false, receiverName }
  }
  if (meaningful.length === 1 && owner?.className) {
    const receiver = meaningful[0]
    const receiverName = receiver.name === 'Identifier' || receiver.name === 'TypeName' || receiver.name === 'ScopedTypeName'
      || receiver.name === 'GenericType'
      ? simpleTypeName(source, receiver)
      : null
    if (receiverName === owner.className) return { kind: 'class', staticOnly: true, receiverName }
    return { kind: 'unknown', staticOnly: false, receiverName }
  }
  return { kind: 'unknown', staticOnly: false }
}

function referenceResolution(
  source: string,
  node: JavaSyntaxNode,
  owner: JavaOwner | null,
): ReceiverResolution {
  const children = directChildren(node)
  const nameNode = children.at(-1)
  const nameIndex = nameNode ? children.length - 1 : -1
  const meaningful = children.slice(0, nameIndex).filter((child) => child.name !== '::')
  if (meaningful.length === 0) return { kind: 'unqualified', staticOnly: false }
  if (meaningful.length === 1 && meaningful[0]?.name === 'this') {
    return { kind: 'this', staticOnly: false }
  }
  if (meaningful.length === 1 && owner?.className) {
    const receiverName = simpleTypeName(source, meaningful[0])
    if (receiverName === owner.className) {
      return { kind: 'class', staticOnly: true, receiverName }
    }
    return { kind: 'unknown', staticOnly: false, receiverName }
  }
  return { kind: 'unknown', staticOnly: false }
}

/**
 * The same-file class of a use's explicit receiver; 'implicit' for an
 * unqualified or `this` use, and null when the receiver cannot be resolved.
 */
function typedReceiver(
  types: JavaReceiverTypes,
  use: JavaMethodUse,
  reference: boolean,
): JavaReceiverClass | 'implicit' | null {
  const children = directChildren(use.node)
  const end = reference ? children.length - 1 : children.findIndex((child) => child.name === 'MethodName')
  if (end < 0) return null
  const receivers = children.slice(0, end).filter((child) => !['.', '::', 'TypeArguments'].includes(child.name))
  if (receivers.length === 0 || (receivers.length === 1 && receivers[0]?.name === 'this')) return 'implicit'
  return receivers.length === 1 && receivers[0] ? types.receiverClass(receivers[0]) : null
}

function classOwner(receiver: JavaReceiverClass): JavaOwner {
  return { from: receiver.body.from, to: receiver.body.to, className: null }
}

function selectedMethod(
  source: string,
  analysis: JavaSourceAnalysis,
  position: number,
  types: JavaReceiverTypes | null,
): { method: JavaMethodInfo, selected: JavaMethodUse | null } | JavaMethodRenameFailure {
  const declaration = methodAtPosition(analysis.methods, position)
  if (declaration) return { method: declaration, selected: null }

  const invocation = useAtPosition(analysis.invocations, position)
  const reference = invocation ? null : useAtPosition(analysis.references, position)
  const use = invocation ?? reference
  if (!use) return { reason: CURSOR_ERROR }
  const argumentCount = reference ? null : methodArgumentCount(use.node)
  const typed = types ? typedReceiver(types, use, Boolean(reference)) : 'implicit'
  if (typed === null) return { reason: UNSUPPORTED_RECEIVER }
  let candidates: JavaMethodInfo[]
  if (typed === 'implicit') {
    const receiver = reference
      ? referenceResolution(source, use.node, use.owner)
      : receiverResolution(source, use.node, use.owner)
    if (receiver.kind === 'unknown') return { reason: UNSUPPORTED_RECEIVER }
    candidates = methodCandidates(analysis, use.name, use.owner, argumentCount, receiver.staticOnly)
  } else {
    candidates = methodCandidates(analysis, use.name, classOwner(typed), argumentCount, typed.static)
  }
  if (candidates.length !== 1) {
    return { reason: candidates.length > 1 ? AMBIGUOUS_CALL : UNSUPPORTED_RECEIVER }
  }
  const method = candidates[0]
  if (!method) return { reason: UNSUPPORTED_RECEIVER }
  return { method, selected: use }
}

/**
 * Whether the target's name is declared or used in a type related to its
 * owner by same-file inheritance. Such a name may be an override or an
 * inherited call, so the rename cannot leave it behind or rename it alone.
 */
function inheritedName(
  analysis: JavaSourceAnalysis,
  target: JavaMethodInfo,
  related: readonly JavaSyntaxNode[],
): boolean {
  const owner = target.owner
  if (related.length === 0) return false
  // The innermost of the owner and its related bodies decides where a
  // position belongs, so a related class nested in the owner still counts.
  const inRelated = (position: number): boolean => {
    let innermost: { from: number, to: number } | null = owner && owner.from <= position && position < owner.to ? owner : null
    let relatedBody = false
    for (const body of related) {
      if (body.from <= position && position < body.to
        && (!innermost || body.to - body.from < innermost.to - innermost.from)) {
        innermost = body
        relatedBody = true
      }
    }
    return relatedBody
  }
  return [...analysis.methods, ...analysis.invocations, ...analysis.references]
    .some((item) => item.name === target.name && item.from !== target.from && inRelated(item.from))
}

function relatedReferences(
  source: string,
  analysis: JavaSourceAnalysis,
  target: JavaMethodInfo,
  types: JavaReceiverTypes | null,
): JavaMethodRenameResult {
  const ranges: JavaMethodRenameRange[] = [{ from: target.from, to: target.to }]
  const uses = [...analysis.invocations, ...analysis.references]
  if (types && inheritedName(analysis, target, types.relatedBodies(target.owner?.from ?? null))) {
    return { reason: UNSUPPORTED_RECEIVER }
  }
  for (const use of uses) {
    if (use.name !== target.name) continue
    const typed = types ? typedReceiver(types, use, analysis.references.includes(use)) : 'implicit'
    if (typed === null) return { reason: UNSUPPORTED_RECEIVER }
    if (typed !== 'implicit') {
      if (!sameOwner(classOwner(typed), target.owner)) {
        // Another same-file class owns a different method unless inheritance
        // between same-file types could make it this one or an override.
        if (typed.inheritance || types?.inheritance(target.owner?.from ?? null)) {
          return { reason: UNSUPPORTED_RECEIVER }
        }
        continue
      }
      const argumentCount = analysis.references.includes(use) ? null : methodArgumentCount(use.node)
      const candidates = methodCandidates(analysis, use.name, target.owner, argumentCount, typed.static)
      if (candidates.length === 0) return { reason: UNSUPPORTED_RECEIVER }
      if (candidates.length > 1) return { reason: AMBIGUOUS_CALL }
      if (candidates[0]?.from === target.from) ranges.push({ from: use.from, to: use.to })
      continue
    }
    if (!sameOwner(use.owner, target.owner)) {
      const reference = analysis.references.includes(use)
      const receiver = reference
        ? referenceResolution(source, use.node, use.owner)
        : receiverResolution(source, use.node, use.owner)
      // A fully-qualified reference to the target class is safe to resolve
      // across sibling classes. Occurrence highlighting does not resolve
      // variable receivers, so those remain conservative failures.
      if (receiver.receiverName === target.owner?.className) {
        const objectCreation = directChildren(use.node).some((child) => child.name === 'ObjectCreationExpression')
        const staticOnly = !objectCreation
        const argumentCount = reference ? null : methodArgumentCount(use.node)
        const candidates = methodCandidates(
          analysis,
          use.name,
          target.owner,
          argumentCount,
          staticOnly,
        )
        if (candidates.length === 0) return { reason: UNSUPPORTED_RECEIVER }
        if (candidates.length > 1) return { reason: AMBIGUOUS_CALL }
        if (candidates[0]?.from === target.from) {
          ranges.push({ from: use.from, to: use.to })
        }
        continue
      }
      if (receiver.kind === 'unknown') return { reason: UNSUPPORTED_RECEIVER }
      // An unqualified call inside a nested/anonymous class can resolve to a
      // lexically enclosing method when that class has no local declaration.
      // Refuse the whole rename rather than silently leaving that reference
      // behind. Explicit `this` calls belong to the nested class and are safe
      // to ignore here.
      if (nestedOwner(use.owner, target.owner)) {
        const argumentCount = reference ? null : methodArgumentCount(use.node)
        const localCandidates = methodCandidates(
          analysis,
          use.name,
          use.owner,
          argumentCount,
          receiver.staticOnly,
        )
        if (receiver.kind === 'unqualified' && localCandidates.length === 0) {
          return { reason: UNSUPPORTED_RECEIVER }
        }
      }
      continue
    }
    const reference = analysis.references.includes(use)
    const receiver = reference
      ? referenceResolution(source, use.node, use.owner)
      : receiverResolution(source, use.node, use.owner)
    if (receiver.kind === 'unknown') return { reason: UNSUPPORTED_RECEIVER }
    const argumentCount = reference ? null : methodArgumentCount(use.node)
    const candidates = methodCandidates(analysis, use.name, use.owner, argumentCount, receiver.staticOnly)
    if (candidates.length === 0) return { reason: UNSUPPORTED_RECEIVER }
    if (candidates.length > 1) return { reason: AMBIGUOUS_CALL }
    if (candidates[0]?.from === target.from) {
      ranges.push({ from: use.from, to: use.to })
    }
  }
  ranges.sort((left, right) => left.from - right.from)
  return { name: target.name, ranges }
}

function planMethodReferences(
  sourceOrState: string | EditorState,
  position: number,
  occurrences: boolean,
): JavaMethodRenameResult {
  const state = analysisState(sourceOrState)
  if (!state) return { reason: 'Could not parse the Java source safely.' }
  const source = state.doc.toString()
  // Rename treats every type body as a member owner; highlighting keeps its
  // class-body-only rule.
  const analysis = analyzeJavaSource(state, occurrences ? ['ClassBody'] : JAVA_TYPE_BODIES)
  const types = occurrences ? null : javaReceiverTypes(source, syntaxTree(state).topNode)
  const selection = selectedMethod(source, analysis, position, types)
  if ('reason' in selection) return selection
  if (types?.recordConflict(selection.method.name)) return { reason: UNSUPPORTED_RECEIVER }
  return relatedReferences(source, analysis, selection.method, types)
}

/**
 * Build a linked-edit selection for a method declaration and its resolvable
 * same-file references. CodeMirror's Java tree supplies argument boundaries,
 * receiver shape, overload arity, and anonymous-class ownership. A receiver
 * links when its class is exact: `this`, `new X()`, a class name, or a
 * variable or field chain declared with a plain same-file class type; a
 * receiver of another unrelated same-file class is left alone. Unresolved
 * references fail the whole operation instead of being silently skipped.
 */
export function planJavaMethodRename(source: string, position: number): JavaMethodRenameResult
export function planJavaMethodRename(state: EditorState, position: number): JavaMethodRenameResult
export function planJavaMethodRename(
  sourceOrState: string | EditorState,
  position: number,
): JavaMethodRenameResult {
  return planMethodReferences(sourceOrState, position, false)
}

/** Resolve unqualified, `this` and class-name method uses for passive occurrence highlighting. */
export function planJavaMethodOccurrences(sourceOrState: string | EditorState, position: number): JavaMethodRenameResult {
  return planMethodReferences(sourceOrState, position, true)
}

/** Select the declaration and safe same-file call sites for linked editing. */
export function renameJavaMethod(
  view: EditorView,
  onError?: (message: string) => void,
): boolean {
  const state = view.state
  if (state.selection.ranges.length !== 1) {
    onError?.(CURSOR_ERROR)
    return true
  }
  const position = state.selection.main.head
  const result = planJavaMethodRename(state, position)
  if ('reason' in result) {
    onError?.(result.reason)
    return true
  }
  const ranges: SelectionRange[] = result.ranges.map((range) => (
    EditorSelection.range(range.from, range.to)
  ))
  const mainIndex = Math.max(0, result.ranges.findIndex((range) => (
    range.from <= position && position <= range.to
  )))
  view.dispatch({
    selection: EditorSelection.create(ranges, mainIndex),
    effects: setJavaRenameSession.of(result.ranges),
    scrollIntoView: true,
    userEvent: 'select.renameMethod',
  })
  return true
}

/** Whether `renameJavaSymbol` can rename the symbol at the current cursor. */
export function canRenameJavaSymbol(state: EditorState): boolean {
  if (state.selection.ranges.length !== 1) return false
  const position = state.selection.main.head
  const method = planJavaMethodRename(state, position)
  if (!('reason' in method)) return true
  return method.reason === CURSOR_ERROR && !('reason' in planJavaVariableRename(state, position))
}

/** Select a method or lexical variable declaration and its references. */
export function renameJavaSymbol(view: EditorView, onError?: (message: string) => void): boolean {
  const { state } = view
  if (state.selection.ranges.length !== 1) {
    onError?.('Place the cursor on a method or variable declaration or reference.')
    return true
  }
  const position = state.selection.main.head
  const method = planJavaMethodRename(state, position)
  if (!('reason' in method) || method.reason !== CURSOR_ERROR) {
    return renameJavaMethod(view, onError)
  }
  const result = planJavaVariableRename(state, position)
  if ('reason' in result) {
    onError?.(result.reason)
    return true
  }
  view.dispatch({
    selection: EditorSelection.create(result.ranges.map((range) => (
      EditorSelection.range(range.from, range.to)
    )), Math.max(0, result.ranges.findIndex((range) => (
      range.from <= position && position <= range.to
    )))),
    effects: setJavaRenameSession.of(result.ranges),
    scrollIntoView: true,
    userEvent: 'select.renameVariable',
  })
  return true
}

const setJavaRenameSession = StateEffect.define<readonly JavaMethodRenameRange[] | null>()

/**
 * The linked name ranges of an active rename. They grow with text typed at
 * either edge, and the session ends once a cursor leaves them.
 */
const javaRenameSession = StateField.define<readonly JavaMethodRenameRange[] | null>({
  create: () => null,
  update(ranges, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setJavaRenameSession)) return effect.value
    }
    if (!ranges) return null
    const mapped = tr.docChanged
      ? ranges.map(({ from, to }) => ({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(to, 1) }))
      : ranges
    const selection = tr.newSelection.ranges
    return selection.length === mapped.length
      && selection.every((range, index) => range.from >= mapped[index].from && range.to <= mapped[index].to)
      ? mapped
      : null
  },
})

/** Whether linked rename selections are being edited. */
export function isJavaRenameActive(state: EditorState): boolean {
  return Boolean(state.field(javaRenameSession, false))
}

/** Accept the typed name and leave a single cursor where the rename started. */
export function finishJavaRename(view: EditorView): boolean {
  if (!isJavaRenameActive(view.state)) return false
  view.dispatch({
    selection: EditorSelection.cursor(view.state.selection.main.head),
    effects: setJavaRenameSession.of(null),
    userEvent: 'select',
  })
  return true
}

/** Track rename sessions; Enter accepts the new name instead of splitting every name. */
export const javaRenameExtension = [
  javaRenameSession,
  Prec.highest(keymap.of([{ key: 'Enter', run: finishJavaRename }])),
]
