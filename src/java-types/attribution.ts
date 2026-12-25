import { Calls, withoutParentheses } from './calls'
import { ClassTable, isVarType, type ClassTableOptions } from './classes'
import type { InferenceContext } from './inference'
import { isBundledClass } from './library'
import { Members, type FieldMatch } from './members'
import { Records } from './records'
import { Relations, solved } from './relations'
import { walkScopes } from './scope'
import {
  forEachChild,
  isExpression,
  type BinaryNode,
  type ConditionalNode,
  type ExpressionNode,
  type JavaNode,
  type LambdaNode,
  type MethodNode,
  type PatternNode,
  type StatementNode,
  type SwitchNode,
  type TypeNode,
  type UnitNode,
  type VariableNode,
} from './syntax'
import {
  BOOLEAN,
  INT,
  NULL,
  STRING,
  UNKNOWN,
  binaryPromotion,
  boxed,
  classType,
  isClass,
  isComplete,
  isPrimitive,
  mapType,
  primitiveType,
  sameType,
  unaryPromotion,
  unboxed,
  withoutCaptures,
  arrayType,
  type JavaClassType,
  type JavaType,
} from './types'

/** What stands before a dot. */
export type Qualifier = { kind: 'value' | 'type'; type: JavaType } | { kind: 'package'; name: string }

export type VariableMatch = { kind: 'variable'; node: VariableNode } | { kind: 'field'; match: FieldMatch; isStatic: boolean }

/** Works out the types of expressions and variables on demand. */
export class Attribution {
  readonly classes: ClassTable
  readonly relations: Relations
  readonly members: Members
  readonly records = new Records()
  readonly calls: Calls
  /** Where expressions that are not part of the file stand in it. */
  readonly hosts = new Map<JavaNode, number>()
  private readonly inProgress = new Set<JavaNode>()

  constructor(readonly unit: UnitNode, options: ClassTableOptions) {
    this.classes = new ClassTable(unit, options, (node) => {
      const creation = node.parent
      if (creation.kind !== 'New') return null
      const isDiamond = creation.type.segments.at(-1)?.args?.length === 0
      return isDiamond ? this.typeOf(creation) ?? this.typeOfTypeNode(creation.type) : this.typeOfTypeNode(creation.type)
    })
    this.relations = new Relations(this.classes)
    this.members = new Members(this.relations)
    this.calls = new Calls(this)
  }

  // --- queries ---------------------------------------------------------------

  /** The type of an expression with captures and solved variables replaced; may hold unknown type arguments. */
  typeOf(node: ExpressionNode): JavaType | null {
    this.ensureAttributed(node)
    if (this.records.type(node) === undefined) {
      if (this.inProgress.has(node)) return null
      this.attribute(node)
    }
    const type = this.recorded(node)
    return type && withoutCaptures(type)
  }

  recorded(node: ExpressionNode): JavaType | null {
    const recorded = this.records.type(node)
    const type = typeof recorded === 'function' ? recorded() : recorded ?? null
    return type && solved(type)
  }

  isPoly(node: ExpressionNode): boolean {
    switch (node.kind) {
      case 'Paren': return this.isPoly(node.expression)
      case 'Conditional': return this.isPoly(node.whenTrue) || this.isPoly(node.whenFalse)
      case 'Switch': return this.switchResults(node).some((result) => this.isPoly(result))
      case 'Lambda':
      case 'MethodRef': return true
      default: return this.records.isPoly(node)
    }
  }

  /** Attribute the whole expression a node belongs to, since its context may decide the node's type. */
  ensureAttributed(node: JavaNode): void {
    const root = this.rootOf(node)
    if (!root || this.records.isFinished(root) || this.inProgress.has(root)) return
    this.inProgress.add(root)
    try {
      const { parent } = root
      if (parent?.kind === 'Variable' && parent.role === 'enumConstant') {
        const owner = this.classes.enclosingClass(parent.parent)
        const constructors = owner ? this.members.constructors(classType(owner), false) ?? [] : []
        this.calls.resolve(parent, constructors, parent.args, [], null, null)
      } else {
        this.attribute(root, this.hosts.has(root) ? null : this.contextTarget(root))
      }
      this.records.finishRoot(root)
    } finally {
      this.inProgress.delete(root)
    }
  }

