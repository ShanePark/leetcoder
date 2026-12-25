import type { JavaSyntax } from '../../java-recovery'
import type { JavaMethod, JavaTypeModel, JavaVariable } from '../../java-types'
import { isJavaExpression, isJavaVariableName, isMember, textOf, variableAt, type JavaFile } from '../scope'
import { children, descendants, methodInvocationName } from '../syntax'
import type { JavaSyntaxNode } from '../types'

type Node = JavaSyntaxNode

const COMMENTS = new Set(['LineComment', 'BlockComment'])

/** The children of a node without comments. */
export function codeOf(node: Node): Node[] {
  return children(node).filter((child) => !COMMENTS.has(child.name))
}

/** Whether a node has a value: an expression, or an array initializer, which has one only where its array is declared. */
export function hasValue(node: Node): boolean {
  return isJavaExpression(node) || node.name === 'ArrayInitializer' || node.name === 'super'
}

export function operandsOf(node: Node): Node[] {
  return children(node).filter(hasValue)
}

/** The whole `this.count` or `node.count` around the name of a member, otherwise the name itself. */
export function accessOf(name: Node): Node {
  return name.parent?.name === 'FieldAccess' && name.parent.lastChild!.from === name.from ? name.parent : name
}

/** The name of the variable that `count`, `this.count`, or `node.count` stands for. */
export function accessedName(access: Node): Node | null {
  const name = access.name === 'FieldAccess' ? access.lastChild! : access
  return isJavaVariableName(name) ? name : null
}

export function withoutParentheses(node: Node): Node {
  const inner = node.name === 'ParenthesizedExpression' ? operandsOf(node)[0] : undefined
  return inner ? withoutParentheses(inner) : node
}

export function outsideParentheses(node: Node): Node {
  return node.parent?.name === 'ParenthesizedExpression' ? outsideParentheses(node.parent) : node
}

export function argumentsOf(call: Node): Node[] {
  const list = call.getChild('ArgumentList')
  return list ? operandsOf(list) : []
}

export function receiverOf(call: Node): Node | null {
  const first = codeOf(call)[0]
  return hasValue(first) ? first : null
}

/** The variables, methods, and classes of a file, with every place that mentions them. */
export class JavaCodeIndex implements JavaFile {
  readonly source: string
  readonly syntax: JavaSyntax
  readonly root: Node
  readonly types: JavaTypeModel
  readonly line: (position: number) => number
  readonly nodes: readonly Node[]
  private readonly names = new Map<string, Node[]>()
  private readonly definitions = new Map<number, Node>()
  private readonly methods = new Map<string, Node[]>()
  private readonly classes = new Map<string, Node>()
  private readonly variables = new Map<number, JavaVariable | null>()
  private readonly written = new Map<number, boolean>()

  constructor({ source, syntax, root, types, line }: JavaFile) {
    this.source = source
    this.syntax = syntax
    this.root = root
    this.types = types
    this.line = line
    this.nodes = descendants(root)
    const add = (map: Map<string, Node[]>, key: string, node: Node): void => {
      const known = map.get(key)
      if (known) known.push(node)
      else map.set(key, [node])
    }
    for (const node of this.nodes) {
      if (isJavaVariableName(node)) add(this.names, this.text(node), node)
      if (node.name !== 'Definition') continue
      this.definitions.set(node.from, node)
      if (node.parent?.name === 'MethodDeclaration') add(this.methods, `${this.text(node)}/${parameterCount(node.parent)}`, node.parent)
      if (/^(?:Class|Interface|Enum|Record)Declaration$/.test(node.parent?.name ?? '')) {
        const name = types.typeNameOf(node)?.qualifiedName
        if (name) this.classes.set(name, node.parent!)
      }
    }
  }

  text(node: { from: number; to: number }): string {
    return textOf(this, node)
  }

  // --- variables -------------------------------------------------------------

  variable(name: Node): JavaVariable | null {
    let variable = this.variables.get(name.from)
    if (variable === undefined) this.variables.set(name.from, variable = variableAt(this, name))
    return variable
  }

  /** The declared name at a position of this file. */
  definitionAt(position: number): Node | null {
    return this.definitions.get(position) ?? null
  }

  initializerOf(variable: JavaVariable): Node | null {
    const declarator = variable.declaration && this.definitionAt(variable.declaration.from)?.parent
    return declarator && declarator.name === 'VariableDeclarator' && declarator.getChild('AssignOp') ? codeOf(declarator).at(-1)! : null
  }

  /** Every mention of a variable, and of members of its name whose owner is not known. */
  references(variable: JavaVariable): Node[] {
    return (this.names.get(variable.name) ?? []).filter((name) => {
      const found = this.variable(name)
      return found ? found.declaration?.from === variable.declaration?.from : isMember(variable) && accessOf(name) !== name
    })
  }

  isWrite(name: Node): boolean {
    const access = outsideParentheses(accessOf(name))
    return access.parent?.name === 'UpdateExpression'
      || (access.parent?.name === 'AssignmentExpression' && codeOf(access.parent)[0].from === access.from)
  }

  /** Whether a variable of this file changes after its declaration. */
  isWritten(variable: JavaVariable): boolean {
    const key = variable.declaration?.from
    if (key === undefined) return !variable.isFinal
    let result = this.written.get(key)
    if (result === undefined) this.written.set(key, result = this.references(variable).some((name) => this.isWrite(name)))
    return result
  }

  // --- classes and calls -------------------------------------------------------

  /** The declaration of a class of this file. */
  classNamed(qualifiedName: string): Node | null {
    return this.classes.get(qualifiedName) ?? null
  }

  nameOf(call: Node): string {
    return methodInvocationName(this.source, call) ?? ''
  }

  /** Whether a call or creation goes to a class of the Java library. */
  isLibraryCall(call: Node): boolean {
    return /^java\./.test(this.types.methodOf(call)?.declaringType ?? '')
  }

  /** Methods of this file that a call can run, overriding ones included. */
  methodsRunBy(call: Node): Node[] {
    const method = this.types.methodOf(call)
    // `sum(int... values)` has one parameter, however many arguments a call passes.
    const declared = this.methods.get(`${this.nameOf(call)}/${method?.parameters.length ?? argumentsOf(call).length}`) ?? []
    if (!method) {
      const receiver = receiverOf(call)
      const type = receiver && this.types.typeOf(receiver)
      return type?.kind === 'class' && /^java\./.test(type.name) ? [] : declared
    }
    const declaration = method.declaration && this.definitionAt(method.declaration.from)!.parent!
    const overriding = method.isStatic ? [] : declared.filter((candidate) => candidate !== declaration && this.overrides(candidate, method))
    return declaration ? [declaration, ...overriding] : overriding
  }

  private overrides(candidate: Node, method: JavaMethod): boolean {
    const owner = this.types.methodOf(candidate.getChild('Definition')!)?.declaringType
    return owner !== undefined && this.types.asSuper({ kind: 'class', name: owner, args: [] }, method.declaringType) !== null
  }

  /** Methods that library classes call on their own to compare or print objects. */
  comparisonMethods(): Node[] {
    return ['equals/1', 'hashCode/0', 'compareTo/1', 'compare/2', 'toString/0'].flatMap((key) => this.methods.get(key) ?? [])
  }
}

function parameterCount(method: Node): number {
  const parameters = method.getChild('FormalParameters')
  return parameters ? children(parameters).filter((child) => /Parameter$/.test(child.name)).length : 0
}
