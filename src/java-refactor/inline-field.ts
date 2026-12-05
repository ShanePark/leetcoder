import { javaLanguage } from '@codemirror/lang-java'
import type { JavaRefactorChange, JavaSyntaxNode } from './types'
import { children, descendants, methodInvocationReceiverText, nearestAncestor, TYPE_NODES, EXPRESSION_NODES } from './syntax'
import { collectDeclarations, collectMethods } from './declarations'
import { inferJavaExpressionType } from './expression-types'
import { javaLibraryMayUnbox } from './library-types'

export interface JavaFieldInliningPlan {
  changes: JavaRefactorChange[]
  name: string
  usageCount: number
}

export type JavaFieldInliningResult = JavaFieldInliningPlan | { reason: string }

type Node = JavaSyntaxNode
interface Binding {
  definition: Node
  scope: Node
  start: number
  field: Node | null
  type: string | null
}

const CLASS_BODIES = new Set(['ClassBody', 'EnumBody', 'InterfaceBody', 'AnnotationTypeBody'])
const CURSOR_ERROR = 'Place the cursor on a field or local variable declaration or reference.'
const RESOLUTION_ERROR = 'Could not resolve every variable reference safely.'
const CONSTANT_ERROR = 'The variable needs a safe initializer with stable primitive or String values.'
const CONSTANT_NODES = new Set([
  'IntegerLiteral', 'FloatingPointLiteral', 'BooleanLiteral', 'CharacterLiteral', 'StringLiteral',
  'TextBlock', 'ParenthesizedExpression', 'BinaryExpression', 'UnaryExpression', 'TernaryExpression',
  'CastExpression', 'PrimitiveType', 'ArithOp', 'BitOp', 'LogicOp', 'CompareOp', 'UnaryOp',
  '(', ')', '?', ':', 'true', 'false', 'LineComment', 'BlockComment',
])

function parameterScope(parameter: Node): Node | null {
  const callable = nearestAncestor(parameter, new Set(['MethodDeclaration', 'ConstructorDeclaration', 'LambdaExpression']))
  return callable?.name === 'LambdaExpression' ? callable
    : callable?.getChild('Block') ?? callable?.getChild('ConstructorBody') ?? null
}

function bindingFor(definition: Node, source: string): Binding | null {
  const parent = definition.parent
  if (!parent) return null
  let scope: Node | null = null
  let start: number | undefined
  let field: Node | null = null
  let declaration = parent
  if (parent.name === 'VariableDeclarator') {
    declaration = parent.parent ?? parent
    if (declaration.name === 'FieldDeclaration') {
      field = declaration
      scope = nearestAncestor(declaration.parent, CLASS_BODIES)
    } else if (declaration.name === 'LocalVariableDeclaration') {
      scope = declaration.parent?.name === 'ForSpec' ? declaration.parent.parent
        : nearestAncestor(declaration.parent, new Set(['Block', 'SwitchBlock', 'ConstructorBody']))
      start = definition.from
    } else if (declaration.name === 'SpreadParameter') {
      scope = parameterScope(declaration)
    }
  } else if (parent.name === 'FormalParameter') {
    scope = parameterScope(parent)
  } else if (parent.name === 'ForSpec' && parent.parent?.name === 'EnhancedForStatement') {
    scope = children(parent.parent).find((node) => node.from >= parent.to) ?? null
  } else if (parent.name === 'CatchFormalParameter') {
    scope = parent.parent?.getChild('Block') ?? null
  } else if (parent.name === 'Resource') {
    const statement = nearestAncestor(parent, new Set(['TryWithResourcesStatement']))
    scope = statement?.getChild('Block') ?? null
    // Resource scope includes subsequent resources and the try body, but not catch/finally.
    start = definition.from
  } else if (['LambdaExpression', 'InferredParameters'].includes(parent.name)) {
    scope = nearestAncestor(parent, new Set(['LambdaExpression']))
  }
  if (!scope) return null
  const type = children(declaration).find((node) => TYPE_NODES.has(node.name))
  const typeText = type ? source.slice(type.from, type.to) + (declaration.name === 'SpreadParameter' ? '[]' : '') : null
  return { definition, scope, start: start ?? scope.from, field, type: typeText }
}

function nameOf(source: string, binding: Binding): string {
  return source.slice(binding.definition.from, binding.definition.to)
}

function lexicalBinding(source: string, bindings: Binding[], name: string, position: number): Binding | null {
  return bindings.filter((binding) => nameOf(source, binding) === name
    && binding.start <= position && position < binding.scope.to)
    .sort((left, right) => left.scope.to - left.scope.from - (right.scope.to - right.scope.from)
      || right.definition.from - left.definition.from)[0] ?? null
}

function className(source: string, body: Node): string | null {
  const definition = body.parent?.getChild('Definition')
  return definition ? source.slice(definition.from, definition.to) : null
}

function identifierReference(node: Node): boolean {
  return node.name === 'Identifier' && !['MethodName', 'MethodReference', 'LabeledStatement', 'BreakStatement', 'ContinueStatement']
    .includes(node.parent?.name ?? '')
}

function fieldBinding(source: string, bindings: Binding[], body: Node, name: string): Binding | null {
  return bindings.find((binding) => binding.field && binding.scope.from === body.from && nameOf(source, binding) === name) ?? null
}