  private rootOf(node: JavaNode): ExpressionNode | null {
    let root: ExpressionNode | null = null
    for (let current: JavaNode | null = node; current;) {
      if (isExpression(current)) root = current
      if (this.hosts.has(current)) return root
      const parent: JavaNode | null = current.parent
      if (!parent) return root
      if (isExpression(parent)) current = parent
      else if (parent.kind === 'Case' && current !== parent.guard && isExpression(current)) current = parent.parent
      else if (parent.kind === 'Return' && root === current) current = enclosingLambda(parent) ?? null
      else if ((parent.kind === 'Yield' || isCaseResult(parent)) && root === current) current = enclosingSwitch(parent)
      else return root
    }
    return root
  }

  /** The type the place of a complete expression asks for. */
  contextTarget(node: ExpressionNode): JavaType | null {
    const { parent } = node
    switch (parent?.kind) {
      case 'Variable': return node === parent.init ? this.classes.variableDeclaredType(parent) : null
      case 'Return': {
        const method = enclosingMethod(parent)
        return method?.returnType ? arrayType(this.classes.typeOf(method.returnType), method.dims) : null
      }
      case 'If':
      case 'While':
      case 'Do': return BOOLEAN
      case 'For': return node === parent.condition ? BOOLEAN : null
      case 'Assert': return node === parent.condition ? BOOLEAN : null
      case 'Case': return node === parent.guard ? BOOLEAN : null
      default: return null
    }
  }

  typeOfTypeNode(node: TypeNode): JavaType {
    return this.classes.typeOf(node)
  }

  /** Look up every class whose name is written in the file. */
  meetNamedClasses(): void {
    const meet = (type: JavaType): void => {
      if (type.kind === 'array') meet(type.element)
      else if (type.kind === 'class') this.classes.info(type.name)
    }
    const visit = (node: JavaNode): void => {
      if (node.kind === 'Type') meet(this.typeOfTypeNode(node))
      else if ((node.kind === 'Select' || node.kind === 'Call' || node.kind === 'MethodRef') && node.target?.kind === 'Name' && /^[A-Z]/.test(node.target.name)) {
        const qualifier = this.qualifier(node.target)
        if (qualifier?.kind === 'type') meet(qualifier.type)
      }
      forEachChild(node, visit)
    }
    visit(this.unit)
    for (const entry of this.unit.imports) {
      if (entry.isStatic) this.classes.info(entry.isWildcard ? entry.name : entry.name.slice(0, entry.name.lastIndexOf('.')))
    }
  }

  // --- variables -------------------------------------------------------------

  variableType(node: VariableNode): JavaType | null {
    if (node.alternatives.length > 0) return this.relations.lub([node.type!, ...node.alternatives].map((type) => this.classes.typeOf(type)))
    const declared = this.classes.variableDeclaredType(node)
    if (declared) return declared
    const known = this.records.variable(node)
    if (known !== undefined) return known
    if (node.role === 'lambdaParameter') {
      this.ensureAttributed(node)
      return this.records.variable(node) ?? null
    }
    if (this.inProgress.has(node)) return null
    this.inProgress.add(node)
    try {
      const type = this.inferredType(node)
      this.records.setVariable(node, type)
      return type
    } finally {
      this.inProgress.delete(node)
    }
  }

  /** The type of a variable declared without one. */
  private inferredType(node: VariableNode): JavaType | null {
    if (node.role === 'enumConstant') {
      const owner = this.classes.enclosingClass(node.parent)
      return owner ? classType(owner) : null
    }
    if (node.role === 'forEach' && node.parent.kind === 'ForEach') {
      const type = this.typeOf(node.parent.iterable)
      const element = type && this.iterableElement(type)
      return element && withoutCaptures(element)
    }
    if (node.role === 'pattern') return this.componentType(node)
    if (!node.init || node.init.kind === 'ArrayInit') return null
    const type = this.valueType(node.init)
    return type && type.kind !== 'null' && type.kind !== 'void' ? withoutCaptures(type) : null
  }

