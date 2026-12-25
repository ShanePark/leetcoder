/**
 * The syntax tree of the type engine.
 *
 * The editor's highlighting tree is not used because it binds `%` weaker than
 * `+`, has no records, switch expressions or patterns, and may cover only part
 * of a document. Ranges are source offsets, so both trees describe the same
 * text and a highlighting node can be looked up here by its range.
 */
export interface NodeBase {
  from: number
  to: number
  /** Set for every node but the unit once parsing has finished. */
  parent: JavaNode
}

export interface TypeSegment {
  name: string
  from: number
  to: number
  /** Type arguments; an empty list is a diamond and null means none were written. */
  args: TypeNode[] | null
}

export interface TypeNode extends NodeBase {
  kind: 'Type'
  /** `int`, `void`, or null for a named type. */
  primitive: string | null
  segments: TypeSegment[]
  dims: number
  wildcard: 'any' | 'extends' | 'super' | null
  bound: TypeNode | null
  /** The arguments of all segments, listed once more so that traversal finds them. */
  args: TypeNode[]
}

export type VariableRole = 'local' | 'parameter' | 'lambdaParameter' | 'for' | 'forEach' | 'catch' | 'resource'
  | 'pattern' | 'field' | 'enumConstant' | 'recordComponent'

export interface VariableNode extends NodeBase {
  kind: 'Variable'
  role: VariableRole
  name: string
  nameFrom: number
  nameTo: number
  /** Null for a lambda parameter without a type and for an enum constant. */
  type: TypeNode | null
  /** Further alternatives of a multi-catch parameter. */
  alternatives: TypeNode[]
  /** Brackets after the name, plus one for a varargs parameter. */
  dims: number
  varargs: boolean
  init: ExpressionNode | null
  modifiers: readonly string[]
  /** Arguments and class body of an enum constant. */
  args: ExpressionNode[]
  body: ClassNode | null
}

export interface LiteralNode extends NodeBase {
  kind: 'Literal'
  literal: 'int' | 'long' | 'float' | 'double' | 'char' | 'String' | 'boolean' | 'null'
  text: string
}
export interface NameNode extends NodeBase { kind: 'Name'; name: string }
export interface MissingNode extends NodeBase { kind: 'Missing' }
export interface SelectNode extends NodeBase {
  kind: 'Select'
  target: ExpressionNode
  /** Empty while the member name has not been typed. */
  name: string
  nameFrom: number
  nameTo: number
}
export interface ThisNode extends NodeBase { kind: 'This'; qualifier: ExpressionNode | null }
export interface SuperNode extends NodeBase { kind: 'Super'; qualifier: ExpressionNode | null }
export interface ClassLiteralNode extends NodeBase { kind: 'ClassLiteral'; type: TypeNode | null }
export interface IndexNode extends NodeBase { kind: 'Index'; target: ExpressionNode; index: ExpressionNode }
export interface CallNode extends NodeBase {
  kind: 'Call'
  /** `this(...)` and `super(...)` calls have the name `this` or `super`. */
  target: ExpressionNode | null
  typeArgs: TypeNode[]
  name: string
  nameFrom: number
  nameTo: number
  args: ExpressionNode[]
  argsFrom: number
  argsTo: number
}
export interface NewNode extends NodeBase {
  kind: 'New'
  outer: ExpressionNode | null
  type: TypeNode
  args: ExpressionNode[]
  argsFrom: number
  argsTo: number
  body: ClassNode | null
}
export interface NewArrayNode extends NodeBase {
  kind: 'NewArray'
  type: TypeNode
  sizes: ExpressionNode[]
  /** All dimensions, with or without a size. */
  dims: number
  init: ArrayInitNode | null
}
export interface ArrayInitNode extends NodeBase { kind: 'ArrayInit'; elements: ExpressionNode[] }
export interface UnaryNode extends NodeBase { kind: 'Unary'; operator: string; operand: ExpressionNode }
export interface UpdateNode extends NodeBase { kind: 'Update'; operator: string; operand: ExpressionNode }
export interface BinaryNode extends NodeBase {
  kind: 'Binary'
  operator: string
  left: ExpressionNode
  right: ExpressionNode
}
export interface InstanceOfNode extends NodeBase { kind: 'InstanceOf'; operand: ExpressionNode; pattern: PatternNode }
export interface AssignNode extends NodeBase {
  kind: 'Assign'
  operator: string
  target: ExpressionNode
  value: ExpressionNode
}
export interface ConditionalNode extends NodeBase {
  kind: 'Conditional'
  condition: ExpressionNode
  whenTrue: ExpressionNode
  whenFalse: ExpressionNode
}
export interface CastNode extends NodeBase { kind: 'Cast'; types: TypeNode[]; operand: ExpressionNode }
export interface ParenNode extends NodeBase { kind: 'Paren'; expression: ExpressionNode }
export interface LambdaNode extends NodeBase {
  kind: 'Lambda'
  parameters: VariableNode[]
  body: ExpressionNode | BlockNode
}
export interface MethodRefNode extends NodeBase {
  kind: 'MethodRef'
  target: ExpressionNode | TypeNode
  name: string
  nameFrom: number
  nameTo: number
}
export interface SwitchNode extends NodeBase { kind: 'Switch'; selector: ExpressionNode; cases: CaseNode[] }