function constantType(
  source: string,
  node: Node,
  referenceType?: (node: Node) => string | null,
  methodType?: (node: Node) => string | null,
): string | null {
  const text = source.slice(node.from, node.to)
  if (node.name === 'Identifier') return referenceType?.(node) ?? null
  if (node.name === 'FieldAccess') {
    const member = children(node).at(-1)
    return member?.name === 'Identifier' ? referenceType?.(member) ?? null : null
  }
  if (node.name === 'MethodInvocation') return methodType?.(node) ?? null
  if (node.name === 'ArrayAccess') {
    const array = children(node)[0]
    const arrayType = array ? constantType(source, array, referenceType, methodType)?.replace(/\s+/g, '') : null
    return arrayType?.endsWith('[]') ? arrayType.slice(0, -2) : null
  }
  if (node.name === 'IntegerLiteral') return /[lL]$/.test(text) ? 'long' : 'int'
  if (node.name === 'FloatingPointLiteral') return /[fF]$/.test(text) ? 'float' : 'double'
  if (node.name === 'CharacterLiteral') return 'char'
  if (['StringLiteral', 'TextBlock'].includes(node.name)) return 'String'
  if (node.name === 'BooleanLiteral') return 'boolean'
  if (node.name === 'CastExpression') {
    const type = children(node).find((part) => part.name === 'PrimitiveType')
    return type ? source.slice(type.from, type.to) : null
  }
  const expressions = children(node).filter((part) => EXPRESSION_NODES.has(part.name) || part.name === 'FieldAccess')
  if (node.name === 'ParenthesizedExpression') return expressions[0] ? constantType(source, expressions[0], referenceType, methodType) : null
  if (node.name === 'UnaryExpression') {
    const type = expressions[0] ? constantType(source, expressions[0], referenceType, methodType) : null
    if (!type) return null
    if (type === 'boolean') return 'boolean'
    return ['byte', 'short', 'char'].includes(type) ? 'int' : type
  }
  if (node.name === 'TernaryExpression' && expressions.length === 3) {
    const left = constantType(source, expressions[1], referenceType, methodType)
    const right = constantType(source, expressions[2], referenceType, methodType)
    return left && left === right && /^(byte|short|char|int|long|float|double|boolean)$/.test(left) ? left : null
  }
  if (node.name !== 'BinaryExpression' || expressions.length !== 2) return null
  const left = constantType(source, expressions[0], referenceType, methodType)
  const right = constantType(source, expressions[1], referenceType, methodType)
  if (!left || !right) return null
  const operator = children(node).find((part) => /Op$/.test(part.name))
  const op = operator ? source.slice(operator.from, operator.to) : ''
  if (['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(op)) return 'boolean'
  if (op === '+' && (left === 'String' || right === 'String')) return 'String'
  if (['&', '|', '^'].includes(op) && left === 'boolean' && right === 'boolean') return 'boolean'
  const numericType = /^(?:byte|short|char|int|long|float|double)$/
  if (!numericType.test(left) || !numericType.test(right)) return null
  if (['<<', '>>', '>>>'].includes(op)) return left === 'long' ? 'long' : 'int'
  for (const type of ['double', 'float', 'long']) if (left === type || right === type) return type
  return 'int'
}

/** Replace reads in this document only; a failed safety check never returns partial edits. */
export function planJavaFieldInlining(source: string, selectionFrom: number, selectionTo = selectionFrom): JavaFieldInliningResult {
  const root = javaLanguage.parser.parse(source).topNode
  const nodes = descendants(root)
  const syntaxErrors = nodes.filter((node) => node.type.isError)
  const syntaxFailure = { reason: 'Fix syntax errors around the variable declaration, initializer, or usages before inlining.' }
  const reliable = (node: Node): boolean => {
    if (syntaxErrors.length === 0) return true
    const reference = identifierReference(node)
    const access = reference && node.parent?.name === 'FieldAccess' && children(node.parent).at(-1)?.from === node.from
      ? node.parent : node
    if (reference && descendants(access).some((part) => part.type.isError)) return false
    if (reference) {
      for (let context = node.parent; context && !['Block', 'ConstructorBody'].includes(context.name)
        && !CLASS_BODIES.has(context.name); context = context.parent) {
        if (descendants(context).some((part) => part.name === 'MethodReference'
          && children(part).some((child) => TYPE_NODES.has(child.name))
          && descendants(part).some((child) => child.type.isError))) return false
        if (context.name === 'ExpressionStatement'
          && children(context).some((part) => part.name === 'TernaryExpression')
          && descendants(context).some((part) => part.type.isError)) return false
      }
    }
    for (let context: Node | null = reference ? null : node; context && !['Block', 'ConstructorBody'].includes(context.name)
      && !CLASS_BODIES.has(context.name); context = context.parent) {
      if (descendants(context).some((part) => {
        if (!part.type.isError) return false
        let branch = part
        while (branch.parent && (branch.parent.name !== context!.name
          || branch.parent.from !== context!.from || branch.parent.to !== context!.to)) branch = branch.parent
        return !(['Block', 'ConstructorBody'].includes(branch.name) || /Statement$/.test(branch.name))
          || (branch.from <= node.from && node.to <= branch.to)
      })) return false
    }
    for (let owner = node.parent; owner; owner = owner.parent) {
      if (!['MethodDeclaration', 'ConstructorDeclaration', 'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'RecordDeclaration'].includes(owner.name)) continue
      if (children(owner).some((part) => !['Block', 'ConstructorBody'].includes(part.name) && !CLASS_BODIES.has(part.name)
        && descendants(part).some((nested) => nested.type.isError))) return false
    }
    return true
  }
  const understoodOccurrences = (name: string, range: { from: number; to: number }): boolean => {
    if (syntaxErrors.length === 0) return true
    for (const token of source.matchAll(/[$_\p{ID_Start}][$_\p{ID_Continue}]*/gu)) {
      if (token[0] !== name) continue
      const from = token.index
      const to = from + name.length
      if (from < range.from || to > range.to) continue
      if (nodes.some((node) => ['IntegerLiteral', 'FloatingPointLiteral'].includes(node.name)
        && node.from <= from && to <= node.to
        && !descendants(node).some((part) => part.type.isError))) continue
      if (nodes.some((node) => ['LineComment', 'BlockComment', 'StringLiteral', 'TextBlock', 'CharacterLiteral'].includes(node.name)
        && node.from <= from && to <= node.to
        && !descendants(node).some((part) => part.type.isError)
        && (node.name === 'LineComment' || (node.name === 'BlockComment' ? source.slice(node.from, node.to).endsWith('*/')
          : node.name === 'TextBlock' ? source.slice(node.from, node.to).endsWith('"""')
            : source.slice(node.from, node.to).endsWith(node.name === 'CharacterLiteral' ? "'" : '"'))))) continue
      if (from > 0 && /[0-9]/.test(source[from - 1])) return false
      const parsed = nodes.find((node) => ['Identifier', 'Definition', 'TypeName'].includes(node.name)
        && node.from === from && node.to === to)
      if (!parsed || !reliable(parsed)) return false
    }
    return true
  }
  const definitions = nodes.filter((node) => node.name === 'Definition')
  const bindings = definitions.map((node) => bindingFor(node, source)).filter((binding): binding is Binding => Boolean(binding))
  const bodies = nodes.filter((node) => CLASS_BODIES.has(node.name))
  const selected = nodes.find((node) => (node.name === 'Definition' || identifierReference(node))
    && (selectionFrom === selectionTo ? node.from <= selectionFrom && selectionFrom <= node.to
      : node.from === selectionFrom && node.to === selectionTo))
  if (!selected) return { reason: CURSOR_ERROR }
  const name = source.slice(selected.from, selected.to)
  if (!reliable(selected)) return syntaxFailure

  // Qualified reads resolve by their receiver, never by the spelling of the member alone.
  const resolve = (node: Node): Binding | null | 'ambiguous' => {
    if (node.parent?.name !== 'FieldAccess' || children(node.parent).at(-1)?.from !== node.from) {
      return lexicalBinding(source, bindings, source.slice(node.from, node.to), node.from)
    }
    const access = node.parent
    const receiver = source.slice(access.from, node.from).replace(/\.\s*$/, '').trim()
    let body: Node | null = null
    if (receiver === 'this') body = nearestAncestor(access, CLASS_BODIES)
    else if (/^[$\w]+\.this$/.test(receiver)) {
      const owner = receiver.slice(0, -5)
      for (let current = access.parent; current; current = current.parent) {
        if (CLASS_BODIES.has(current.name) && className(source, current) === owner) { body = current; break }
      }
    } else {
      const matching = bodies.filter((candidate) => className(source, candidate) === receiver)
      if (matching.length === 1 && !lexicalBinding(source, bindings, receiver, access.from)) body = matching[0]
      else {
        const receiverBinding = lexicalBinding(source, bindings, receiver, access.from)
        const typeBodies = bodies.filter((candidate) => className(source, candidate) === receiverBinding?.type)
        if (typeBodies.length === 1) {
          return fieldBinding(source, bindings, typeBodies[0], source.slice(node.from, node.to)) ? 'ambiguous' : null
        }
        return 'ambiguous'
      }
    }
    return body ? fieldBinding(source, bindings, body, source.slice(node.from, node.to)) : 'ambiguous'
  }
  const resolved = selected.name === 'Definition' ? bindings.find((binding) => binding.definition.from === selected.from) : resolve(selected)
  if (!resolved || resolved === 'ambiguous') return { reason: CURSOR_ERROR }
  const target = resolved
  const variable = target.definition.parent!
  const declaration = target.field ?? variable.parent
  if (variable.name !== 'VariableDeclarator' || !declaration
    || !['FieldDeclaration', 'LocalVariableDeclaration'].includes(declaration.name)) {
    return { reason: 'Only initialized fields and block local variables can be inlined.' }
  }
  if (!reliable(declaration)) return syntaxFailure
  if (!target.field && !['Block', 'ConstructorBody'].includes(declaration.parent?.name ?? '')) {
    return { reason: 'Local variables in loop headers or other declaration positions cannot be inlined safely.' }
  }
  const closingBrace = target.scope.getChild('}')
  const occurrenceRange = !target.field && closingBrace?.to === target.scope.to
    ? { from: target.scope.from, to: target.scope.to }
    : { from: 0, to: source.length }
  if (!understoodOccurrences(name, occurrenceRange)) return syntaxFailure
  const ownerName = className(source, target.scope)
  if (target.field && nodes.some((node) => {
    if (node.name !== 'ImportDeclaration' || !children(node).some((part) => part.name === 'static')) return false
    const identifiers = descendants(node).filter((part) => part.name === 'Identifier').map((part) => source.slice(part.from, part.to))
    return (identifiers.at(-2) === ownerName && identifiers.at(-1) === name)
      || (identifiers.at(-1) === ownerName && descendants(node).some((part) => source.slice(part.from, part.to) === '*'))
  })) return { reason: 'A static import may refer to this field; it cannot be resolved safely.' }
  const declaratorDimensions = children(variable).filter((part) => part.name === 'Dimension')
  const type = (target.type?.trim().replace(/\s+/g, '') ?? '') + '[]'.repeat(declaratorDimensions.length)
  const arrayType = /^(?:byte|short|int|long|float|double|char|boolean|String|java\.lang\.String)(?:\[\])+$/.test(type)
  const initializer = children(variable).find((node) => node.from > target.definition.to && node.name !== 'AssignOp'
    && !['LineComment', 'BlockComment', 'Dimension'].includes(node.name))
  // Other declared types can only inline a class instance creation.
  const movesConstruction = !arrayType && !/^(?:byte|short|int|long|float|double|char|boolean|String|java\.lang\.String)$/.test(type)
  if ((movesConstruction && !['ObjectCreationExpression', 'MethodInvocation'].includes(initializer?.name ?? ''))
    || (arrayType && target.field)) return { reason: CONSTANT_ERROR }
  if (!initializer || !children(variable).some((node) => node.name === 'AssignOp')) return { reason: 'The variable has no initializer.' }
  const sourceTypeNames = new Set(definitions.filter((definition) => [
    'ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'RecordDeclaration',
    'AnnotationTypeDeclaration', 'TypeParameter',
  ].includes(definition.parent?.name ?? '')).map((definition) => source.slice(definition.from, definition.to)))
  const imports = nodes.filter((node) => node.name === 'ImportDeclaration')
    .map((node) => source.slice(node.from, node.to).replace(/\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''))
  // The JDK defines no other Math or String, so its wildcard imports cannot change those names.
  const foreignWildcard = (imported: string): boolean => imported.endsWith('.*') && !imported.startsWith('java.')
  const inheritedNamesPossible = (node: Node): boolean => {
    for (let ancestor: Node | null = node; ancestor; ancestor = ancestor.parent) {
      if (!CLASS_BODIES.has(ancestor.name) || !ancestor.parent) continue
      if (!['ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration'].includes(ancestor.parent.name)
        || children(ancestor.parent).some((part) => ['Superclass', 'SuperInterfaces', 'ExtendsInterfaces'].includes(part.name))) return true
    }
    return false
  }
  const standardMath = (receiver: string, invocation: Node): boolean => {
    const rootName = receiver === 'java.lang.Math' ? 'java' : 'Math'
    if (lexicalBinding(source, bindings, rootName, invocation.from) || sourceTypeNames.has(rootName)
      || inheritedNamesPossible(invocation)) return false
    return !imports.some((text) => {
      if (text.startsWith('importstatic')) return text.endsWith(`.${rootName};`) || text.endsWith('.*;')
      const imported = text.slice('import'.length, -1)
      if (receiver === 'java.lang.Math') return imported.endsWith('.java')
      return (imported.endsWith('.Math') && imported !== 'java.lang.Math') || foreignWildcard(imported)
    })
  }
  // Only a non-zero literal divisor keeps the division from throwing wherever it is moved.
  const unsafeDivision = (op: Node): boolean => {
    if (op.name !== 'ArithOp' || !['/', '%'].includes(source.slice(op.from, op.to))) return false
    const divisor = children(op.parent!).find((part) => part.from >= op.to && !['LineComment', 'BlockComment'].includes(part.name))
    if (divisor?.name === 'FloatingPointLiteral') return false
    return divisor?.name !== 'IntegerLiteral'
      || !/[1-9a-f]/i.test(source.slice(divisor.from, divisor.to).replace(/^0[xb]/i, '').replace(/_/g, ''))
  }
  const writesTo = (binding: Binding, ignored?: (reference: Node) => boolean): boolean => nodes.some((reference) => {
    if (!identifierReference(reference) || source.slice(reference.from, reference.to) !== nameOf(source, binding)
      || ignored?.(reference)) return false
    const referenceBinding = resolve(reference)
    if (referenceBinding !== 'ambiguous' && referenceBinding?.definition.from !== binding.definition.from) return false
    let expression = reference.parent?.name === 'FieldAccess' && children(reference.parent).at(-1)?.from === reference.from
      ? reference.parent : reference
    while (expression.parent?.name === 'ParenthesizedExpression') expression = expression.parent
    return expression.parent?.name === 'UpdateExpression'
      || (expression.parent?.name === 'AssignmentExpression' && children(expression.parent)[0]?.from === expression.from)
  })
  const canMoveToAdjacentArgument = (): boolean => {
    if (target.field || ['String', 'java.lang.String'].includes(type)
      || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1
      || descendants(initializer).some((part) => ['AssignmentExpression', 'UpdateExpression'].includes(part.name))) return false
    const references = nodes.filter((part) => identifierReference(part) && source.slice(part.from, part.to) === name
      && resolve(part) === target)
    if (references.length !== 1) return false
    let argument = references[0]
    while (argument.parent?.name === 'ParenthesizedExpression') argument = argument.parent
    const argumentsNode = argument.parent
    const invocation = argumentsNode?.parent
    if (argumentsNode?.name !== 'ArgumentList' || invocation?.name !== 'MethodInvocation'
      || children(argumentsNode).filter((part) => EXPRESSION_NODES.has(part.name)).length !== 1
      || children(argumentsNode).some((part) => part.name === ',')) return false
    const statement = invocation.parent
    const siblings = children(declaration.parent!).filter((part) => !['LineComment', 'BlockComment'].includes(part.name))
    if (statement?.name !== 'ExpressionStatement' || statement.parent?.from !== declaration.parent?.from
      || siblings[siblings.findIndex((part) => part.from === declaration.from) + 1]?.from !== statement.from) return false
    const receiver = children(invocation)[0]
    if (receiver?.name !== 'Identifier' || children(invocation)[1]?.name !== '.') return false
    const receiverBinding = resolve(receiver)
    // Reading a local receiver has no effects, and calls cannot reassign that local.
    return Boolean(receiverBinding && receiverBinding !== 'ambiguous' && !receiverBinding.field
      && receiverBinding.definition.from !== target.definition.from)
  }
  const dependencies = new Map<number, Binding>()
  let dependencySyntaxError = false
  const proofResults = new Map<number, boolean>()
  const constantResults = new Map<number, boolean>()
  const stable = (binding: Binding, visiting: Set<number>): boolean => {
    if (visiting.has(binding.definition.from)) return false
    const cached = proofResults.get(binding.definition.from)
    if (cached !== undefined) return cached
    proofResults.set(binding.definition.from, false)
    const variableNode = binding.definition.parent
    const declarationNode = binding.field ?? variableNode?.parent
    if (variableNode?.name !== 'VariableDeclarator' || !declarationNode
      || !['FieldDeclaration', 'LocalVariableDeclaration'].includes(declarationNode.name)
      || !binding.type || !/^(?:byte|short|int|long|float|double|char|boolean|String|java\.lang\.String)$/.test(binding.type.trim())
      || source.slice(binding.definition.to, variableNode.to).match(/^\s*\[/)) return false
    const dependencyClosingBrace = binding.scope.getChild('}')
    const dependencyRange = binding.field ? occurrenceRange
      : dependencyClosingBrace?.to === binding.scope.to
        ? { from: binding.scope.from, to: binding.scope.to } : { from: 0, to: source.length }
    if (!reliable(declarationNode) || !understoodOccurrences(nameOf(source, binding), dependencyRange)) {
      dependencySyntaxError = true
      return false
    }
    const modifiersNode = declarationNode.getChild('Modifiers')
    const dependencyFinal = Boolean(modifiersNode && children(modifiersNode).some((part) => part.name === 'final'))
    if (!dependencyFinal && (binding.field || ['String', 'java.lang.String'].includes(binding.type.trim()))) return false
    const value = children(variableNode).find((part) => part.from > binding.definition.to && part.name !== 'AssignOp'
      && !['LineComment', 'BlockComment'].includes(part.name))
    if (!value || !children(variableNode).some((part) => part.name === 'AssignOp')
      || descendants(value).some(unsafeDivision)) return false
    if (writesTo(binding)) return false
    const next = new Set(visiting).add(binding.definition.from)
    const result = stableExpression(value, next)
    if (!result) return false
    const constant = dependencyFinal && compileConstant(value)
    if (!constant && (binding.field || ['String', 'java.lang.String'].includes(binding.type.trim()))) return false
    constantResults.set(binding.definition.from, constant)
    proofResults.set(binding.definition.from, true)
    return true
  }
  const stableExpression = (expression: Node, visiting: Set<number>): boolean => descendants(expression).every((part) => {
    if (CONSTANT_NODES.has(part.name)) return true
    if (part.name !== 'Identifier' || target.field) return false
    const binding = resolve(part)
    if (!binding || binding === 'ambiguous') return false
    const owner = nearestAncestor(part, CLASS_BODIES)
    if (binding.field && owner?.from !== binding.scope.from && owner?.parent
      && (owner.parent.name === 'ObjectCreationExpression'
        || children(owner.parent).some((child) => ['Superclass', 'SuperInterfaces'].includes(child.name)))) return false
    return stable(binding, visiting)
  })
  const compileConstant = (expression: Node): boolean => descendants(expression).filter((part) => part.name === 'Identifier').every((reference) => {
    const binding = resolve(reference)
    return Boolean(binding && binding !== 'ambiguous' && constantResults.get(binding.definition.from))
  })
  // Calls that only read a String or compute a standard Math result; returns their arguments.
  const pureCallArguments = (invocation: Node): Node[] | null => {
    const method = invocation.getChild('MethodName')
    const argumentsNode = invocation.getChild('ArgumentList')
    if (!method || !argumentsNode) return null
    const name = source.slice(method.from, method.to)
    const values = children(argumentsNode).filter((part) => !['(', ')', ',', 'LineComment', 'BlockComment'].includes(part.name))
    const receiver = source.slice(invocation.from, method.from).replace(/\s|\.$/g, '')
    if (['Math', 'java.lang.Math'].includes(receiver) && standardMath(receiver, invocation)) {
      return (name === 'abs' && values.length === 1) || (['min', 'max'].includes(name) && values.length === 2) ? values : null
    }
    const parts = children(invocation)
    if (parts[0]?.name !== 'Identifier' || parts[1]?.name !== '.' || !standardStringReceiver(parts[0])) return null
    return (name === 'length' && values.length === 0) || (name === 'charAt' && values.length === 1) ? values : null
  }
  // Reads of locals, parameters, array elements, and array lengths; evaluating them cannot change program state.
  const readsOnly = (node: Node, calls: boolean): boolean => {
    if (['LineComment', 'BlockComment'].includes(node.name)) return true
    if (calls && node.name === 'MethodInvocation') return pureCallArguments(node)?.every((part) => readsOnly(part, calls)) ?? false
    if (node.name === 'Identifier') {
      const binding = resolve(node)
      return Boolean(binding && binding !== 'ambiguous' && !binding.field
        && binding.definition.from !== target.definition.from && reliable(node))
    }
    if (node.name === 'FieldAccess') {
      const parts = children(node)
      const member = parts.at(-1)
      return parts.length === 3 && parts[1].name === '.' && member?.name === 'Identifier'
        && source.slice(member.from, member.to) === 'length' && readsOnly(parts[0], calls)
    }
    if (node.name === 'ArithOp' && ['/', '%'].includes(source.slice(node.from, node.to))) return calls && !unsafeDivision(node)
    return (CONSTANT_NODES.has(node.name) || ['ArrayAccess', '[', ']'].includes(node.name)) && children(node).every((part) => readsOnly(part, calls))
  }
  const effectFreeRead = (node: Node): boolean => readsOnly(node, false)
  const targetReferences = (): Node[] => nodes.filter((part) => identifierReference(part) && source.slice(part.from, part.to) === name
    && resolve(part) === target)
  const sameNode = (left: Node, right: Node): boolean => left.from === right.from && left.to === right.to && left.name === right.name
  const nextStatementAfterDeclaration = (statement: Node): boolean => {
    const siblings = children(declaration.parent!).filter((part) => !['LineComment', 'BlockComment'].includes(part.name))
    return statement.parent?.from === declaration.parent?.from
      && siblings[siblings.findIndex((part) => part.from === declaration.from) + 1]?.from === statement.from
  }
  // Whatever the statement evaluates before the use must not be able to change what the moved reads see.
  const onlyReadsBeforeUse = (reference: Node, statement: Node, isAllowed: (part: Node, parent: Node) => boolean): boolean => {
    for (let current = reference; !sameNode(current, statement); current = current.parent!) {
      const parent = current.parent!
      if (!children(parent).filter((part) => part.to <= current.from).every((part) => isAllowed(part, parent))) return false
    }
    return true
  }
  const quietDeclarator = (declarator: Node): boolean => children(declarator)
    .filter((child) => !['Definition', 'AssignOp', 'Dimension', 'LineComment', 'BlockComment'].includes(child.name))
    .every((value) => effectFreeRead(value) || (value.name === 'ArrayCreationExpression' && !value.getChild('ArrayInitializer')
      && children(value).filter((child) => child.name === 'Dimension').every((dimension) => children(dimension).every(effectFreeRead))))
  const quietDeclaration = (declared: Node): boolean => children(declared).filter((part) => part.name === 'VariableDeclarator').every(quietDeclarator)
  const allowedBeforeMovedRead = (part: Node, parent: Node): boolean => {
    if (['(', ')', ',', '.', ';', '{', 'return', 'this', 'new', 'if', 'for', 'while', 'MethodName', 'AssignOp', 'UpdateOp', 'Definition', 'Modifiers'].includes(part.name)) return true
    if (TYPE_NODES.has(part.name)) {
      // Creating a source type can run its static initializer before the moved read.
      return parent.name !== 'ObjectCreationExpression' || !sourceTypeNames.has(source.slice(part.from, part.to).split('<')[0].trim())
    }
    if (part.name === 'Dimension') return children(part).every(effectFreeRead)
    if (part.name === 'LocalVariableDeclaration') return quietDeclaration(part)
    if (part.name === 'VariableDeclarator') return sameNode(parent, declaration) || quietDeclarator(part)
    if (parent.name === 'MethodInvocation' && part.from === parent.from) {
      const receiver = source.slice(part.from, part.to).replace(/\s/g, '')
      if (['Math', 'java.lang.Math'].includes(receiver) && standardMath(receiver, parent)) return true
    }
    return readsOnly(part, true)
  }
  const USE_CONTEXTS = new Set([
    'ArgumentList', 'ArrayAccess', 'ArrayCreationExpression', 'ArrayInitializer', 'AssignmentExpression', 'BinaryExpression',
    'CastExpression', 'Dimension', 'ExpressionStatement', 'FieldAccess', 'IfStatement', 'InstanceofExpression',
    'LocalVariableDeclaration', 'MethodInvocation', 'ObjectCreationExpression', 'ParenthesizedExpression', 'ReturnStatement',
    'TernaryExpression', 'UnaryExpression', 'UpdateExpression', 'VariableDeclarator',
  ])
  // True only when running the statement always evaluates this use.
  const runsWithStatement = (reference: Node, statement: Node, repeatable: boolean): boolean => {
    for (let current = reference; !sameNode(current, statement); current = current.parent!) {
      const parent = current.parent
      if (!parent) return false
      if (repeatable && parent.name === 'WhileStatement') {
        if (current.name !== 'ParenthesizedExpression') return false
        continue
      }
      if (repeatable && parent.name === 'ForStatement') {
        if (current.name !== 'ForSpec') return false
        continue
      }
      if (repeatable && parent.name === 'ForSpec') {
        // Initializer and first condition always run; the update clause does not.
        const lastSemicolon = children(parent).filter((part) => part.name === ';').at(-1)
        if (lastSemicolon && current.from >= lastSemicolon.to) return false
        continue
      }
      if (!USE_CONTEXTS.has(parent.name)) return false
      const first = children(parent).find((part) => !['LineComment', 'BlockComment'].includes(part.name))
      if ((parent.name === 'TernaryExpression' || (parent.name === 'BinaryExpression' && children(parent).some((part) => part.name === 'LogicOp')))
        && first?.from !== current.from) return false
      if (parent.name === 'IfStatement' && current.name !== 'ParenthesizedExpression') return false
      if (parent.name === 'AssignmentExpression') {
        const assignOp = parent.getChild('AssignOp')
        if (parent.parent?.name !== 'ExpressionStatement' || !assignOp || assignOp.to > current.from
          || (!repeatable && source.slice(assignOp.from, assignOp.to) !== '=')) return false
      }
      if (parent.name === 'UpdateExpression' && (current.name !== 'ArrayAccess' || parent.parent?.name !== 'ExpressionStatement')) return false
    }
    return true
  }
  // Reads of a local computed by a call or a nested write stay refused, as for other dependency initializers.
  const computedByEffect = (binding: Binding): boolean => {
    const value = binding.definition.parent
    return value?.name === 'VariableDeclarator' && descendants(value).some((part) =>
      (part.name === 'MethodInvocation' && !pureCallArguments(part))
      || ['ObjectCreationExpression', 'AssignmentExpression', 'UpdateExpression'].includes(part.name))
  }
  // An enclosing for header runs between iterations, never while the declaring block is active.
  const changesDuringDeclaration = (binding: Binding): boolean => writesTo(binding, (reference) => {
    const forSpec = nearestAncestor(reference, new Set(['ForSpec']))
    return Boolean(forSpec?.parent?.name === 'ForStatement' && forSpec.to <= declaration.from && declaration.to <= forSpec.parent.to)
  })
  const readsEffectResult = (): boolean => descendants(initializer).filter(identifierReference).some((reference) => {
    const binding = resolve(reference)
    return binding && binding !== 'ambiguous' && computedByEffect(binding)
  })
  const movesToNextStatement = (isAllowed: (part: Node, parent: Node) => boolean): boolean => {
    const references = targetReferences()
    if (references.length !== 1) return false
    let statement = references[0]
    while (statement.parent && !sameNode(statement.parent, declaration.parent!)) statement = statement.parent
    return nextStatementAfterDeclaration(statement) && runsWithStatement(references[0], statement, false)
      && onlyReadsBeforeUse(references[0], statement, isAllowed)
  }
  const canMoveReadToNextStatement = (): boolean => {
    if (target.field || ['String', 'java.lang.String'].includes(type)
      || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1
      || !readsOnly(initializer, true) || readsEffectResult()) return false
    return movesToNextStatement(allowedBeforeMovedRead)
  }
  // The constructor may write the heap but not locals, and anything that throws first would skip its effects.
  const allowedBeforeConstruction = (part: Node, parent: Node): boolean => allowedBeforeMovedRead(part, parent)
    // An array store checks its target only after evaluating the right side, so only its subexpressions run first.
    && (parent.name === 'AssignmentExpression' && part.name === 'ArrayAccess' ? children(part) : [part])
      .every((value) => !descendants(value).some((nested) => ['ArrayAccess', 'FieldAccess', 'MethodInvocation'].includes(nested.name)))
  const canMoveConstruction = (): boolean => {
    const parts = children(initializer).filter((part) => !['LineComment', 'BlockComment'].includes(part.name))
    const created = parts[1] && TYPE_NODES.has(parts[1].name) ? source.slice(parts[1].from, parts[1].to).replace(/\s+/g, '') : null
    const argumentsNode = parts[2]
    // A different declared type could change overload resolution or generic inference at the use.
    if (target.field || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1
      || parts.length !== 3 || parts[0].name !== 'new' || argumentsNode.name !== 'ArgumentList'
      || !created || (type !== 'var' && created !== type) || created.includes('<>')
      || definitions.some((definition) => definition.parent?.name === 'EnumDeclaration' && source.slice(definition.from, definition.to) === created)
      || !children(argumentsNode).filter((part) => !['(', ')', ','].includes(part.name)).every((part) => readsOnly(part, true))
      || readsEffectResult()) return false
    return movesToNextStatement(allowedBeforeConstruction)
  }
  // A call may run any code, so it moves like a construction: used once in the
  // next statement, after nothing but local reads, and with the declared type
  // so the use resolves the same members.
  const canMoveCall = (): boolean => {
    if (target.field || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1
      || descendants(initializer).some((part) => ['AssignmentExpression', 'UpdateExpression'].includes(part.name))) return false
    // A boxed element moved into a primitive use could change overloads such as `list.remove(v)` and `==`.
    const method = initializer.getChild('MethodName')
    if (!movesConstruction && (!method || (methodInvocationReceiverText(source, initializer) !== ''
      && javaLibraryMayUnbox(source.slice(method.from, method.to))))) return false
    if (type !== 'var') {
      const methods = collectMethods(source, root)
      const inferred = inferJavaExpressionType(source, initializer, collectDeclarations(source, root, methods), methods)
      if (inferred?.replace(/\s+/g, '') !== type) return false
    }
    return movesToNextStatement(allowedBeforeConstruction)
  }
  const immutableRead = (node: Node): boolean => {
    if (['LineComment', 'BlockComment'].includes(node.name)) return true
    if (node.name === 'Identifier') {
      const binding = resolve(node)
      if (!binding || binding === 'ambiguous' || binding.field || binding.definition.from === target.definition.from
        || !/^(?:byte|short|int|long|float|double|char|boolean)$/.test(binding.type?.trim() ?? '')
        || source.slice(binding.definition.to, binding.definition.parent?.to).match(/^\s*\[/)) return false
      return !computedByEffect(binding) && !changesDuringDeclaration(binding)
        && reliable(binding.definition) && understoodOccurrences(nameOf(source, binding), { from: binding.scope.from, to: binding.scope.to })
    }
    if (node.name === 'FieldAccess') {
      const parts = children(node)
      const member = parts.at(-1)
      const binding = parts[0]?.name === 'Identifier' ? resolve(parts[0]) : null
      return parts.length === 3 && member?.name === 'Identifier' && source.slice(member.from, member.to) === 'length'
        && Boolean(binding && binding !== 'ambiguous' && !binding.field && arrayBinding(binding)
          && reliable(binding.definition) && !writesTo(binding))
    }
    if (node.name === 'MethodInvocation') {
      const receiver = children(node)[0]
      const binding = receiver?.name === 'Identifier' ? resolve(receiver) : null
      // String contents never change, but a reassigned variable would read another String.
      if (binding && (binding === 'ambiguous' || writtenWhileUsed(binding))) return false
      return pureCallArguments(node)?.every(immutableRead) ?? false
    }
    if (unsafeDivision(node)) return false
    return CONSTANT_NODES.has(node.name) && children(node).every(immutableRead)
  }
  // A write between the declaration and its last use, or after it in a loop that returns to a use.
  const writtenWhileUsed = (binding: Binding): boolean => {
    const uses = targetReferences()
    const lastUse = Math.max(declaration.to, ...uses.map((use) => use.from))
    const loops = new Set(['ForStatement', 'EnhancedForStatement', 'WhileStatement', 'DoStatement'])
    return writesTo(binding, (reference) => {
      if (reference.from < declaration.to) return true
      if (reference.from < lastUse) return false
      for (let loop = nearestAncestor(reference, loops); loop; loop = nearestAncestor(loop.parent, loops)) {
        const holdsDeclaration = loop.from <= declaration.from && declaration.to <= loop.to
        if (!holdsDeclaration && uses.some((use) => loop!.from <= use.from && use.to <= loop!.to)) return false
      }
      return true
    })
  }
  const arrayBinding = (binding: Binding): boolean => Boolean(binding.type?.trim().endsWith('[]'))
    || Boolean(source.slice(binding.definition.to, binding.definition.parent?.to).match(/^\s*\[/))
  // Array lengths and String contents cannot change, so any number of uses read the same value.
  const canRepeatImmutableRead = (): boolean => {
    if (target.field || ['String', 'java.lang.String'].includes(type) || !immutableRead(initializer)) return false
    const references = targetReferences()
    if (references.some((reference) => {
      for (let current = reference; current.parent; current = current.parent) {
        if (current.parent.name === 'AssignmentExpression' && children(current.parent)[0]?.from === current.from) return true
      }
      return false
    })) return false
    // A use captured by a lambda or class needs every read to stay effectively final after inlining.
    const captured = references.some((reference) => nearestAncestor(reference, new Set(['LambdaExpression', 'ClassBody']))?.from !== nearestAncestor(variable, new Set(['LambdaExpression', 'ClassBody']))?.from)
    if (captured && descendants(initializer).filter(identifierReference).some((reference) => {
      const binding = resolve(reference)
      return binding && binding !== 'ambiguous' && writesTo(binding)
    })) return false
    // A failing read such as `s.charAt(i)` may now throw later, after statements
    // that used to run first; the value read is the same either way.
    return true
  }
  const canMoveArrayInitializer = (): boolean => {
    if (!arrayType || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1) return false
    const array = initializer.name === 'ArrayInitializer' ? initializer
      : initializer.name === 'ArrayCreationExpression' ? initializer.getChild('ArrayInitializer') : null
    let sized = false
    if (initializer.name === 'ArrayCreationExpression') {
      const creationType = children(initializer).find((part) => TYPE_NODES.has(part.name))
      const dimensions = children(initializer).filter((part) => part.name === 'Dimension')
      const sizes = dimensions.map((dimension) => children(dimension)
        .filter((part) => !['[', ']', 'LineComment', 'BlockComment'].includes(part.name)))
      const sizedCount = sizes.findIndex((parts) => parts.length === 0)
      sized = sizedCount !== 0
      // Sized dimensions come first; an initializer requires every dimension to be empty.
      if (!creationType || (array ? sized : !sized)
        || sizes.slice(0, sizedCount < 0 ? sizes.length : sizedCount).some((parts) => parts.length !== 1 || !effectFreeRead(parts[0]))
        || (sizedCount >= 0 && sizes.slice(sizedCount).some((parts) => parts.length !== 0))
        || `${source.slice(creationType.from, creationType.to).replace(/\s+/g, '')}${'[]'.repeat(dimensions.length)}`.replace(/^java\.lang\./, '') !== type.replace(/^java\.lang\./, '')) return false
    } else if (!array) return false
    if (array && !children(array).filter((part) => !['{', '}', ',', 'LineComment', 'BlockComment'].includes(part.name))
      .every((part) => stableExpression(part, new Set([target.definition.from])))) return false
    const references = targetReferences()
    if (references.length !== 1) return false
    const reference = references[0]
    let context: Node | null = reference
    while (context && !['ExpressionStatement', 'ReturnStatement'].includes(context.name)) {
      if (['LambdaExpression', 'ClassBody', 'TernaryExpression', 'AssignmentExpression', 'UpdateExpression'].includes(context.name)
        || (context.name === 'BinaryExpression' && children(context).some((part) => part.name === 'LogicOp'))) return false
      context = context.parent
    }
    if (!context) return false
    const statement = context
    // Sized dimensions read runtime values, so only effect-free reads may run before the moved allocation.
    // On failure paths the allocation's exception may now follow, for example, an index exception from those reads.
    if (sized && !onlyReadsBeforeUse(reference, statement, (part) =>
      ['(', ')', ',', '.', 'return', 'this', 'MethodName'].includes(part.name) || effectFreeRead(part))) return false
    // A single unconditional use in the next statement keeps one allocation in the same execution path.
    return nextStatementAfterDeclaration(statement)
  }
  const standardStringReceiver = (receiver: Node): Binding | null => {
    const binding = resolve(receiver)
    if (!binding || binding === 'ambiguous' || binding.field || !binding.type
      || !['String', 'java.lang.String'].includes(binding.type.trim())
      || source.slice(binding.definition.to, binding.definition.parent?.to).match(/^\s*\[/)
      || !reliable(binding.definition.parent!)
      || !understoodOccurrences(nameOf(source, binding), { from: binding.scope.from, to: binding.scope.to })) return null
    const rootName = binding.type.trim() === 'String' ? 'String' : 'java'
    if (sourceTypeNames.has(rootName) || inheritedNamesPossible(binding.definition)
      || imports.some((text) => {
        if (text.startsWith('importstatic')) return text.endsWith(`.${rootName};`) || text.endsWith('.*;')
        const imported = text.slice('import'.length, -1)
        return rootName === 'java' ? imported.endsWith('.java')
          : (imported.endsWith('.String') && imported !== 'java.lang.String') || foreignWildcard(imported)
      })) return null
    return writesTo(binding) ? null : binding
  }
  const stableStringLengthReceiver = (): Binding | null => {
    if (target.field || arrayType || initializer.name !== 'MethodInvocation'
      || children(declaration).filter((part) => part.name === 'VariableDeclarator').length !== 1) return null
    const receiver = children(initializer)[0]
    const method = initializer.getChild('MethodName')
    const argumentsNode = initializer.getChild('ArgumentList')
    if (receiver?.name !== 'Identifier' || children(initializer)[1]?.name !== '.'
      || !method || source.slice(method.from, method.to) !== 'length'
      || !argumentsNode || children(argumentsNode).some((part) => !['(', ')', 'LineComment', 'BlockComment'].includes(part.name))) return null
    const binding = standardStringReceiver(receiver)
    if (!binding) return null
    const siblings = children(declaration.parent!).filter((part) => !['LineComment', 'BlockComment'].includes(part.name))
    const next = siblings[siblings.findIndex((part) => part.from === declaration.from) + 1]
    const nextVariable = next?.name === 'LocalVariableDeclaration' ? next.getChild('VariableDeclarator') : null
    const nextValue = nextVariable && children(nextVariable).find((part) => EXPRESSION_NODES.has(part.name))
    const nextReceiver = nextValue && children(nextValue)[0]
    const nextMethod = nextValue?.getChild('MethodName')
    const nextArguments = nextValue?.getChild('ArgumentList')
    const argumentParts = nextArguments && children(nextArguments).filter((part) => !['(', ')', 'LineComment', 'BlockComment'].includes(part.name))
    // The next initializer checks the same receiver for null before any effects can move ahead of that check.
    if (!next || !reliable(next) || nextValue?.name !== 'MethodInvocation'
      || nextReceiver?.name !== 'Identifier' || resolve(nextReceiver) !== binding
      || !nextMethod || source.slice(nextMethod.from, nextMethod.to) !== 'charAt'
      || argumentParts?.length !== 1 || argumentParts[0].name !== 'IntegerLiteral') return null
    return binding
  }
  const lengthReceiver = stableStringLengthReceiver()
  const stableInitializer = !movesConstruction && (Boolean(lengthReceiver) || stableExpression(initializer, new Set([target.definition.from])))
  let movesPrimitiveCall = false
  if (!stableInitializer) {
    if (dependencySyntaxError) return syntaxFailure
    const movable = movesConstruction ? (initializer.name === 'MethodInvocation' ? canMoveCall() : canMoveConstruction())
      : arrayType ? canMoveArrayInitializer()
      : canMoveToAdjacentArgument() || canMoveReadToNextStatement() || canRepeatImmutableRead()
    movesPrimitiveCall = !movable && !movesConstruction && !arrayType && initializer.name === 'MethodInvocation' && canMoveCall()
    if (!movable && !movesPrimitiveCall) return { reason: CONSTANT_ERROR }
  }
  const movesInitializer = movesConstruction || movesPrimitiveCall
  const initializerConstant = !lengthReceiver && stableInitializer && compileConstant(initializer)
  if (!initializerConstant && ['String', 'java.lang.String'].includes(type)) return { reason: 'A runtime String initializer cannot be duplicated safely.' }
  for (const reference of descendants(initializer).filter(identifierReference)) {
    const binding = resolve(reference)
    if (binding && binding !== 'ambiguous') dependencies.set(binding.definition.from, binding)
  }
  const modifiers = declaration.getChild('Modifiers')
  const modifierNames = new Set(modifiers ? children(modifiers).map((node) => node.name) : [])
  if (descendants(initializer).some(unsafeDivision)) {
    return { reason: 'A division or remainder initializer cannot be proven safe.' }
  }
  const isStatic = modifierNames.has('static')
  const isFinal = modifierNames.has('final')
  if (modifierNames.has('volatile')) return { reason: 'Volatile fields cannot be inlined safely.' }
  if (target.field && !isFinal && target.scope.parent && children(target.scope.parent).some((node) => node.name === 'Superclass')) {
    return { reason: 'A superclass constructor may read the field before it is initialized.' }
  }
  if (target.field && !isFinal && children(target.scope).some((node) => {
    if (!['FieldDeclaration', 'Block', 'StaticInitializer'].includes(node.name) || node.from > variable.from) return false
    return descendants(node).some((part) => part.from < variable.from
      && ['MethodInvocation', 'ObjectCreationExpression'].includes(part.name))
  })) {
    return { reason: 'An earlier initializer may read the field before it is initialized.' }
  }
  if (!arrayType && !movesInitializer && !isFinal && (type === 'String' || type === 'java.lang.String'
    || descendants(initializer).some((node) => ['StringLiteral', 'TextBlock'].includes(node.name)))) {
    // Non-constant String reads must not gain constant-expression concatenation and interning semantics.
    return { reason: 'String variables must be final to inline safely.' }
  }
  const referenceType = (reference: Node): string | null => {
    if (reference.parent?.name === 'FieldAccess' && children(reference.parent).at(-1)?.from === reference.from
      && source.slice(reference.from, reference.to) === 'length') {
      const owner = children(reference.parent)[0]
      const ownerBinding = owner.name === 'Identifier' ? resolve(owner) : null
      if (ownerBinding && ownerBinding !== 'ambiguous' && !ownerBinding.field && arrayBinding(ownerBinding)) return 'int'
      return constantType(source, owner, referenceType, methodType)?.endsWith('[]') ? 'int' : null
    }
    const binding = resolve(reference)
    if (!binding || binding === 'ambiguous'
      || source.slice(binding.definition.to, binding.definition.parent?.to).match(/^\s*\[/)) return null
    if (reference.parent?.name === 'FieldAccess') {
      let owner: Node | null = reference.parent
      while (owner && (owner.from !== binding.scope.from || owner.name !== binding.scope.name)) owner = owner.parent
      if (!owner) return null
      const receiver = source.slice(reference.parent.from, reference.from).trim().replace(/\.\s*$/, '')
      if (receiver !== 'this' && !/^[$\w]+\.this$/.test(receiver)
        && (inheritedNamesPossible(reference) || nodes.some((part) => part.name === 'TypeParameter'
          && part.getChild('Definition') && source.slice(part.getChild('Definition')!.from, part.getChild('Definition')!.to) === receiver) || imports.some((text) => text.startsWith('importstatic')
          && (text.endsWith(`.${receiver};`) || text.endsWith('.*;'))))) return null
    }
    return binding.type?.trim().replace(/^java\.lang\.String$/, 'String') ?? null
  }
  const methodType = (invocation: Node): string | null => {
    const parts = children(invocation)
    const methodName = parts.find((part) => part.name === 'MethodName')
    if (!methodName) return null
    const name = source.slice(methodName.from, methodName.to)
    const receiver = source.slice(invocation.from, methodName.from).trim().replace(/\.\s*$/, '').replace(/\s/g, '')
    if ((receiver === 'Math' || receiver === 'java.lang.Math') && standardMath(receiver, invocation)
      && ['min', 'max', 'abs'].includes(name)) {
      const argumentsNode = invocation.getChild('ArgumentList')
      const arguments_ = argumentsNode ? children(argumentsNode)
        .filter((part) => EXPRESSION_NODES.has(part.name) || part.name === 'FieldAccess') : []
      if (arguments_.length !== (name === 'abs' ? 1 : 2)) return null
      const unboxedMathArgument = (argument: Node): string | null => {
        const argumentType = constantType(source, argument, referenceType, methodType)
        if (!argumentType) return null
        const wrappers: Record<string, string> = {
          Byte: 'byte', Short: 'short', Character: 'char', Integer: 'int',
          Long: 'long', Float: 'float', Double: 'double',
        }
        const wrapper = argumentType.replace(/^java\.lang\./, '')
        if (!wrappers[wrapper]) return argumentType
        const rootName = argumentType.startsWith('java.lang.') ? 'java' : wrapper
        if (sourceTypeNames.has(rootName) || imports.some((text) => {
          if (text.startsWith('importstatic')) return text.endsWith(`.${rootName};`) || text.endsWith('.*;')
          const imported = text.slice('import'.length, -1)
          return rootName === 'java' ? imported.endsWith('.java')
            : (imported.endsWith(`.${wrapper}`) && imported !== `java.lang.${wrapper}`) || foreignWildcard(imported)
        })) return null
        return wrappers[wrapper]
      }
      const types = arguments_.map(unboxedMathArgument)
      if (types.some((argumentType) => !argumentType || !/^(byte|short|char|int|long|float|double)$/.test(argumentType))) return null
      return ['double', 'float', 'long'].find((numericType) => types.includes(numericType)) ?? 'int'
    }
    if (parts[0]?.name === 'Identifier' && parts[1]?.name === '.' && standardStringReceiver(parts[0])) {
      if (name === 'length') return 'int'
      if (name === 'charAt') return 'char'
    }
    const importedName = receiver || name
    if (imports.some((text) => text.startsWith('importstatic')
      && (text.endsWith(`.${importedName};`) || text.endsWith('.*;')))) return null
    let owner = nearestAncestor(invocation, CLASS_BODIES)
    if (receiver && receiver !== 'this') {
      const receiverNode = parts[0]
      const binding = receiverNode?.name === 'Identifier' ? resolve(receiverNode) : null
      if (binding === 'ambiguous' || (binding && (!binding.type || inheritedNamesPossible(binding.definition)))
        || (!binding && inheritedNamesPossible(invocation))) return null
      const ownerName = binding?.type?.trim() ?? receiver
      if (!/^[$\w]+$/.test(ownerName)) return null
      const typeUse = binding?.definition ?? invocation
      const candidates = bodies.filter((body) => {
        if (className(source, body) !== ownerName) return false
        const declaration = body.parent
        const scope = declaration?.parent
        if (!declaration || !scope) return false
        if (scope.name === 'Program') return true
        if (scope.name === 'Block') return declaration.from < typeUse.from
          && scope.from < typeUse.from && typeUse.to < scope.to
        for (let ancestor = typeUse.parent; ancestor; ancestor = ancestor.parent) {
          if (ancestor.from === scope.from && ancestor.name === scope.name) return true
        }
        return false
      })
      if (candidates.length !== 1 || nodes.some((part) => part.name === 'TypeParameter'
          && part.getChild('Definition') && source.slice(part.getChild('Definition')!.from, part.getChild('Definition')!.to) === ownerName)) return null
      owner = candidates[0]
    }
    if (!owner?.parent || !['ClassDeclaration', 'InterfaceDeclaration'].includes(owner.parent.name)
      || children(owner.parent).some((part) => ['Superclass', 'SuperInterfaces', 'ExtendsInterfaces'].includes(part.name))) return null
    // A shared primitive return type makes overload selection irrelevant to the expression's type.
    const methods = children(owner).filter((part) => part.name === 'MethodDeclaration'
      && part.getChild('Definition') && source.slice(part.getChild('Definition')!.from, part.getChild('Definition')!.to) === name)
    if (methods.length === 0 || methods.some((method) => !reliable(method))) return null
    const returnTypes = methods.map((method) => {
      const parameters = method.getChild('FormalParameters')
      const body = method.getChild('Block')
      if (parameters && source.slice(parameters.to, body?.from ?? method.to).includes('[')) return null
      const returnType = children(method).find((part) => TYPE_NODES.has(part.name))
      return returnType ? source.slice(returnType.from, returnType.to).trim() : null
    })
    if ((name === 'hashCode' && returnTypes[0] !== 'int')
      || (name === 'equals' && returnTypes[0] !== 'boolean')) return null
    return returnTypes[0] && /^(byte|short|char|int|long|float|double|boolean)$/.test(returnTypes[0])
      && returnTypes.every((returnType) => returnType === returnTypes[0]) ? returnTypes[0] : null
  }
  const inferredType = lengthReceiver ? 'int' : constantType(source, initializer, referenceType, methodType)
  const initializerText = (arrayType && initializer.name === 'ArrayInitializer' ? `new ${type} ` : '')
    + source.slice(initializer.from, initializer.to)
  const needsCast = !arrayType && type !== 'String' && type !== 'java.lang.String' && inferredType !== type
  const castOperand = new Set([
    'Identifier', 'FieldAccess', 'MethodInvocation', 'ArrayAccess', 'ObjectCreationExpression',
    'ArrayCreationExpression', 'IntegerLiteral', 'FloatingPointLiteral', 'CharacterLiteral',
    'BooleanLiteral', 'StringLiteral', 'TextBlock', 'ParenthesizedExpression',
  ]).has(initializer.name) ? initializerText : `(${initializerText})`
  const replacementFor = (access: Node): string => {
    // A class instance creation or call is a primary expression, so any use position accepts it unparenthesized.
    if (movesInitializer) return initializerText
    const parent = access.parent
    const delimited = parent?.getChild(')')?.to === parent?.to
      && (parent?.name === 'ParenthesizedExpression'
        || (parent?.name === 'ArgumentList' && parent.parent?.name === 'MethodInvocation'))
    if (needsCast) {
      const cast = `(${type}) ${castOperand}`
      return delimited ? cast : `(${cast})`
    }
    return delimited || initializer.name === 'ParenthesizedExpression' ? initializerText : `(${initializerText})`
  }
  const numeric = (node: Node): boolean => {
    if (['IntegerLiteral', 'FloatingPointLiteral', 'CharacterLiteral'].includes(node.name)) return true
    if (node.name === 'Identifier' || node.name === 'FieldAccess') {
      const reference = node.name === 'FieldAccess' ? children(node).at(-1)! : node
      const binding = resolve(reference)
      return Boolean(binding && binding !== 'ambiguous' && binding.type && /^(byte|short|int|long|float|double|char)$/.test(binding.type.trim()))
    }
    if (node.name === 'CastExpression') {
      const castType = children(node).find((part) => TYPE_NODES.has(part.name))
      return Boolean(castType && /^(byte|short|int|long|float|double|char)$/.test(source.slice(castType.from, castType.to)))
    }
    if (['BinaryExpression', 'UnaryExpression', 'ParenthesizedExpression'].includes(node.name)) {
      const expressions = children(node).filter((part) => EXPRESSION_NODES.has(part.name))
      return expressions.length > 0 && expressions.every(numeric)
        && !children(node).some((part) => ['CompareOp', 'LogicOp'].includes(part.name))
    }
    return false
  }
  const changes: JavaRefactorChange[] = []
  for (const node of nodes) {
    if (!identifierReference(node) || source.slice(node.from, node.to) !== name) continue
    if (variable.from <= node.from && node.to <= variable.to) continue
    if (!target.field && node.parent?.name === 'FieldAccess' && children(node.parent).at(-1)?.from === node.from) continue
    const binding = resolve(node)
    if (binding === 'ambiguous') return { reason: RESOLUTION_ERROR }
    if (binding?.definition.from !== target.definition.from) continue
    if (definitions.some((definition) => source.slice(definition.from, definition.to) === name
      && target.scope.from < definition.from && definition.from < node.from
      && !bindings.some((candidate) => candidate.definition.from === definition.from)
      && !['ClassDeclaration', 'MethodDeclaration', 'ConstructorDeclaration'].includes(definition.parent?.name ?? ''))) {
      return { reason: RESOLUTION_ERROR }
    }
    if ([...dependencies.values()].some((dependency) => {
      const dependencyName = nameOf(source, dependency)
      if (lexicalBinding(source, bindings, dependencyName, node.from)?.definition.from !== dependency.definition.from) return true
      return definitions.some((definition) => source.slice(definition.from, definition.to) === dependencyName
        && target.scope.from < definition.from && definition.from < node.from
        && !bindings.some((candidate) => candidate.definition.from === definition.from)
        && !['ClassDeclaration', 'MethodDeclaration', 'ConstructorDeclaration'].includes(definition.parent?.name ?? ''))
    })) return { reason: 'An initializer dependency is shadowed at a usage; it cannot be inlined safely.' }
    const access = node.parent?.name === 'FieldAccess' && children(node.parent).at(-1)?.from === node.from ? node.parent : node
    let expression = access
    while (expression.parent?.name === 'ParenthesizedExpression') expression = expression.parent
    const parent = expression.parent
    if (parent?.name === 'UpdateExpression' || (parent?.name === 'AssignmentExpression' && children(parent)[0]?.from === expression.from)) {
      return { reason: 'The variable is assigned or updated; it cannot be inlined.' }
    }
    const enclosingBody = nearestAncestor(node, CLASS_BODIES)
    const ownerBody = target.field ? target.scope : nearestAncestor(variable, CLASS_BODIES)
    if (enclosingBody?.from !== ownerBody?.from && enclosingBody?.parent
      && (enclosingBody.parent.name === 'ObjectCreationExpression'
        || children(enclosingBody.parent).some((child) => ['Superclass', 'SuperInterfaces'].includes(child.name)))
      && access.name !== 'FieldAccess') {
      return { reason: RESOLUTION_ERROR }
    }
    if (target.field && !isFinal && node.from < variable.from) return { reason: 'The field is read before its initializer.' }
    if (target.field && !isFinal && isStatic && enclosingBody?.from !== target.scope.from) {
      return { reason: 'Inlining this read could skip class initialization.' }
    }
    if (initializerConstant && (!isFinal || (access.name === 'FieldAccess' && /\bthis\s*\./.test(source.slice(access.from, access.to))))) {
      for (let context = access.parent; context && context.from >= target.scope.from; context = context.parent) {
        if (context.name === 'TernaryExpression'
          || (context.name === 'BinaryExpression' && children(context).some((part) => part.name === 'ArithOp' && source.slice(part.from, part.to) === '+') && !numeric(context))
          || (['WhileStatement', 'DoStatement', 'ForStatement'].includes(context.name)
            && children(context).some((part) => ['ParenthesizedExpression', 'ForSpec'].includes(part.name) && part.from <= access.from && access.to <= part.to))) {
          return { reason: 'This use depends on whether the variable is a constant expression.' }
        }
      }
    }
    if (descendants(access).some((part) => ['LineComment', 'BlockComment'].includes(part.name))) return { reason: 'A qualified field reference contains comments.' }
    changes.push({ from: access.from, to: access.to, insert: replacementFor(access) })
  }
  const usageCount = changes.length
  if (usageCount === 0) return { reason: `${target.field ? 'Field' : 'Variable'} ${name} is never used.` }
  const declarators = children(declaration).filter((node) => node.name === 'VariableDeclarator')
  const comments = descendants(variable).filter((node) => ['LineComment', 'BlockComment'].includes(node.name))
  const preservedComments = comments.map((node) => source.slice(node.from, node.to) + (node.name === 'LineComment' ? '\n' : ' ')).join('')
  if (declarators.length === 1) {
    const allComments = descendants(declaration).filter((node) => ['LineComment', 'BlockComment'].includes(node.name))
    const insert = allComments.map((node) => source.slice(node.from, node.to) + (node.name === 'LineComment' ? (source.includes('\r\n') ? '\r\n' : '\n') : ' ')).join('')
    const lineStart = source.lastIndexOf('\n', declaration.from - 1) + 1
    const lineEnd = source.indexOf('\n', declaration.to)
    const contentEnd = lineEnd < 0 ? source.length : lineEnd
    const occupiesLines = !insert && /^[\t ]*$/.test(source.slice(lineStart, declaration.from))
      && /^[\t \r]*$/.test(source.slice(declaration.to, contentEnd))
    changes.push({
      from: occupiesLines ? lineStart : declaration.from,
      to: occupiesLines ? (lineEnd < 0 ? source.length : lineEnd + 1) : declaration.to,
      insert,
    })
  } else {
    const index = declarators.findIndex((node) => node.from === variable.from)
    const comma = children(declaration).find((node) => node.name === ',' && (index === 0 ? node.from >= variable.to : node.to <= variable.from && node.from >= declarators[index - 1].to))
    if (!comma) return { reason: RESOLUTION_ERROR }
    changes.push({ from: variable.from, to: variable.to, insert: preservedComments.replace(/\n/g, source.includes('\r\n') ? '\r\n' : '\n') })
    changes.push({ from: comma.from, to: comma.to, insert: '' })
  }
  changes.sort((left, right) => left.from - right.from)
  return { changes, name, usageCount }
}