  /** `var` inside a record pattern has the type of the record component at its place. */
  private componentType(node: VariableNode): JavaType | null {
    const pattern = node.parent as PatternNode
    const outer = pattern.parent
    if (outer?.kind !== 'Pattern' || !outer.nested) return null
    const record = isVarType(outer.type) ? null : this.classes.typeOf(outer.type)
    if (record?.kind !== 'class') return null
    const component = this.classes.nodeOf(record.name)?.components[outer.nested.indexOf(pattern)]
    return component ? this.members.field(record, component.name)?.type ?? null : null
  }

  iterableElement(type: JavaType): JavaType | null {
    if (type.kind === 'array') return type.element
    const view = this.relations.asSuper(this.relations.capture(type), 'java.lang.Iterable')
    if (!view) return null
    return view.args.length > 0 ? view.args[0] : classType('java.lang.Object')
  }

  /** The declaration a simple name refers to. */
  findVariable(name: string, place: JavaNode, position: number): VariableMatch | null {
    let result: VariableMatch | null = null
    walkScopes(place, position, this.hosts, {
      variables: (nodes) => {
        const node = nodes.find((candidate) => candidate.name === name)
        if (node) result = { kind: 'variable', node }
        return node !== undefined
      },
      classBody: (node, isStatic) => {
        const match = this.members.field(this.classes.ownType(this.classes.nameOf(node)), name)
        if (match) result = { kind: 'field', match, isStatic }
        return match !== null
      },
    })
    if (result) return result
    for (const owner of this.staticImports(name)) {
      const match = this.members.field(classType(owner), name)
      if (match?.field.isStatic) return { kind: 'field', match, isStatic: true }
    }
    return null
  }

  matchType(match: VariableMatch): JavaType | null {
    return match.kind === 'variable' ? this.variableType(match.node) : match.match.type
  }

  /** Classes whose static member `name` is imported. */
  staticImports(name: string): string[] {
    return this.unit.imports.flatMap((entry) => {
      if (!entry.isStatic) return []
      if (entry.isWildcard) return [entry.name]
      const dot = entry.name.lastIndexOf('.')
      return entry.name.slice(dot + 1) === name ? [entry.name.slice(0, dot)] : []
    })
  }

  superclassOf(type: JavaClassType): JavaClassType | null {
    const supertypes = this.relations.directSupertypes(type)
    return supertypes.find((supertype) => this.classes.info(supertype.name)?.form !== 'interface') ?? classType('java.lang.Object')
  }

  // --- qualifiers ------------------------------------------------------------

  /** The type of a value, keeping the anonymous class of `new Foo() { ... }` for access to its own members. */
  valueType(node: ExpressionNode): JavaType | null {
    const inner = withoutParentheses(node)
    const type = this.records.type(node) !== undefined && !this.isPoly(node) ? this.recorded(node)
      : this.inProgress.has(this.rootOf(node)!) ? this.attribute(node) : this.typeOf(node)
    return inner.kind === 'New' && inner.body && type ? classType(this.classes.nameOf(inner.body)) : type
  }

  qualifier(node: ExpressionNode): Qualifier | null {
    if (node.kind === 'Name') {
      const variable = this.findVariable(node.name, node, node.from)
      if (variable) return this.valueQualifier(node, this.matchType(variable))
      const type = this.classes.resolveName(node.name, node)
      if (type) return { kind: 'type', type }
      return /^[A-Z]/.test(node.name) ? { kind: 'type', type: this.unresolvedType(node.name) } : { kind: 'package', name: node.name }
    }
    if (node.kind === 'Select') {
      const outer = this.qualifier(node.target)
      if (!outer) return this.valueQualifier(node, null)
      if (outer.kind === 'package') {
        const name = `${outer.name}.${node.name}`
        const type = this.classes.resolveQualified(name.split('.'), node)
        if (type) return { kind: 'type', type }
        return /^[A-Z]/.test(node.name) ? { kind: 'type', type: this.unresolvedType(name) } : { kind: 'package', name }
      }
      const field = this.members.field(this.relations.capture(outer.type), node.name)
      if (field) return this.valueQualifier(node, field.type)
      if (outer.kind === 'type' && outer.type.kind === 'class') {
        const nested = this.classes.memberType(outer.type.name, node.name)
        if (nested) return { kind: 'type', type: nested }
        const owner = outer.type.name
        // Neither an unknown class nor one with supplied members tells what is nested in it. Constants have no lower-case letter.
        if (/^[A-Z]\w*[a-z]/.test(node.name) && !this.classes.nodeOf(owner) && !isBundledClass(owner)) this.classes.info(`${owner}.${node.name}`)
      }
      return this.valueQualifier(node, null)
    }
    const type = this.valueType(node)
    return type && type.kind !== 'unknown' ? { kind: 'value', type } : null
  }

