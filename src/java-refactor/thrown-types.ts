import type { JavaType } from '../java-types'
import type { JavaSyntaxNode } from './types'
import { children } from './syntax'
import { textOf, type JavaCode } from './scope'
import { covers } from './selection'

/** Library classes whose methods throw only what no one has to declare. */
const UNCHECKED_OWNER = /^java\.(?:lang\.(?!(?:Thread|Class|ClassLoader|Process\w*|Runtime|AutoCloseable|Appendable)$)\w+|util\.(?!(?:concurrent|jar|zip|logging|prefs)\.|Properties$|Formatter$)[\w.]+|math\.\w+|io\.PrintStream)$/
const INTERRUPTED = /^java\.lang\.(?:Thread\.(?:sleep|join)|Object\.wait)$/
const THROWERS = new Set(['MethodInvocation', 'ObjectCreationExpression', 'ExplicitConstructorInvocation', 'ThrowStatement', 'Resource'])

function classNamed(name: string): JavaType {
  return { kind: 'class', name, args: [] }
}

/**
 * The checked exceptions that a method with this code has to declare. What an
 * unknown call throws is not known, but the code around it handles it, so then
 * everything that is handled there is declared.
 */
export function thrownJavaTypes(code: JavaCode, nodes: readonly JavaSyntaxNode[], callable: JavaSyntaxNode | null): JavaType[] {
  const { root, types } = code
  const resolved = (node: JavaSyntaxNode): JavaType[] => {
    const type = types.resolveType(textOf(code, node), node.from)
    return type ? [type] : []
  }
  const typeNodes = (node: JavaSyntaxNode | null): JavaSyntaxNode[] => (
    node ? children(node).filter((child) => child.name === 'TypeName' || child.name === 'ScopedTypeName') : []
  )
  const isKind = (type: JavaType, kind: JavaType): boolean => types.isAssignable(type, kind) === true
  const isChecked = (type: JavaType): boolean => (
    !isKind(type, classNamed('java.lang.RuntimeException')) && !isKind(type, classNamed('java.lang.Error'))
  )
  const caughtAround = (node: JavaSyntaxNode, isOutside: (statement: JavaSyntaxNode) => boolean): JavaType[] => {
    const result: JavaType[] = []
    for (let child = node, parent = node.parent; parent && !isOutside(parent); child = parent, parent = parent.parent) {
      if (!/^Try/.test(parent.name) || child.name === 'CatchClause' || child.name === 'FinallyClause') continue
      result.push(...parent.getChildren('CatchClause')
        .flatMap((clause) => typeNodes(clause.getChild('CatchFormalParameter')?.getChild('CatchType') ?? null)).flatMap(resolved))
    }
    return result
  }
  /** Null when it is not known. */
  const thrownBy = (node: JavaSyntaxNode): JavaType[] | null => {
    if (node.name === 'Resource') return null
    if (node.name === 'ThrowStatement') {
      const value = children(node).find((child) => child.name !== 'throw')
      const type = value && types.typeOf(value)
      return type ? [type] : null
    }
    const method = types.methodOf(node)
    if (method?.declaration) {
      const declared = root.resolveInner(method.declaration.from, 1).parent
      return typeNodes(declared?.getChild('Throws') ?? null).flatMap(resolved)
    }
    const type = node.name === 'ObjectCreationExpression' ? types.typeOf(node) : null
    if (type && isKind(type, classNamed('java.lang.Throwable'))) return []
    const owner = method?.declaringType ?? (type?.kind === 'class' ? type.name : null)
    if (method && INTERRUPTED.test(`${owner}.${method.name}`)) return [classNamed('java.lang.InterruptedException')]
    // A constructor that a class of this file does not declare.
    const isOwn = !method && types.visibleTypes(node.from).some((candidate) => candidate.qualifiedName === owner)
    return owner && (isOwn || UNCHECKED_OWNER.test(owner)) ? [] : null
  }

  const isAround = (statement: JavaSyntaxNode): boolean => nodes.every((node) => covers(statement, node))
  const handled = callable ? [
    ...caughtAround(nodes[0], (statement) => covers(statement, callable)),
    ...typeNodes(callable.getChild('Throws')).flatMap(resolved),
  ] : []
  const thrown: JavaType[] = []
  const visit = (node: JavaSyntaxNode): void => {
    if (node.name === 'LambdaExpression' || node.name === 'ClassBody' || node.name === 'ClassDeclaration') return
    if (THROWERS.has(node.name)) {
      const caught = caughtAround(node, (statement) => isAround(statement) && !nodes.some((own) => covers(own, statement)))
      const escaping = thrownBy(node)?.filter((type) => !caught.some((other) => isKind(type, other)))
        // The code compiles, so something handles what is thrown here.
        .filter((type) => callable?.name === 'LambdaExpression' || handled.some((other) => types.isAssignable(type, other) !== false))
      thrown.push(...escaping ?? handled)
    }
    children(node).forEach(visit)
  }
  nodes.forEach(visit)
  const names = new Set<string>()
  return thrown.filter(isChecked).filter((type) => {
    const name = types.format(type)
    if (names.has(name) || thrown.some((other) => types.format(other) !== name && isKind(type, other))) return false
    names.add(name)
    return true
  })
}
