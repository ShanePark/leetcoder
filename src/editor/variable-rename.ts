import { javaLanguage } from '@codemirror/lang-java'
import type { EditorState } from '@codemirror/state'
import type { JavaMethodRenameResult } from './rename'

type Node = ReturnType<typeof javaLanguage.parser.parse>['topNode']

interface Binding {
  name: string
  from: number
  to: number
  scopeFrom: number
  scopeTo: number
  field: boolean
  ownerFrom: number | null
}

interface SourceIndex {
  nodes: Node[]
  definitions: Node[]
  bindings: Binding[]
}

interface ValueType {
  name: string
  dims: number
  static: boolean
}

/** A same-file class that an expression's value is known to belong to. */
export interface JavaReceiverClass {
  body: Node
  /** True for a class-name receiver such as `Solution.count`. */
  static: boolean
  /** True when the class extends or is extended by a same-file type. */
  inheritance: boolean
}

export interface JavaReceiverTypes {
  receiverClass(expression: Node): JavaReceiverClass | null
  /** Whether a member owner takes part in same-file inheritance or is not a uniquely named class. */
  inheritance(classBodyFrom: number | null): boolean
  /**
   * Same-file type bodies that are transitive supertypes or subtypes of the
   * body starting at `bodyFrom`, including anonymous and enum-constant bodies.
   */
  relatedBodies(bodyFrom: number | null): Node[]
  /** Whether a name occurs inside a record declaration, which the parser cannot represent. */
  recordConflict(name: string): boolean
  /** Whether a position lies inside a record declaration. */
  inRecord(position: number): boolean
}

interface TypeBody {
  name: string | null
  body: Node
  supertypes: string[]
}