  private unresolvedType(name: string): JavaType {
    this.classes.info(name)
    return classType(name)
  }

  private valueQualifier(node: ExpressionNode, type: JavaType | null): Qualifier | null {
    this.records.setType(node, type)
    return type && type.kind !== 'unknown' ? { kind: 'value', type } : null
  }

  // --- expressions -----------------------------------------------------------

  /** Type an expression and everything in it, recording the results. */
  attribute(node: ExpressionNode, target: JavaType | null = null, context: InferenceContext | null = null): JavaType | null {
    const type = this.expression(node, target, context)
    if (node.kind !== 'Lambda' && node.kind !== 'MethodRef') this.records.setType(node, type)
    return type
  }

  private expression(node: ExpressionNode, target: JavaType | null, context: InferenceContext | null): JavaType | null {
    switch (node.kind) {
      case 'Literal':
        return node.literal === 'String' ? STRING : node.literal === 'null' ? NULL : primitiveType(node.literal)
      case 'Name':
      case 'Select': {
        const qualifier = this.qualifier(node)
        return qualifier?.kind === 'value' ? qualifier.type : null
      }
      case 'Missing': return null
      case 'Paren': return this.attribute(node.expression, target, context)
      case 'This': return this.thisType(node, node.qualifier)
      case 'Super': {
        const own = this.thisType(node, null)
        if (!node.qualifier) return own?.kind === 'class' ? this.superclassOf(own) : null
        const qualifier = this.qualifier(node.qualifier)
        if (qualifier?.kind !== 'type' || qualifier.type.kind !== 'class') return null
        // `Iface.super` names a direct superinterface, `Outer.super` the superclass of an enclosing class.
        return (own && this.relations.asSuper(own, qualifier.type.name)) ?? this.superclassOf(this.classes.ownType(qualifier.type.name))
      }
      case 'ClassLiteral': {
        if (!node.type) return null
        return classType('java.lang.Class', [boxed(this.typeOfTypeNode(node.type))])
      }
      case 'Index': {
        const array = this.attribute(node.target)
        this.attribute(node.index, INT)
        return array?.kind === 'array' ? array.element : null
      }
      case 'Call': return this.calls.call(node, target, context)
      case 'New': return this.calls.create(node, target, context)
      case 'NewArray': {
        const type = arrayType(this.typeOfTypeNode(node.type), node.dims)
        for (const size of node.sizes) this.attribute(size, INT)
        if (node.init) this.attribute(node.init, type)
        return type
      }
      case 'ArrayInit': {
        const element = target?.kind === 'array' ? target.element : null
        for (const child of node.elements) this.attribute(child, element)
        return target?.kind === 'array' ? target : null
      }
      case 'Unary': {
        const operand = this.attribute(node.operand)
        return node.operator === '!' ? BOOLEAN : unaryPromotion(operand)
      }
      case 'Update': return this.attribute(node.operand)
      case 'Binary': return this.binary(node)
      case 'InstanceOf':
        this.attribute(node.operand)
        return BOOLEAN
      case 'Assign': {
        const type = this.attribute(node.target)
        this.attribute(node.value, node.operator === '=' ? type : null)
        return type
      }
      case 'Conditional': {
        this.attribute(node.condition, BOOLEAN)
        this.attribute(node.whenTrue, target)
        this.attribute(node.whenFalse, target)
        return this.conditionalType(node)
      }
      case 'Cast': {
        const type = node.types[0] ? this.typeOfTypeNode(node.types[0]) : null
        this.attribute(node.operand, type)
        return type
      }
      case 'Lambda':
      case 'MethodRef': return this.calls.functionExpression(node, target)
      case 'Switch': {
        this.attributeSwitchLabels(node)
        const results = this.switchResults(node)
        for (const result of results) this.attribute(result, target)
        return results.length > 0 ? this.combinedType(results) : null
      }
    }
  }