/** A type test: a plain type, a type with a variable, or a record pattern. */
export interface PatternNode extends NodeBase {
  kind: 'Pattern'
  type: TypeNode
  variable: VariableNode | null
  nested: PatternNode[] | null
}
export interface CaseNode extends NodeBase {
  kind: 'Case'
  labels: (ExpressionNode | PatternNode)[]
  guard: ExpressionNode | null
  isArrow: boolean
  /** An arrow case with an expression holds one expression statement. */
  statements: StatementNode[]
}

export type ExpressionNode = LiteralNode | NameNode | MissingNode | SelectNode | ThisNode | SuperNode | ClassLiteralNode
  | IndexNode | CallNode | NewNode | NewArrayNode | ArrayInitNode | UnaryNode | UpdateNode | BinaryNode | InstanceOfNode
  | AssignNode | ConditionalNode | CastNode | ParenNode | LambdaNode | MethodRefNode | SwitchNode

export interface BlockNode extends NodeBase { kind: 'Block'; statements: StatementNode[] }
export interface LocalNode extends NodeBase { kind: 'Local'; variables: VariableNode[]; type: TypeNode }
export interface LocalClassNode extends NodeBase { kind: 'LocalClass'; declaration: ClassNode }
export interface ExpressionStatementNode extends NodeBase { kind: 'ExpressionStatement'; expression: ExpressionNode }
export interface IfNode extends NodeBase {
  kind: 'If'
  condition: ExpressionNode
  whenTrue: StatementNode
  whenFalse: StatementNode | null
}
export interface WhileNode extends NodeBase { kind: 'While' | 'Do'; condition: ExpressionNode; body: StatementNode }
export interface ForNode extends NodeBase {
  kind: 'For'
  init: (LocalNode | ExpressionStatementNode)[]
  condition: ExpressionNode | null
  update: ExpressionNode[]
  body: StatementNode
}
export interface ForEachNode extends NodeBase {
  kind: 'ForEach'
  variable: VariableNode
  iterable: ExpressionNode
  body: StatementNode
}
export interface ReturnNode extends NodeBase { kind: 'Return'; value: ExpressionNode | null }
export interface ThrowNode extends NodeBase { kind: 'Throw'; value: ExpressionNode }
export interface YieldNode extends NodeBase { kind: 'Yield'; value: ExpressionNode }
export interface JumpNode extends NodeBase { kind: 'Jump'; keyword: string; label: string | null }
export interface TryNode extends NodeBase {
  kind: 'Try'
  resources: (VariableNode | ExpressionNode)[]
  block: BlockNode
  catches: CatchNode[]
  finallyBlock: BlockNode | null
}
export interface CatchNode extends NodeBase { kind: 'Catch'; variable: VariableNode | null; block: BlockNode }
export interface SynchronizedNode extends NodeBase { kind: 'Synchronized'; lock: ExpressionNode; block: BlockNode }
export interface LabeledNode extends NodeBase { kind: 'Labeled'; label: string; body: StatementNode }
export interface AssertNode extends NodeBase { kind: 'Assert'; condition: ExpressionNode; detail: ExpressionNode | null }
export interface EmptyNode extends NodeBase { kind: 'Empty' }

export type StatementNode = BlockNode | LocalNode | LocalClassNode | ExpressionStatementNode | IfNode | WhileNode | ForNode
  | ForEachNode | ReturnNode | ThrowNode | YieldNode | JumpNode | TryNode | SynchronizedNode | LabeledNode | AssertNode
  | EmptyNode

export interface TypeParameterNode extends NodeBase { kind: 'TypeParameter'; name: string; bounds: TypeNode[] }
export interface ClassNode extends NodeBase {
  kind: 'Class'
  form: 'class' | 'interface' | 'enum' | 'record' | 'annotation' | 'anonymous'
  /** Empty for an anonymous class. */
  name: string
  nameFrom: number
  nameTo: number
  modifiers: readonly string[]
  typeParameters: TypeParameterNode[]
  extendsTypes: TypeNode[]
  implementsTypes: TypeNode[]
  permitsTypes: TypeNode[]
  /** Record components and enum constants. */
  components: VariableNode[]
  constants: VariableNode[]
  members: MemberNode[]
  bodyFrom: number
  bodyTo: number
}
export interface MethodNode extends NodeBase {
  kind: 'Method'
  /** The class name for a constructor. */
  name: string
  nameFrom: number
  nameTo: number
  isConstructor: boolean
  /** A record constructor without a parameter list. */
  isCompact: boolean
  modifiers: readonly string[]
  typeParameters: TypeParameterNode[]
  returnType: TypeNode | null
  /** Brackets after the parameter list. */
  dims: number
  parameters: VariableNode[]
  throwsTypes: TypeNode[]
  body: BlockNode | null
}
export interface FieldNode extends NodeBase { kind: 'Field'; type: TypeNode; variables: VariableNode[] }
export interface InitializerNode extends NodeBase { kind: 'Initializer'; isStatic: boolean; body: BlockNode }
export type MemberNode = ClassNode | MethodNode | FieldNode | InitializerNode