const CURSOR_ERROR = 'Place the cursor on a variable declaration or reference.'
const UNSAFE_ERROR = 'Could not resolve every variable reference safely.'
const TYPE_DECLARATIONS = ['ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'AnnotationTypeDeclaration']
const MEMBER_NAME_PARENTS = [...TYPE_DECLARATIONS, 'MethodDeclaration', 'ConstructorDeclaration', 'TypeParameter', 'EnumConstant']
const TYPE_REFERENCES = ['TypeName', 'ScopedTypeName', 'GenericType']
const DECLARED_TYPES = ['TypeName', 'ArrayType', 'GenericType', 'ScopedTypeName', 'PrimitiveType', 'var']
/** Bodies that own members. Occurrence highlighting keeps the class-body-only rule. */
export const JAVA_TYPE_BODIES = ['ClassBody', 'InterfaceBody', 'EnumBody', 'AnnotationTypeBody']
const CLASS_BODIES = ['ClassBody']

function children(node: Node): Node[] {
  const result: Node[] = []
  for (let child = node.firstChild; child; child = child.nextSibling) result.push(child)
  return result
}

function ancestor(node: Node | null, names: readonly string[]): Node | null {
  for (let current = node; current; current = current.parent) {
    if (names.includes(current.name)) return current
  }
  return null
}

function bindingFor(definition: Node, source: string, bodies: readonly string[]): Binding | null {
  const parent = definition.parent
  if (!parent) return null
  let scope: Node | null = null
  let scopeFrom: number | undefined
  let scopeTo: number | undefined
  let field = false
  if (parent.name === 'VariableDeclarator') {
    const declaration = parent.parent
    if (declaration?.name === 'FieldDeclaration') {
      scope = ancestor(declaration, bodies)
      field = true
    } else if (declaration?.name === 'LocalVariableDeclaration') {
      scope = declaration.parent?.name === 'ForSpec'
        ? declaration.parent.parent
        : ancestor(declaration, ['Block', 'SwitchBlock', 'ConstructorBody'])
      scopeFrom = definition.from
    }
  } else if (['FormalParameter', 'SpreadParameter'].includes(parent.name)) {
    const callable = ancestor(parent, ['MethodDeclaration', 'ConstructorDeclaration', 'LambdaExpression'])
    scope = callable?.name === 'LambdaExpression'
      ? callable
      : callable?.getChild('Block') ?? callable?.getChild('ConstructorBody') ?? null
  } else if (parent.name === 'ForSpec' && parent.parent?.name === 'EnhancedForStatement') {
    scope = children(parent.parent).find((node) => node.from >= parent.to) ?? null
  } else if (parent.name === 'CatchFormalParameter') {
    scope = parent.parent?.getChild('Block') ?? null
  } else if (parent.name === 'Resource') {
    const statement = ancestor(parent, ['TryWithResourcesStatement'])
    const body = statement?.getChild('Block')
    scope = statement
    scopeFrom = definition.from
    scopeTo = body?.to
  } else if (parent.name === 'LambdaExpression' || parent.name === 'InferredParameters') {
    scope = ancestor(parent, ['LambdaExpression'])
  }
  if (!scope) return null
  return {
    name: source.slice(definition.from, definition.to),
    from: definition.from,
    to: definition.to,
    scopeFrom: scopeFrom ?? scope.from,
    scopeTo: scopeTo ?? scope.to,
    field,
    ownerFrom: ancestor(definition, bodies)?.from ?? null,
  }
}

function isVariableReference(node: Node): boolean {
  if (node.name !== 'Identifier') return false
  const parent = node.parent
  if (!parent || parent.name === 'MethodName') return false
  if (parent.name === 'FieldAccess' || parent.name === 'MethodReference') {
    return children(parent).at(-1)?.from !== node.from
  }
  return !['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.name)
}

function resolve(bindings: readonly Binding[], name: string, position: number): Binding | null {
  return bindings.filter((binding) => binding.name === name
    && binding.scopeFrom <= position && position < binding.scopeTo)
    .sort((left, right) => (
      left.scopeTo - left.scopeFrom - (right.scopeTo - right.scopeFrom)
        || right.from - left.from
    ))[0] ?? null
}

function isThisFieldReference(node: Node): boolean {
  if (node.name !== 'Identifier' || node.parent?.name !== 'FieldAccess') return false
  const parts = children(node.parent)
  return parts.length === 3 && parts[0]?.name === 'this' && parts[2]?.from === node.from
}

function isQualifiedFieldAccess(node: Node): boolean {
  return node.parent?.name === 'FieldAccess' && children(node.parent).at(-1)?.from === node.from
}

function otherReceiverFieldAccess(node: Node): boolean {
  return isQualifiedFieldAccess(node) && !isThisFieldReference(node)
}

function resolveOccurrence(
  bindings: readonly Binding[],
  name: string,
  node: Node,
  bodies: readonly string[],
): Binding | null {
  const owner = ancestor(node, bodies)
  const binding = isThisFieldReference(node)
    ? bindings.find((candidate) => candidate.field && candidate.name === name && candidate.scopeFrom === owner?.from) ?? null
    : resolve(bindings, name, node.from)
  // An inherited field may shadow any enclosing field, local or parameter.
  // Without hierarchy information, do not resolve across a class boundary.
  return binding && binding.ownerFrom !== (owner?.from ?? null) ? null : binding
}

function indexSource(source: string, root: Node, bodies: readonly string[]): SourceIndex {
  const nodes: Node[] = []
  const walk = (node: Node): void => {
    nodes.push(node)
    for (const child of children(node)) walk(child)
  }
  walk(root)
  const definitions = nodes.filter((node) => node.name === 'Definition')
  const bindings = definitions.map((node) => bindingFor(node, source, bodies))
    .filter((binding): binding is Binding => binding !== null)
  return { nodes, definitions, bindings }
}

function fieldDefinition(source: string, body: Node, name: string): Node | null {
  for (const declaration of body.getChildren('FieldDeclaration')) {
    for (const declarator of declaration.getChildren('VariableDeclarator')) {
      const definition = declarator.getChild('Definition')
      if (definition && source.slice(definition.from, definition.to) === name) return definition
    }
  }
  return null
}

/**
 * The end of the record declaration starting at `from`: its header, then its
 * balanced body, skipping comments and literals. The parser cannot represent
 * a record, so this reads the text; an unbalanced record runs to the end.
 */
function recordEnd(source: string, from: number): number {
  let parentheses = 0
  let braces = 0
  for (let index = from; index < source.length; index++) {
    const char = source[index]
    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index)
      if (end < 0) break
      index = end
    } else if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2)
      if (end < 0) break
      index = end + 1
    } else if (char === '"' || char === "'") {
      const quote = source.startsWith('"""', index) ? '"""' : char
      let end = index + quote.length
      while (end < source.length && !source.startsWith(quote, end) && (quote === '"""' || source[end] !== '\n')) {
        end += source[end] === '\\' ? 2 : 1
      }
      if (!source.startsWith(quote, end)) break
      index = end + quote.length - 1
    } else if (braces === 0 && char === '(') {
      parentheses++
    } else if (braces === 0 && char === ')') {
      parentheses--
    } else if (char === '{' && (braces > 0 || parentheses === 0)) {
      braces++
    } else if (char === '}' && braces > 0) {
      braces--
      if (braces === 0) return index + 1
    } else if (braces === 0 && parentheses === 0 && (char === ';' || char === '}')) {
      break
    }
  }
  return source.length
}

