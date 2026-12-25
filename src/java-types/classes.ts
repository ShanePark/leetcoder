import type { JavaTypeMembers } from '../backend'
import type { JavaAccess, JavaClassInfo, JavaFieldInfo, JavaMethodInfo } from './class-info'
import { bundledClass, bundledClassNamed, classFromMembers, isBundledClass, isLibraryName } from './library'
import { forEachChild, type ClassNode, type JavaNode, type MethodNode, type TypeNode, type TypeParameterNode, type UnitNode, type VariableNode } from './syntax'
import { isIdentifier } from './tokens'
import {
  ANY_WILDCARD,
  INT,
  OBJECT,
  STRING,
  VOID,
  arrayType,
  classType,
  primitiveType,
  unboxed,
  type JavaClassType,
  type JavaType,
  type JavaTypeVariable,
} from './types'

/** Classes that only their package can use, which hide the inherited `Map.Entry`. The table of the library leaves them out. */
const HIDDEN_ENTRIES = new Set(['Hashtable', 'LinkedHashMap', 'TreeMap', 'WeakHashMap'].map((name) => `java.util.${name}.Entry`))

export interface ClassTableOptions {
  library?: Iterable<JavaTypeMembers>
  /** Qualified names assumed for names the file neither declares nor imports. */
  defaultImports?: ReadonlyMap<string, string>
}

/** Every class a file can refer to, and what a type name means at a place in the file. */
export class ClassTable {
  private readonly nodes = new Map<string, ClassNode>()
  private readonly names = new Map<ClassNode, string>()
  private readonly infos = new Map<string, JavaClassInfo | null>()
  private readonly library = new Map<string, JavaTypeMembers>()
  private readonly typeNodes = new Map<TypeNode, JavaType>()
  private readonly typeVariables = new Map<TypeParameterNode, JavaTypeVariable>()
  /** Qualified names met so far whose members are neither bundled nor supplied; those with a lower rank are likelier to exist. */
  readonly missing = new Map<string, number>()
  private readonly explicitImports = new Map<string, string>()
  private readonly wildcardImports: string[] = []

  constructor(
    readonly unit: UnitNode,
    private readonly options: ClassTableOptions,
    /** The type an anonymous class extends when its creation leaves the type arguments out. */
    private readonly anonymousSupertype: (node: ClassNode) => JavaType | null,
  ) {
    for (const members of options.library ?? []) {
      if (members.available) this.library.set(members.typeName.replaceAll('$', '.'), members)
    }
    for (const entry of unit.imports) {
      if (entry.isWildcard) this.wildcardImports.push(entry.name)
      else this.explicitImports.set(entry.name.slice(entry.name.lastIndexOf('.') + 1), entry.name)
    }
    const prefix = unit.packageName ? `${unit.packageName}.` : ''
    for (const node of unit.types) this.register(node, prefix + node.name)
  }

  private register(node: ClassNode, name: string): void {
    // A class pasted twice keeps the name for its first declaration.
    let unique = name
    for (let count = 2; this.nodes.has(unique); count += 1) unique = `${name}<${count}>`
    this.nodes.set(unique, node)
    this.names.set(node, unique)
    let ordinal = 0
    // Local classes are numbered in order, so that they keep their name while offsets move.
    const visitBody = (child: JavaNode): void => {
      if (child.kind === 'Class') {
        ordinal += 1
        this.register(child, `${unique}.<${ordinal}>.${child.name || 'anonymous'}`)
      } else {
        forEachChild(child, visitBody)
      }
    }
    for (const member of node.members) {
      if (member.kind === 'Class') this.register(member, `${unique}.${member.name}`)
      else forEachChild(member, visitBody)
    }
    for (const constant of node.constants) forEachChild(constant, visitBody)
  }

  nameOf(node: ClassNode): string {
    return this.names.get(node) ?? node.name
  }

  nodeOf(name: string): ClassNode | null {
    return this.nodes.get(name) ?? null
  }