export interface ImportNode { name: string; isStatic: boolean; isWildcard: boolean; from: number; to: number }
export interface UnitNode extends NodeBase {
  kind: 'Unit'
  packageName: string
  imports: ImportNode[]
  types: ClassNode[]
}

export type JavaNode = ExpressionNode | StatementNode | MemberNode | TypeNode | VariableNode | PatternNode | CaseNode
  | CatchNode | TypeParameterNode | UnitNode

const EXPRESSION_KINDS = new Set<string>([
  'Literal', 'Name', 'Missing', 'Select', 'This', 'Super', 'ClassLiteral', 'Index', 'Call', 'New', 'NewArray', 'ArrayInit',
  'Unary', 'Update', 'Binary', 'InstanceOf', 'Assign', 'Conditional', 'Cast', 'Paren', 'Lambda', 'MethodRef', 'Switch',
])

export function isExpression(node: JavaNode): node is ExpressionNode {
  return EXPRESSION_KINDS.has(node.kind)
}

/** Child properties of every node kind, in source order. */
const CHILDREN: Record<JavaNode['kind'], readonly string[]> = {
  Unit: ['types'],
  Class: ['typeParameters', 'extendsTypes', 'implementsTypes', 'permitsTypes', 'components', 'constants', 'members'],
  Method: ['typeParameters', 'returnType', 'parameters', 'throwsTypes', 'body'],
  Field: ['type', 'variables'],
  Initializer: ['body'],
  TypeParameter: ['bounds'],
  // Variables of one declaration share its type node, which the declaration owns.
  Variable: ['type', 'alternatives', 'init', 'args', 'body'],
  Type: ['args', 'bound'],
  Pattern: ['type', 'variable', 'nested'],
  Case: ['labels', 'guard', 'statements'],
  Catch: ['variable', 'block'],
  Block: ['statements'],
  Local: ['type', 'variables'],
  LocalClass: ['declaration'],
  ExpressionStatement: ['expression'],
  If: ['condition', 'whenTrue', 'whenFalse'],
  While: ['condition', 'body'],
  Do: ['body', 'condition'],
  For: ['init', 'condition', 'update', 'body'],
  ForEach: ['variable', 'iterable', 'body'],
  Return: ['value'],
  Throw: ['value'],
  Yield: ['value'],
  Jump: [],
  Try: ['resources', 'block', 'catches', 'finallyBlock'],
  Synchronized: ['lock', 'block'],
  Labeled: ['body'],
  Assert: ['condition', 'detail'],
  Empty: [],
  Literal: [],
  Name: [],
  Missing: [],
  Select: ['target'],
  This: ['qualifier'],
  Super: ['qualifier'],
  ClassLiteral: ['type'],
  Index: ['target', 'index'],
  Call: ['target', 'typeArgs', 'args'],
  New: ['outer', 'type', 'args', 'body'],
  NewArray: ['type', 'sizes', 'init'],
  ArrayInit: ['elements'],
  Unary: ['operand'],
  Update: ['operand'],
  Binary: ['left', 'right'],
  InstanceOf: ['operand', 'pattern'],
  Assign: ['target', 'value'],
  Conditional: ['condition', 'whenTrue', 'whenFalse'],
  Cast: ['types', 'operand'],
  Paren: ['expression'],
  Lambda: ['parameters', 'body'],
  MethodRef: ['target'],
  Switch: ['selector', 'cases'],
}

export function forEachChild(node: JavaNode, visit: (child: JavaNode) => void): void {
  for (const key of CHILDREN[node.kind]) {
    const value = (node as unknown as Record<string, JavaNode | JavaNode[] | null>)[key]
    if (Array.isArray(value)) for (const child of value) visit(child)
    else if (value) visit(value)
  }
}

/** Link children to parents, and let a node reach as far as its type does and an absent operand at its end. */
export function setParents(node: JavaNode): void {
  forEachChild(node, (child) => {
    if (node.kind === 'Variable' && child.kind === 'Type' && child.parent) return
    child.parent = node
    setParents(child)
    if (child.from < node.from) node.from = child.from
    if (child.to > node.to) node.to = child.to
  })
}