  private thisType(node: ExpressionNode, qualifier: ExpressionNode | null): JavaType | null {
    if (qualifier) {
      const outer = this.qualifier(qualifier)
      return outer?.kind === 'type' && outer.type.kind === 'class' ? this.classes.ownType(outer.type.name) : null
    }
    const owner = this.classes.enclosingClass(node)
    return owner ? this.classes.ownType(owner) : null
  }

  private binary(node: BinaryNode): JavaType | null {
    // A long concatenation nests as deep as it has operands, so walk down its left side in a loop.
    const chain: BinaryNode[] = [node]
    for (let left = node.left; left.kind === 'Binary'; left = left.left) chain.push(left)
    let type = this.attribute(chain[chain.length - 1].left)
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      type = binaryType(chain[index].operator, type, this.attribute(chain[index].right))
      if (index > 0) this.records.setType(chain[index], type)
    }
    return type
  }

  conditionalType(node: ConditionalNode): JavaType | null {
    const types = [this.recorded(node.whenTrue), this.recorded(node.whenFalse)] as const
    return this.relations.conditional(types[0], types[1], (index, name) => fitsSmallType(index === 0 ? node.whenTrue : node.whenFalse, name))
  }

  // --- switch ----------------------------------------------------------------

  /** The expressions a switch expression can evaluate to; none for a switch statement. */
  switchResults(node: SwitchNode): ExpressionNode[] {
    if (node.parent?.kind === 'ExpressionStatement' && !isCaseResult(node.parent)) return []
    const results: ExpressionNode[] = []
    const visit = (statement: StatementNode): void => collectYields(statement, results)
    for (const entry of node.cases) {
      const [first] = entry.statements
      if (entry.isArrow && first?.kind === 'ExpressionStatement') results.push(first.expression)
      else entry.statements.forEach(visit)
    }
    return results
  }

  combinedType(results: readonly ExpressionNode[]): JavaType | null {
    const types = results.map((result) => this.recorded(result))
    let combined: JavaType | null = null
    let node: ExpressionNode | null = null
    for (let index = 0; index < results.length; index += 1) {
      const type = types[index]
      if (!type || type.kind === 'void') return null
      if (!combined) {
        combined = type
        node = results[index]
        continue
      }
      const previous = node!
      const isUniform = types.every((other) => other !== null && unboxed(other) !== null)
      combined = isUniform || type.kind === 'null' || combined.kind === 'null'
        ? this.relations.conditional(combined, type, (side, name) => fitsSmallType(side === 0 ? previous : results[index], name))
        : this.relations.lub([combined, type])
      if (!combined) return null
      if (!sameType(combined, type)) node = results[index]
    }
    return combined
  }

  attributeSwitchLabels(node: SwitchNode): void {
    const selector = this.attribute(node.selector)
    const enumClass = selector?.kind === 'class' && this.classes.info(selector.name)?.form === 'enum' ? selector : null
    for (const entry of node.cases) {
      for (const label of entry.labels) {
        if (label.kind === 'Pattern') continue
        const constant = enumClass && label.kind === 'Name' ? this.members.field(enumClass, label.name) : null
        if (constant) this.records.setType(label, constant.type)
        else this.attribute(label, selector)
      }
    }
  }

  // --- answers for the outside -----------------------------------------------

  /** Drop types that hold something unknown or a type variable that has no meaning at `place`. */
  presentable(type: JavaType | null, place: JavaNode): JavaType | null {
    if (!type || type.kind === 'unknown') return null
    const clean = this.withoutForeignVariables(withoutCaptures(solved(type)), place)
    return isComplete(clean) ? clean : null
  }

  /**
   * Take type variables that have no meaning at `place` for unknown. A member of an inner class can leave one of the generic
   * class around it, whose arguments the type of the inner class does not tell.
   */
  withoutForeignVariables(type: JavaType, place: JavaNode): JavaType {
    if (type.kind !== 'typeVariable') return mapType(type, (part) => this.withoutForeignVariables(part, place))
    const named = this.classes.resolveName(type.name, place)
    return named && sameType(named, type) ? type : UNKNOWN
  }
}