  info(name: string): JavaClassInfo | null {
    const known = this.infos.get(name)
    if (known !== undefined) return known
    const node = this.nodes.get(name)
    const info = node ? this.sourceClass(node, name) : this.libraryClass(name)
    this.infos.set(name, info)
    if (!info?.isKnown && !node && !this.library.has(name)) this.addMissing(name)
    return info
  }

  private addMissing(name: string): void {
    const segments = name.split('.')
    // Unfinished code has words in the place of a type that name none, such as `var` or a variable.
    if (!segments.every(isIdentifier) || !isTypeName(segments.at(-1)!)) return
    const [head] = segments
    const imported = this.explicitImports.get(head)
    const candidates = !isTypeName(head) ? [name]
      : (imported ? [imported] : this.packageCandidates(head)).map((prefix) => prefix + name.slice(head.length))
    for (const candidate of candidates) {
      const rank = isLibraryName(candidate) && !imported ? 2 : candidates.length > 1 ? 1 : 0
      this.missing.set(candidate, Math.min(rank, this.missing.get(candidate) ?? rank))
    }
  }

  private libraryClass(name: string): JavaClassInfo | null {
    const bundled = bundledClass(name)
    if (bundled?.isKnown) return bundled
    const supplied = this.library.get(name)
    if (!supplied) return bundled
    const members = classFromMembers({ ...supplied, typeName: name })
    return bundled ? { ...bundled, isKnown: true, fields: members.fields, methods: members.methods, constructors: null } : members
  }

  private exists(name: string): boolean {
    return this.nodes.has(name) || isBundledClass(name) || this.library.has(name)
  }

  /** Whether every supertype and member of a class is known. */
  isKnown(name: string, visited = new Set<string>()): boolean {
    if (visited.has(name)) return true
    visited.add(name)
    const info = this.info(name)
    return info !== null && info.isKnown && info.supertypes.every((supertype) => this.isKnown(supertype.name, visited))
  }

  /** Whether a class outside the file can have subclasses that are not listed. */
  isExtensible(name: string): boolean {
    const info = this.exists(name) ? this.info(name) : null
    if (!info) return true
    return info.form !== 'enum' && info.form !== 'record' && name !== STRING.name && unboxed(classType(name)) === null
      && !info.node?.modifiers.includes('final')
  }

  /** The type of `this` in a class: its own type variables as arguments. */
  ownType(name: string): JavaClassType {
    return classType(name, this.info(name)?.typeParameters ?? [])
  }

  // --- source classes --------------------------------------------------------

  private sourceClass(node: ClassNode, name: string): JavaClassInfo {
    const isInterface = node.form === 'interface' || node.form === 'annotation'
    const parentClass = node.parent?.kind === 'Class' ? node.parent : null
    const table = this
    let supertypes: JavaClassType[] | null = null
    let isReadingSupertypes = false
    let fields: JavaFieldInfo[] | null = null
    let methods: JavaMethodInfo[] | null = null
    let constructors: JavaMethodInfo[] | null = null
    return {
      name,
      form: node.form,
      isAbstract: isInterface || node.modifiers.includes('abstract'),
      isStatic: !parentClass || isInterface || node.form === 'enum' || node.form === 'record' || node.modifiers.includes('static')
        || parentClass.form === 'interface' || parentClass.form === 'annotation',
      access: accessOf(node.modifiers, parentClass?.form === 'interface'),
      outer: this.enclosingClass(node.parent),
      typeParameters: node.typeParameters.map((parameter) => this.typeVariable(parameter, name)),
      get supertypes() {
        if (supertypes) return supertypes
        // `class A extends A.B` asks for the supertypes of A while they are being read.
        if (isReadingSupertypes) return []
        isReadingSupertypes = true
        supertypes = table.sourceSupertypes(node, name)
        isReadingSupertypes = false
        return supertypes
      },
      isKnown: true,
      get fields() { return fields ??= table.sourceFields(node, name) },
      get methods() { return methods ??= table.sourceMethods(node, name) },
      get constructors() { return constructors ??= table.sourceConstructors(node, name) },
      nested: node.members.flatMap((member) => member.kind === 'Class' ? [this.nameOf(member)] : []),
      node,
    }
  }

