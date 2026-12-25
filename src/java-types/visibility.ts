import type { JavaMembers, JavaMethod, JavaVariable, JavaVisibleType } from './api'
import type { Attribution } from './attribution'
import type { Descriptions } from './descriptions'
import type { Callable } from './members'
import type { Positions } from './positions'
import { walkScopes } from './scope'
import type { JavaNode } from './syntax'
import { classType, type JavaType } from './types'

/** What can be named at a place in the file. */
export class Visibility {
  constructor(
    private readonly attribution: Attribution,
    private readonly positions: Positions,
    private readonly descriptions: Descriptions,
  ) {}

  membersOf(type: JavaType, options: { static?: boolean; position?: number }): JavaMembers {
    const { members, classes } = this.attribution
    const place = options.position === undefined ? null : this.positions.nodeAt(options.position)
    const isWanted = (isStatic: boolean): boolean => options.static === undefined || options.static === isStatic
    const fields = members.fields(type).filter(({ field }) => isWanted(field.isStatic))
      .map((match) => this.descriptions.field(match, this.isAccessible(match.field, place)))
    const methods = members.methods(type, null).filter(({ method }) => isWanted(method.isStatic))
      .map((callable) => this.descriptions.method(callable, this.isAccessible(callable.method, place)))
    const types = type.kind === 'class' && options.static !== false ? classes.info(type.name)?.nested ?? [] : []
    return { fields, methods, types }
  }

  /** Everything in a file can use its private members; a protected library member needs a subclass. */
  private isAccessible(member: { access: string; owner: string; node: unknown }, place: JavaNode | null): boolean {
    if (member.node || member.access === 'public') return true
    if (member.access !== 'protected' || !place) return false
    const { classes, relations } = this.attribution
    for (let owner = classes.enclosingClass(place); owner; owner = classes.info(owner)?.outer ?? null) {
      if (relations.asSuper(classes.ownType(owner), member.owner) && member.owner !== 'java.lang.Object') return true
    }
    return false
  }

  /** Variables that can be named at `position`, the innermost first and shadowed ones left out. */
  variables(position: number): JavaVariable[] {
    const { attribution, descriptions } = this
    const result = new Map<string, JavaVariable>()
    const add = (variable: JavaVariable): void => {
      if (variable.name && !result.has(variable.name)) result.set(variable.name, variable)
    }
    walkScopes(this.positions.nodeAt(position), position, attribution.hosts, {
      variables: (nodes) => {
        for (const node of nodes) {
          const isOwnInitializer = node.init !== null && position > node.nameTo && position <= node.init.to
          if (!isOwnInitializer) add(descriptions.variable(node))
        }
        return false
      },
      classBody: (node, isStatic) => {
        const type = attribution.classes.ownType(attribution.classes.nameOf(node))
        for (const match of attribution.members.fields(type)) {
          const isInherited = match.field.owner !== type.name
          if (match.field.access !== 'private' || !isInherited) add(descriptions.field(match, match.field.isStatic || !isStatic))
        }
        return false
      },
    })
    for (const { owner, member } of this.staticImports()) {
      for (const match of attribution.members.fields(classType(owner))) {
        if (match.field.isStatic && (member === null || match.field.name === member)) add(descriptions.field(match, true))
      }
    }
    return [...result.values()]
  }

  /** Methods that can be called at `position` without a receiver, those of the innermost class first. */
  methods(position: number): JavaMethod[] {
    const { attribution } = this
    const result: JavaMethod[] = []
    const hidden = new Set<string>()
    const add = (callables: readonly Callable[], accessible: (callable: Callable) => boolean): void => {
      const visible = callables.filter(({ method }) => !hidden.has(method.name))
      for (const callable of visible) result.push(this.descriptions.method(callable, accessible(callable)))
      for (const { method } of visible) hidden.add(method.name)
    }
    walkScopes(this.positions.nodeAt(position), position, attribution.hosts, {
      variables: () => false,
      classBody: (node, isStatic) => {
        const type = attribution.classes.ownType(attribution.classes.nameOf(node))
        add(attribution.members.methods(type, null), ({ method }) => method.isStatic || !isStatic)
        return false
      },
    })
    for (const { owner, member } of this.staticImports()) {
      add(attribution.members.methods(classType(owner), member).filter(({ method }) => method.isStatic), () => true)
    }
    return result
  }

  /** Static imports; `member` is null for a star import. */
  private staticImports(): { owner: string; member: string | null }[] {
    return this.attribution.unit.imports.filter((entry) => entry.isStatic).map(({ name, isWildcard }) => {
      const dot = name.lastIndexOf('.')
      return isWildcard ? { owner: name, member: null } : { owner: name.slice(0, dot), member: name.slice(dot + 1) }
    })
  }

  mayInheritUnknown(position: number, name: string): boolean {
    const { classes } = this.attribution
    for (let node: JavaNode | null = this.positions.nodeAt(position); node; node = node.parent) {
      if (node.kind === 'Class' && !classes.isKnown(classes.nameOf(node))) return true
    }
    return this.staticImports().some(({ owner, member }) => (member === null || member === name) && !classes.isKnown(owner))
  }

  /** Classes of the file that a simple name can mean at `position`, the innermost first. */
  types(position: number): JavaVisibleType[] {
    const { classes, unit } = this.attribution
    const result = new Map<string, JavaVisibleType>()
    const add = (qualifiedName: string): void => {
      const info = classes.info(qualifiedName)
      if (!info?.node?.name || result.has(info.node.name)) return
      const { name, nameFrom, nameTo } = info.node
      result.set(name, {
        name,
        qualifiedName,
        kind: info.form === 'annotation' ? 'interface' : info.form === 'anonymous' ? 'class' : info.form,
        isAbstract: info.isAbstract,
        isGeneric: info.typeParameters.length > 0,
        declaration: { from: nameFrom, to: nameTo },
      })
    }
    const addMembers = (owner: string, visited: Set<string>): void => {
      if (visited.has(owner)) return
      visited.add(owner)
      const info = classes.info(owner)
      info?.nested.forEach(add)
      for (const supertype of info?.supertypes ?? []) addMembers(supertype.name, visited)
    }
    for (let node: JavaNode | null = this.positions.nodeAt(position); node; node = node.parent) {
      if (node.kind === 'Block' || node.kind === 'Case') {
        for (const statement of node.statements) {
          if (statement.kind === 'LocalClass' && statement.from <= position) add(classes.nameOf(statement.declaration))
        }
      } else if (node.kind === 'Class') {
        if (position > node.bodyFrom) addMembers(classes.nameOf(node), new Set())
        add(classes.nameOf(node))
      }
    }
    for (const node of unit.types) add(classes.nameOf(node))
    return [...result.values()]
  }
}
