import type { JavaMethod, JavaRange, JavaVariable } from './api'
import type { Attribution } from './attribution'
import type { JavaMethodInfo } from './class-info'
import type { Callable, FieldMatch } from './members'
import type { JavaNode, VariableNode } from './syntax'
import { withoutCaptures } from './types'

/** Turns the engine's own records of variables and methods into the ones that callers see. */
export class Descriptions {
  constructor(private readonly attribution: Attribution) {}

  variable(node: VariableNode): JavaVariable {
    const { attribution } = this
    const isMember = node.role === 'field' || node.role === 'enumConstant' || node.role === 'recordComponent'
    const owner = isMember ? attribution.classes.enclosingClass(node.parent) : null
    const field = owner ? attribution.classes.info(owner)?.fields.find((candidate) => candidate.node === node) : null
    if (field) return this.field({ field, type: field.type }, true)
    return {
      name: node.name,
      type: attribution.presentable(attribution.variableType(node), node),
      kind: node.role,
      isStatic: false,
      isFinal: node.modifiers.includes('final'),
      hasInitializer: node.init !== null || (node.role !== 'local' && node.role !== 'for'),
      accessible: true,
      declaration: { from: node.nameFrom, to: node.nameTo },
      scope: scopeOf(node),
      declaringType: null,
    }
  }

  field({ field, type }: FieldMatch, accessible: boolean): JavaVariable {
    const { node } = field
    const body = node && this.attribution.classes.nodeOf(field.owner)
    return {
      name: field.name,
      type: type !== null && type.kind !== 'unknown' ? withoutCaptures(type) : null,
      kind: node ? node.role : 'field',
      isStatic: field.isStatic,
      isFinal: field.isFinal,
      hasInitializer: !node || node.init !== null || node.role !== 'field',
      accessible,
      declaration: node && { from: node.nameFrom, to: node.nameTo },
      scope: body && { from: body.bodyFrom, to: body.bodyTo },
      declaringType: field.owner,
    }
  }

  method({ method, typeParameters, parameters, returnType }: Callable, accessible: boolean): JavaMethod {
    const isConstructor = method.name === '<init>'
    return {
      name: method.name,
      parameters: parameters.map((type, index) => ({ name: method.parameters[index].name, type: withoutCaptures(type) })),
      isVarargs: method.isVarargs,
      isStatic: method.isStatic,
      isAbstract: method.isAbstract,
      isConstructor,
      returnType: isConstructor ? this.attribution.classes.ownType(method.owner) : withoutCaptures(returnType),
      typeParameters,
      accessible,
      declaringType: method.owner,
      declaration: method.node && { from: method.node.nameFrom, to: method.node.nameTo },
    }
  }

  /** A method as its class declares it. */
  declaredMethod(method: JavaMethodInfo): JavaMethod {
    return this.method({
      method,
      typeParameters: method.typeParameters,
      parameters: method.parameters.map((parameter) => parameter.type),
      returnType: method.returnType,
      substitution: new Map(),
    }, true)
  }
}

export function rangeOf(node: JavaNode): JavaRange {
  return { from: node.from, to: node.to }
}

/** Where a local variable can be used, from its declaration to the end of the construct that declares it. */
function scopeOf(node: VariableNode): JavaRange {
  let owner: JavaNode = node.parent
  if (owner.kind === 'Local') owner = owner.parent
  if (node.role === 'pattern') while (owner.parent && owner.kind !== 'Block' && owner.kind !== 'Case') owner = owner.parent
  return { from: node.nameFrom, to: owner.to }
}