  enclosingClass(node: JavaNode | null): string | null {
    for (let current = node; current; current = current.parent) {
      if (current.kind === 'Class') return this.nameOf(current)
    }
    return null
  }

  private sourceSupertypes(node: ClassNode, name: string): JavaClassType[] {
    if (node.form === 'anonymous') {
      const supertype = node.parent.kind === 'New' ? this.anonymousSupertype(node) : null
      if (supertype?.kind === 'class') return [supertype]
      return node.parent.kind === 'Variable' ? [classType(this.enclosingClass(node.parent) ?? OBJECT.name)] : []
    }
    const result = [...node.extendsTypes, ...node.implementsTypes].flatMap((type) => {
      const resolved = this.typeOf(type)
      return resolved.kind === 'class' ? [resolved] : []
    })
    if (node.form === 'enum') result.unshift(classType('java.lang.Enum', [classType(name)]))
    if (node.form === 'record') result.unshift(classType('java.lang.Record'))
    return result
  }

  private sourceFields(node: ClassNode, owner: string): JavaFieldInfo[] {
    const isInterface = node.form === 'interface' || node.form === 'annotation'
    const result: JavaFieldInfo[] = node.constants.map((constant) => ({
      name: constant.name, owner, type: classType(owner), isStatic: true, isFinal: true, access: 'public', node: constant,
    }))
    for (const component of node.components) {
      result.push({
        name: component.name, owner, type: this.variableDeclaredType(component), isStatic: false, isFinal: true, access: 'private', node: component,
      })
    }
    for (const member of node.members) {
      if (member.kind !== 'Field') continue
      for (const variable of member.variables) {
        result.push({
          name: variable.name,
          owner,
          type: this.variableDeclaredType(variable),
          isStatic: isInterface || variable.modifiers.includes('static'),
          isFinal: isInterface || variable.modifiers.includes('final'),
          access: accessOf(variable.modifiers, isInterface),
          node: variable,
        })
      }
    }
    return result
  }

  private sourceMethods(node: ClassNode, owner: string): JavaMethodInfo[] {
    const isInterface = node.form === 'interface' || node.form === 'annotation'
    const result: JavaMethodInfo[] = []
    node.members.forEach((member, index) => {
      if (member.kind !== 'Method' || member.isConstructor) return
      result.push(this.sourceMethod(member, owner, index, isInterface))
    })
    const synthetic = (name: string, isStatic: boolean, returnType: JavaType, parameters: JavaMethodInfo['parameters'] = []): JavaMethodInfo => ({
      name, owner, typeParameters: [], parameters, returnType, isVarargs: false, isStatic, isAbstract: false, access: 'public', node: null,
    })
    if (node.form === 'enum') {
      result.push(
        synthetic('values', true, arrayType(classType(owner))),
        synthetic('valueOf', true, classType(owner), [{ name: 'name', type: STRING }]),
      )
    }
    for (const component of node.components) {
      if (result.some((method) => method.name === component.name && method.parameters.length === 0)) continue
      result.push(synthetic(component.name, false, this.variableDeclaredType(component) ?? OBJECT))
    }
    return result
  }

  private sourceMethod(node: MethodNode, owner: string, index: number, isInterface: boolean): JavaMethodInfo {
    const key = `${owner}.${node.name}(${index})`
    const returnType = node.returnType ? this.typeOf(node.returnType) : VOID
    return {
      name: node.isConstructor ? '<init>' : node.name,
      owner,
      typeParameters: node.typeParameters.map((parameter) => this.typeVariable(parameter, key)),
      parameters: node.parameters.map((parameter) => ({ name: parameter.name, type: this.variableDeclaredType(parameter) ?? OBJECT })),
      returnType: arrayType(returnType, node.dims),
      isVarargs: node.parameters.at(-1)?.varargs ?? false,
      isStatic: node.modifiers.includes('static'),
      isAbstract: node.modifiers.includes('abstract')
        || (isInterface && !node.body && !node.modifiers.some((modifier) => modifier === 'static' || modifier === 'default' || modifier === 'private')),
      access: accessOf(node.modifiers, isInterface),
      node,
    }
  }