function containsWord(text: string, word: string): boolean {
  const identifier = /[\w$]/
  for (let index = text.indexOf(word); index >= 0; index = text.indexOf(word, index + 1)) {
    if (!identifier.test(text[index - 1] ?? '') && !identifier.test(text[index + word.length] ?? '')) return true
  }
  return false
}

function receiverTypes(source: string, { nodes, definitions, bindings }: SourceIndex): JavaReceiverTypes {
  const text = (node: Node): string => source.slice(node.from, node.to)
  const typeCounts = new Map<string, number>()
  const classBodies = new Map<string, Node>()
  const records: { from: number, to: number }[] = []
  const countType = (definition: Node | null): void => {
    if (definition) typeCounts.set(text(definition), (typeCounts.get(text(definition)) ?? 0) + 1)
  }
  for (const node of nodes) {
    if (TYPE_DECLARATIONS.includes(node.name) || node.name === 'TypeParameter') {
      const definition = node.getChild('Definition') ?? node.getChild('Identifier')
      countType(definition)
      const body = node.name === 'ClassDeclaration' ? node.getChild('ClassBody') : null
      if (definition && body) classBodies.set(text(definition), body)
    } else if (node.name === 'TypeName' && text(node) === 'record' && node.parent) {
      // `record` cannot name a type, so this is a record declaration that the
      // parser read as a method or a variable.
      records.push({ from: node.from, to: recordEnd(source, node.from) })
      const next = node.nextSibling
      countType(next?.name === 'VariableDeclarator' ? next.getChild('Definition') : next?.name === 'Definition' ? next : null)
    }
  }
  const classBody = (name: string): Node | null => (
    typeCounts.get(name) === 1 ? classBodies.get(name) ?? null : null
  )

  const inherited = new Set<string>()
  const typeBodies: TypeBody[] = []
  for (const node of nodes) {
    const declaration = TYPE_DECLARATIONS.includes(node.name) ? node.getChild('Definition') : null
    const supertypes: Node[] = []
    let body: Node | null = null
    if (declaration) {
      body = children(node).find((child) => JAVA_TYPE_BODIES.includes(child.name)) ?? null
      for (const clause of children(node)) {
        const list = clause.name === 'Superclass' ? clause
          : ['SuperInterfaces', 'ExtendsInterfaces'].includes(clause.name) ? clause.getChild('InterfaceTypeList')
          : null
        if (list) supertypes.push(...children(list).filter((child) => TYPE_REFERENCES.includes(child.name)))
      }
    } else if (node.name === 'ObjectCreationExpression' && node.getChild('ClassBody')) {
      body = node.getChild('ClassBody')
      supertypes.push(...children(node).filter((child) => TYPE_REFERENCES.includes(child.name)))
    } else if (node.name === 'EnumConstant' && node.getChild('ClassBody')) {
      // An enum constant with a body is an anonymous subclass of its enum.
      body = node.getChild('ClassBody')
      const enumName = node.parent?.parent?.getChild('Definition')
      if (enumName) supertypes.push(enumName)
    }
    const names: string[] = []
    for (const supertype of supertypes) {
      const name = text(supertype).replace(/<.*>/gs, '').match(/[A-Za-z_$][\w$]*/g)?.at(-1)
      if (!name || !typeCounts.has(name)) continue
      names.push(name)
      inherited.add(name)
      if (declaration) inherited.add(text(declaration))
    }
    if (body) typeBodies.push({ name: declaration ? text(declaration) : null, body, supertypes: names })
  }
  // Types are matched by simple name, so a duplicated name links every type
  // that carries it, which only widens the related set.
  const relatedBodies = (from: number | null): Node[] => {
    const start = typeBodies.filter((type) => type.body.from === from)
    const related = new Set<TypeBody>()
    const follow = (next: (type: TypeBody) => TypeBody[]): void => {
      const queue = [...start]
      for (let type = queue.pop(); type; type = queue.pop()) {
        for (const other of next(type)) {
          if (related.has(other) || start.includes(other)) continue
          related.add(other)
          queue.push(other)
        }
      }
    }
    follow((type) => typeBodies.filter((other) => other.name !== null && type.supertypes.includes(other.name)))
    follow((type) => typeBodies.filter((other) => type.name !== null && other.supertypes.includes(type.name)))
    return [...related].map((type) => type.body)
  }

  const bound = new Set(bindings.map((binding) => binding.from))
  const definitionAt = new Map(definitions.map((definition) => [definition.from, definition]))
  // Pattern variables and other declarations without a binding could shadow
  // a receiver name, so such names never resolve.
  const unbound = new Set(definitions.filter((definition) => !bound.has(definition.from)
    && !MEMBER_NAME_PARENTS.includes(definition.parent?.name ?? '')).map(text))

  const declaredType = (definition: Node): ValueType | null => {
    let holder = definition.parent
    let dims = holder?.getChildren('Dimension').length ?? 0
    const declarator = holder?.name === 'VariableDeclarator' ? holder : null
    if (declarator) holder = declarator.parent
    if (!holder || !['FieldDeclaration', 'LocalVariableDeclaration', 'FormalParameter', 'SpreadParameter', 'ForSpec'].includes(holder.name)) {
      return null
    }
    if (holder.name === 'SpreadParameter') dims += 1
    const type = children(holder).find((child) => child.from < definition.from && DECLARED_TYPES.includes(child.name))
    if (type?.name === 'var') {
      const initializer = declarator?.lastChild
      return holder.name === 'LocalVariableDeclaration' && dims === 0 && initializer?.name === 'ObjectCreationExpression'
        ? valueType(initializer)
        : null
    }
    const element = type?.name === 'ArrayType' ? type.firstChild : type
    if (element?.name !== 'TypeName') return null
    if (type?.name === 'ArrayType') dims += type.getChildren('Dimension').length
    return { name: text(element), dims, static: false }
  }

  // Resolve only expression shapes whose class is exact without full type
  // analysis; anything else (calls, casts, generics, library types) is null.
  const valueType = (expression: Node): ValueType | null => {
    if (expression.name === 'this') {
      const declaration = ancestor(expression, JAVA_TYPE_BODIES)?.parent
      const definition = declaration?.name === 'ClassDeclaration' ? declaration.getChild('Definition') : null
      return definition ? { name: text(definition), dims: 0, static: false } : null
    }
    if (expression.name === 'ObjectCreationExpression') {
      const type = expression.getChild('TypeName')
      return type && !expression.getChild('ClassBody') ? { name: text(type), dims: 0, static: false } : null
    }
    if (expression.name === 'Identifier' || expression.name === 'TypeName') {
      const name = text(expression)
      if (unbound.has(name)) return null
      if (!resolve(bindings, name, expression.from)) return { name, dims: 0, static: true }
      const binding = resolveOccurrence(bindings, name, expression, JAVA_TYPE_BODIES)
      const definition = binding && definitionAt.get(binding.from)
      return definition ? declaredType(definition) : null
    }
    if (expression.name === 'FieldAccess') {
      const parts = children(expression)
      const field = parts.at(-1)
      const owner = parts.length === 3 && parts[0] && field?.name === 'Identifier' ? valueType(parts[0]) : null
      const body = owner?.dims === 0 ? classBody(owner.name) : null
      const definition = body && field ? fieldDefinition(source, body, text(field)) : null
      return definition ? declaredType(definition) : null
    }
    if (expression.name === 'ArrayAccess') {
      const array = expression.firstChild ? valueType(expression.firstChild) : null
      return array && array.dims > 0 ? { ...array, dims: array.dims - 1 } : null
    }
    return null
  }

  const inheritance = (from: number | null): boolean => {
    for (const [name, body] of classBodies) {
      if (body.from === from) return typeCounts.get(name) !== 1 || inherited.has(name)
    }
    return true
  }
  return {
    receiverClass(expression) {
      const type = valueType(expression)
      const body = type?.dims === 0 ? classBody(type.name) : null
      return type && body ? { body, static: type.static, inheritance: inheritance(body.from) } : null
    },
    inheritance,
    relatedBodies,
    recordConflict: (name) => records.some((record) => containsWord(source.slice(record.from, record.to), name)),
    inRecord: (position) => records.some((record) => record.from <= position && position < record.to),
  }
}