export function binaryType(operator: string, left: JavaType | null, right: JavaType | null): JavaType | null {
  switch (operator) {
    case '&&': case '||': case '==': case '!=': case '<': case '>': case '<=': case '>=': return BOOLEAN
    case '<<': case '>>': case '>>>': return unaryPromotion(left)
    case '+':
      if (isClass(left, STRING.name) || isClass(right, STRING.name)) return STRING
      return binaryPromotion(left, right)
    case '&': case '|': case '^': {
      const isBoolean = (type: JavaType | null): boolean => type !== null && isPrimitive(unboxed(type), 'boolean')
      return isBoolean(left) && isBoolean(right) ? BOOLEAN : binaryPromotion(left, right)
    }
    default:
      // Whatever the other operand is, `double` wins.
      if (isPrimitive(left && unboxed(left), 'double')) return binaryPromotion(left, left)
      if (isPrimitive(right && unboxed(right), 'double')) return binaryPromotion(right, right)
      return binaryPromotion(left, right)
  }
}

/** Whether an `int` constant adopts the smaller type of the other operand, as in `flag ? 'a' : 0`. */
function fitsSmallType(node: ExpressionNode, name: string): boolean {
  const inner = withoutParentheses(node)
  const literal = inner.kind === 'Unary' && inner.operator === '-' ? inner.operand : inner
  if (literal.kind !== 'Literal' || literal.literal !== 'int') return false
  const value = Number(literal.text.replaceAll('_', '')) * (literal === inner ? 1 : -1)
  if (name === 'char') return value >= 0 && value <= 0xffff
  if (name === 'byte') return value >= -128 && value <= 127
  return name === 'short' && value >= -32768 && value <= 32767
}

function collectYields(node: JavaNode, results: ExpressionNode[]): void {
  switch (node.kind) {
    case 'Yield': results.push(node.value); break
    case 'Block': node.statements.forEach((child) => collectYields(child, results)); break
    case 'If':
      collectYields(node.whenTrue, results)
      if (node.whenFalse) collectYields(node.whenFalse, results)
      break
    case 'While':
    case 'Do':
    case 'For':
    case 'ForEach':
    case 'Labeled': collectYields(node.body, results); break
    case 'Synchronized': collectYields(node.block, results); break
    case 'Try':
      collectYields(node.block, results)
      for (const clause of node.catches) collectYields(clause.block, results)
      break
    case 'ExpressionStatement':
      // A nested switch statement may yield from the outer switch expression only through its own cases.
      if (node.expression.kind === 'Switch') {
        for (const entry of node.expression.cases) entry.statements.forEach((child) => collectYields(child, results))
      }
      break
    default: break
  }
}

/** Whether a statement is the value of an arrow case in a switch expression. */
export function isCaseResult(node: JavaNode): boolean {
  if (node.kind !== 'ExpressionStatement' || node.parent?.kind !== 'Case' || !node.parent.isArrow) return false
  return isSwitchExpression(node.parent.parent as SwitchNode)
}

function isSwitchExpression(node: SwitchNode): boolean {
  return node.parent?.kind !== 'ExpressionStatement' || isCaseResult(node.parent)
}

function enclosingLambda(node: JavaNode): LambdaNode | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.kind === 'Lambda') return current
    if (current.kind === 'Method' || current.kind === 'Class') return null
  }
  return null
}

function enclosingSwitch(node: JavaNode): SwitchNode | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.kind === 'Switch' && isSwitchExpression(current)) return current
    if (current.kind === 'Lambda' || current.kind === 'Method' || current.kind === 'Class') return null
  }
  return null
}

export function enclosingMethod(node: JavaNode): MethodNode | null {
  for (let current = node.parent; current; current = current.parent) {
    if (current.kind === 'Method') return current
    if (current.kind === 'Lambda' || current.kind === 'Class') return null
  }
  return null
}