  private sourceConstructors(node: ClassNode, owner: string): JavaMethodInfo[] {
    const result: JavaMethodInfo[] = []
    node.members.forEach((member, index) => {
      if (member.kind === 'Method' && member.isConstructor && !member.isCompact) result.push(this.sourceMethod(member, owner, index, false))
    })
    const implicit = (parameters: JavaMethodInfo['parameters'], isVarargs = false): JavaMethodInfo => ({
      name: '<init>', owner, typeParameters: [], parameters, returnType: VOID, isVarargs, isStatic: false, isAbstract: false,
      access: accessOf(node.modifiers, false), node: null,
    })
    if (node.form === 'record') {
      const parameters = node.components.map((component) => ({ name: component.name, type: this.variableDeclaredType(component) ?? OBJECT }))
      const isDeclared = result.some((constructor) => constructor.parameters.length === parameters.length
        && constructor.node!.parameters.every((parameter, index) => parameter.name === parameters[index].name))
      if (!isDeclared) result.unshift(implicit(parameters, node.components.at(-1)?.varargs))
    } else if (result.length === 0 && node.form !== 'interface' && node.form !== 'annotation') {
      result.push(implicit([]))
    }
    return result
  }

  typeVariable(node: TypeParameterNode, owner?: string): JavaTypeVariable {
    const known = this.typeVariables.get(node)
    if (known) return known
    const table = this
    let bounds: JavaType[] | null = null
    const result: JavaTypeVariable = {
      kind: 'typeVariable',
      name: node.name,
      owner: owner ?? this.typeParameterOwner(node),
      get bounds() {
        if (!bounds) {
          bounds = []
          bounds = node.bounds.map((bound) => table.typeOf(bound))
        }
        return bounds
      },
    }
    this.typeVariables.set(node, result)
    return result
  }

  /** Where the file declares a type variable that it has resolved. */
  typeParameterNode(variable: JavaTypeVariable): TypeParameterNode | null {
    for (const [node, known] of this.typeVariables) if (known === variable) return node
    return null
  }

  private typeParameterOwner(node: TypeParameterNode): string {
    const declaration = node.parent
    if (declaration.kind === 'Class') return this.nameOf(declaration)
    const method = declaration as MethodNode
    const owner = method.parent as ClassNode
    return `${this.nameOf(owner)}.${method.name}(${owner.members.indexOf(method)})`
  }

  // --- names -----------------------------------------------------------------

  /** The declared type of a variable, or null for `var` and a lambda parameter without a type. */
  variableDeclaredType(node: VariableNode): JavaType | null {
    if (!node.type || isVarType(node.type)) return null
    return arrayType(this.typeOf(node.type), node.dims)
  }

  typeOf(node: TypeNode): JavaType {
    const known = this.typeNodes.get(node)
    if (known) return known
    const result = this.readType(node, node)
    this.typeNodes.set(node, result)
    return result
  }

  /** The meaning of a type node as seen from `place`, for a node that is not part of the file. */
  readType(node: TypeNode, place: JavaNode): JavaType {
    if (node.wildcard) {
      return node.wildcard === 'any' || !node.bound ? ANY_WILDCARD
        : { kind: 'wildcard', variance: node.wildcard, bound: this.readType(node.bound, place) }
    }
    if (node.primitive) return arrayType(node.primitive === 'void' ? VOID : primitiveType(node.primitive) ?? INT, node.dims)
    const base = this.resolveSegments(node.segments.map((segment) => segment.name), place)
    const args = node.segments.at(-1)?.args
    const type = args && args.length > 0 && base.kind === 'class' ? classType(base.name, args.map((arg) => this.readType(arg, place))) : base
    return arrayType(type, node.dims)
  }

  /** `Outer.Inner` or `java.util.Map.Entry`; a name nothing declares stays as it is written. */
  private resolveSegments(segments: readonly string[], place: JavaNode): JavaType {
    const type = this.resolveQualified(segments, place)
    if (type) return type
    const name = segments.join('.')
    this.info(name)
    return classType(name)
  }