/** Resolve receivers to same-file classes for rename planning. */
export function javaReceiverTypes(source: string, root: Node): JavaReceiverTypes {
  return receiverTypes(source, indexSource(source, root, JAVA_TYPE_BODIES))
}

function planVariableReferences(
  sourceOrState: string | EditorState,
  position: number,
  occurrences: boolean,
): JavaMethodRenameResult {
  const source = typeof sourceOrState === 'string' ? sourceOrState : sourceOrState.doc.toString()
  // Rename treats every type body as a member owner; highlighting keeps its
  // class-body-only rule.
  const bodies = occurrences ? CLASS_BODIES : JAVA_TYPE_BODIES
  const index = indexSource(source, javaLanguage.parser.parse(source).topNode, bodies)
  const { nodes, definitions, bindings } = index
  // Occurrence highlighting keeps the same-owner rule only; rename also
  // follows receivers whose same-file class is exact.
  const types = occurrences ? null : receiverTypes(source, index)
  const selected = nodes.find((node) => (node.name === 'Definition' || isVariableReference(node)
    || isThisFieldReference(node) || (types !== null && otherReceiverFieldAccess(node)))
    && node.from <= position && position <= node.to)
  if (!selected) return { reason: CURSOR_ERROR }
  const name = source.slice(selected.from, selected.to)
  // Rename keeps lexical resolution for locals and parameters, so captured
  // uses inside nested classes still follow them; fields use the stricter
  // same-owner rule.
  const resolveNode = (node: Node): Binding | null => {
    if (occurrences || isThisFieldReference(node)) return resolveOccurrence(bindings, name, node, bodies)
    const binding = resolve(bindings, name, node.from)
    return binding?.field ? resolveOccurrence(bindings, name, node, bodies) : binding
  }
  const receiverOwner = (node: Node): JavaReceiverClass | null => {
    const receiver = node.parent?.firstChild
    return receiver && types ? types.receiverClass(receiver) : null
  }
  let target: Binding | null | undefined
  if (selected.name === 'Definition') {
    target = bindings.find((binding) => binding.from === selected.from)
  } else if (types && otherReceiverFieldAccess(selected)) {
    const owner = receiverOwner(selected)
    const definition = owner && fieldDefinition(source, owner.body, name)
    if (!definition) return { reason: UNSAFE_ERROR }
    target = bindings.find((binding) => binding.from === definition.from)
  } else {
    target = resolveNode(selected)
  }
  if (!target) {
    return !occurrences && selected.name !== 'Definition' && resolve(bindings, name, selected.from)?.field
      ? { reason: UNSAFE_ERROR }
      : { reason: CURSOR_ERROR }
  }
  // Unsupported declarations can shadow a captured variable; do not leave
  // those references unchanged or accidentally rename them as the outer one.
  if (definitions.some((node) => source.slice(node.from, node.to) === name
    && target.scopeFrom <= node.from && node.from < target.scopeTo
    && !bindings.some((binding) => binding.from === node.from))) {
    return { reason: UNSAFE_ERROR }
  }
  // A record disturbs the tree around it: a field may be one of its names,
  // and a local or parameter declared inside it may miss references.
  if (types && (target.field ? types.recordConflict(name) : types.inRecord(target.from))) {
    return { reason: UNSAFE_ERROR }
  }
  const ranges = [{ from: target.from, to: target.to }]
  for (const node of nodes) {
    if (node.name !== 'Identifier' || source.slice(node.from, node.to) !== name) continue
    if (types && target.field && otherReceiverFieldAccess(node)) {
      const owner = receiverOwner(node)
      if (!owner) return { reason: UNSAFE_ERROR }
      if (fieldDefinition(source, owner.body, name)?.from === target.from) {
        ranges.push({ from: node.from, to: node.to })
      } else if (owner.inheritance || types.inheritance(target.ownerFrom)) {
        // The other class may inherit this field or share it with a subclass.
        return { reason: UNSAFE_ERROR }
      }
      continue
    }
    const reference = isVariableReference(node) || isThisFieldReference(node)
    const binding = reference ? resolveNode(node) : null
    if (binding?.from === target.from) {
      ranges.push({ from: node.from, to: node.to })
    } else if (!occurrences && target.field && !binding
      && (reference || isQualifiedFieldAccess(node))) {
      // Without types or hierarchy, an unresolved use of the name may be
      // this field through another receiver, subclass or inner class.
      return { reason: UNSAFE_ERROR }
    }
  }
  ranges.sort((left, right) => left.from - right.from)
  return { name, ranges }
}

/**
 * Find a variable or field declaration and its references without touching
 * matching text. A field also links accesses through receivers whose class is
 * exact: `this`, `new X()`, a class name, or a variable or field chain declared
 * with a plain same-file class type. The rename is rejected when any use of
 * the name cannot be resolved, such as an untyped receiver, inheritance between
 * same-file types, an inner-class reference, or a record declaration.
 */
export function planJavaVariableRename(sourceOrState: string | EditorState, position: number): JavaMethodRenameResult {
  return planVariableReferences(sourceOrState, position, false)
}

/** Resolve local variables and same-owner fields for passive occurrence highlighting. */
export function planJavaVariableOccurrences(sourceOrState: string | EditorState, position: number): JavaMethodRenameResult {
  return planVariableReferences(sourceOrState, position, true)
}
