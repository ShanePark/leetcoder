import type { JavaMethod, JavaRange, JavaTypeName, JavaVariable } from './api'
import type { Attribution, VariableMatch } from './attribution'
import type { JavaMethodInfo } from './class-info'
import type { Descriptions } from './descriptions'
import type { FieldMatch } from './members'
import type { Positions } from './positions'
import type { ExpressionNode, JavaNode, NewNode, SelectNode, TypeNode } from './syntax'
import { erasure, sameType, type JavaType } from './types'

/** What the names in the file stand for. */
export class Symbols {
  constructor(
    private readonly attribution: Attribution,
    private readonly positions: Positions,
    private readonly descriptions: Descriptions,
  ) {}

  // --- variables -------------------------------------------------------------

  variable(range: JavaRange): JavaVariable | null {
    const { attribution, descriptions } = this
    for (let node: JavaNode | null = this.positions.nodeAt(range.from, true); node && node.from <= range.from; node = node.parent) {
      if (node.to < range.to) continue
      if (node.kind === 'Variable') {
        return node.nameFrom === range.from && node.nameTo === range.to && node.name ? descriptions.variable(node) : null
      }
      if (node.kind === 'Name') {
        if (node.from !== range.from || node.to !== range.to) return null
        const enumeration = this.caseEnum(node)
        const match = enumeration ? attribution.members.field(enumeration, node.name) : null
        const found: VariableMatch | null = match ? { kind: 'field', match, isStatic: false }
          : attribution.findVariable(node.name, node, node.from)
        if (!found) return null
        return found.kind === 'variable' ? descriptions.variable(found.node)
          : descriptions.field(found.match, found.match.field.isStatic || !found.isStatic)
      }
      if (node.kind === 'Select' && node.nameTo === range.to && (node.nameFrom === range.from || node.from === range.from)) {
        const field = this.selectedField(node)
        return field && descriptions.field(field, true)
      }
      if (node.from < range.from && node.kind !== 'Select' && node.kind !== 'Call') return null
    }
    return null
  }

  /** The enum whose constant a case label names. */
  private caseEnum(node: ExpressionNode): JavaType | null {
    if (node.parent?.kind !== 'Case' || !node.parent.labels.includes(node) || node.parent.parent.kind !== 'Switch') return null
    return this.attribution.typeOf(node.parent.parent.selector)
  }

  private selectedField(node: SelectNode): FieldMatch | null {
    this.attribution.ensureAttributed(node)
    const qualifier = this.attribution.qualifier(node.target)
    return qualifier && qualifier.kind !== 'package' ? this.attribution.members.field(qualifier.type, node.name) : null
  }

  // --- methods ---------------------------------------------------------------

  method(range: JavaRange): JavaMethod | null {
    const { attribution, descriptions } = this
    for (let node: JavaNode | null = this.positions.nodeAt(range.from, true); node; node = node.parent) {
      if (node.kind === 'Method' && node.nameFrom === range.from) {
        const owner = attribution.classes.enclosingClass(node)
        const info = owner ? attribution.classes.info(owner) : null
        const method = [...info?.methods ?? [], ...info?.constructors ?? []].find((candidate) => candidate.node === node)
        return method ? descriptions.declaredMethod(method) : null
      }
      if (node.kind !== 'Call' && node.kind !== 'MethodRef' && node.kind !== 'New') continue
      const isWhole = node.from === range.from && node.to === range.to
      const isName = node.kind === 'New' ? isCreatedName(node, range) : node.nameFrom === range.from && node.nameTo === range.to
      if (!isWhole && !isName) continue
      attribution.ensureAttributed(node)
      const callable = attribution.records.call(node)?.callable
      if (!callable) return null
      const { method } = callable
      // Nothing in the file declares the constructor that every class has by default.
      const isImplicit = method.name === '<init>' && !method.node && attribution.classes.nodeOf(method.owner) !== null
      return isImplicit ? null : descriptions.method(callable, true)
    }
    return null
  }

  superMethods(method: JavaMethod): JavaMethod[] {
    const { classes, members } = this.attribution
    const declared = classes.info(method.declaringType)?.methods.find((candidate) => isSameMethod(candidate, method))
    return declared ? members.overridden(declared).map((other) => this.descriptions.declaredMethod(other)) : []
  }

  // --- types -----------------------------------------------------------------

  typeName(range: JavaRange): JavaTypeName | null {
    const { classes } = this.attribution
    for (let node: JavaNode | null = this.positions.nodeAt(range.from, true); node; node = node.parent) {
      switch (node.kind) {
        case 'Type': {
          const path = namedPath(node, range)
          if (path) return this.describeType(classes.resolveQualified(path, node))
          break
        }
        case 'Name':
        case 'Select': {
          const nameFrom = node.kind === 'Select' ? node.nameFrom : node.from
          if (node.to !== range.to || (node.from !== range.from && nameFrom !== range.from)) break
          if (this.attribution.qualifier(node)?.kind !== 'type') return null
          // A capitalized name counts as a class even if nothing declares it, which is no answer here.
          return this.describeType(classes.resolveQualified(dottedPath(node), node))
        }
        case 'Class':
          if (node.name && node.nameFrom === range.from && node.nameTo === range.to) return this.describeClass(classes.nameOf(node))
          break
        case 'Method':
          if (node.isConstructor && node.nameFrom === range.from && node.nameTo === range.to) {
            const owner = classes.enclosingClass(node)
            return owner ? this.describeClass(owner) : null
          }
          break
        case 'TypeParameter':
          if (node.from === range.from && range.to === node.from + node.name.length) return this.describeType(classes.typeVariable(node))
          break
        default: break
      }
    }
    return null
  }

  private describeType(type: JavaType | null): JavaTypeName | null {
    if (type?.kind === 'class') return this.describeClass(type.name)
    if (type?.kind !== 'typeVariable') return null
    const node = this.attribution.classes.typeParameterNode(type)
    return { kind: 'typeParameter', qualifiedName: type.name, declaration: node && { from: node.from, to: node.from + node.name.length } }
  }

  private describeClass(qualifiedName: string): JavaTypeName {
    const node = this.attribution.classes.nodeOf(qualifiedName)
    return { kind: 'class', qualifiedName, declaration: node && { from: node.nameFrom, to: node.nameTo } }
  }
}

/** Whether a range covers the class name in `new Outer.Inner<>(...)`, with or without its qualifier. */
function isCreatedName({ type }: NewNode, range: JavaRange): boolean {
  return namedPath(type, range)?.length === type.segments.length
}

/** The names of a type up to the one that a range covers, alone, with its qualifier, or with its type arguments. */
function namedPath(node: TypeNode, range: JavaRange): string[] | null {
  const isWhole = node.from === range.from && node.to === range.to
  const index = isWhole ? node.segments.length - 1
    : node.segments.findIndex((segment) => segment.to === range.to && (segment.from === range.from || node.from === range.from))
  return index < 0 ? null : node.segments.slice(0, index + 1).map((segment) => segment.name)
}

function dottedPath(node: ExpressionNode): string[] {
  if (node.kind === 'Name') return [node.name]
  return node.kind === 'Select' ? [...dottedPath(node.target), node.name] : []
}

function isSameMethod(candidate: JavaMethodInfo, method: JavaMethod): boolean {
  if (candidate.node || method.declaration) return candidate.node?.nameFrom === method.declaration?.from
  return candidate.name === method.name && candidate.parameters.length === method.parameters.length
    && candidate.parameters.every((parameter, index) => sameType(erasure(parameter.type), erasure(method.parameters[index].type)))
}