  resolveQualified(segments: readonly string[], place: JavaNode): JavaType | null {
    if (segments.length === 0) return null
    let current = this.resolveName(segments[0], place)
    let index = 1
    if (!current) {
      // A package prefix: take the shortest one that names a class.
      let name = segments[0]
      for (; index < segments.length; index += 1) {
        name += `.${segments[index]}`
        if (this.exists(name)) {
          current = classType(name)
          index += 1
          break
        }
      }
    }
    for (; current && index < segments.length; index += 1) {
      current = current.kind === 'class' ? this.memberType(current.name, segments[index]) : null
    }
    return current
  }

  /** A nested type by simple name, including inherited ones. */
  memberType(owner: string, name: string, visited = new Set<string>()): JavaClassType | null {
    if (visited.has(owner)) return null
    visited.add(owner)
    const direct = `${owner}.${name}`
    if (this.library.has(direct)) return classType(direct)
    const info = this.info(owner)
    if (!info || HIDDEN_ENTRIES.has(direct)) return null
    if (info.nested.includes(direct)) return classType(direct)
    for (const supertype of info.supertypes) {
      const inherited = this.memberType(supertype.name, name, visited)
      if (inherited) return inherited
    }
    return null
  }

  /** What a simple type name means at `place`, or null when nothing declares it. */
  resolveName(name: string, place: JavaNode): JavaType | null {
    let child: JavaNode | null = null
    for (let node: JavaNode | null = place; node; child = node, node = node.parent) {
      if (node.kind === 'Class' || node.kind === 'Method') {
        const parameter = node.typeParameters.find((candidate) => candidate.name === name)
        if (parameter) return this.typeVariable(parameter)
      }
      if (node.kind === 'Class') {
        const owner = this.nameOf(node)
        if (node.name === name) return classType(owner)
        // The header is outside the class body, so member types are not visible in it.
        if (child && child.from >= node.bodyFrom) {
          const member = this.memberType(owner, name)
          if (member) return member
        }
      } else if (node.kind === 'Block' || node.kind === 'Case') {
        for (const statement of node.statements) {
          if (statement.kind === 'LocalClass' && statement.declaration.name === name) return classType(this.nameOf(statement.declaration))
        }
      }
    }
    const topLevel = this.unit.types.find((type) => type.name === name)
    if (topLevel) return classType(this.nameOf(topLevel))
    const imported = this.explicitImports.get(name)
    if (imported) return classType(imported)
    for (const candidate of this.packageCandidates(name)) {
      if (this.exists(candidate)) return classType(candidate)
    }
    const assumed = bundledClassNamed(name) ?? this.options.defaultImports?.get(name)
    return assumed ? classType(assumed) : null
  }

  /** Qualified names a simple name may have without an import of its own, in the order Java looks for them. */
  private packageCandidates(name: string): string[] {
    const own = this.unit.packageName ? `${this.unit.packageName}.${name}` : name
    return [own, `java.lang.${name}`, ...this.wildcardImports.map((prefix) => `${prefix}.${name}`)]
  }

  /** Whether a bare name already means this class everywhere in the file, without a new import. */
  isImported(name: string): boolean {
    const simpleName = name.slice(name.lastIndexOf('.') + 1)
    const prefix = name.slice(0, -simpleName.length - 1)
    return this.explicitImports.get(simpleName) === name || prefix === 'java.lang' || prefix === this.unit.packageName
      || this.wildcardImports.includes(prefix) || this.nodes.has(name)
  }
}

/** By convention, which also tells a class from a package in a qualified name. */
function isTypeName(name: string): boolean {
  return /^\p{Lu}/u.test(name)
}

export function isVarType(node: TypeNode): boolean {
  return node.segments.length === 1 && node.segments[0].name === 'var' && node.segments[0].args === null
}

function accessOf(modifiers: readonly string[], isPublicByDefault: boolean): JavaAccess {
  if (modifiers.includes('private')) return 'private'
  if (modifiers.includes('protected')) return 'protected'
  return isPublicByDefault || modifiers.includes('public') ? 'public' : 'package'
}
