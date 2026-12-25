import type { JavaTypeMembers } from '../backend'
import type { JavaAccess, JavaClassInfo, JavaFieldInfo, JavaMethodInfo } from './class-info'
import { JAVA_LIBRARY_TABLE } from './library-data'
import {
  ANY_WILDCARD,
  UNKNOWN,
  VOID,
  arrayType,
  classType,
  primitiveType,
  type JavaClassType,
  type JavaType,
  type JavaTypeVariable,
} from './types'

interface TableIndex {
  /** Offsets of a class block by qualified name. */
  blocks: Map<string, { from: number; to: number }>
  /** Qualified name by the name used inside the table, such as `Map.Entry`. */
  names: Map<string, string>
  nested: Map<string, string[]>
}

let tableIndex: TableIndex | null = null
const parsedClasses = new Map<string, JavaClassInfo>()

function readIndex(): TableIndex {
  if (tableIndex) return tableIndex
  const index: TableIndex = { blocks: new Map(), names: new Map(), nested: new Map() }
  let from = JAVA_LIBRARY_TABLE.indexOf('\n@') + 1
  while (from > 0) {
    const next = JAVA_LIBRARY_TABLE.indexOf('\n@', from) + 1
    const binaryName = /[^<|]+/.exec(JAVA_LIBRARY_TABLE.slice(from + 2, from + 200))![0]
    const name = binaryName.replaceAll('$', '.')
    index.blocks.set(name, { from, to: next || JAVA_LIBRARY_TABLE.length })
    const shortName = binaryName.slice(binaryName.lastIndexOf('.') + 1).replaceAll('$', '.')
    if (!index.names.has(shortName)) index.names.set(shortName, name)
    if (binaryName.includes('$')) {
      const outer = name.slice(0, name.lastIndexOf('.'))
      index.nested.set(outer, [...index.nested.get(outer) ?? [], name])
    }
    from = next
  }
  tableIndex = index
  return index
}

export function isBundledClass(name: string): boolean {
  return readIndex().blocks.has(name)
}

/** Whether a class belongs to one of the libraries that the table covers in part. */
export function isLibraryName(name: string): boolean {
  return /^(?:javax?|org\.assertj|org\.junit)\./.test(name)
}

/** Whether a class belongs to such a library, but its members are not listed. */
export function isLeftOut(name: string): boolean {
  return isLibraryName(name) && !bundledClass(name)?.isKnown
}

/** The JDK class a bare name stands for before the file imports it. */
export function bundledClassNamed(simpleName: string): string | null {
  const name = readIndex().names.get(simpleName)
  return name?.startsWith('java.') ? name : null
}

/** Reads one type of the table or of reflected member metadata. */
class SignatureReader {
  position = 0

  constructor(readonly text: string, private readonly resolve: (name: string) => JavaType) {}

  is(text: string): boolean {
    return this.text.startsWith(text, this.position)
  }

  accept(text: string): boolean {
    if (!this.is(text)) return false
    this.position += text.length
    return true
  }

  name(): string {
    const start = this.position
    while (this.position < this.text.length && /[\w$.]/.test(this.text[this.position]) && !this.is('...')) this.position += 1
    return this.text.slice(start, this.position)
  }

  type(): JavaType {
    if (this.accept('?')) {
      const variance = this.accept('+') || this.accept(' extends ') ? 'extends' : this.accept('-') || this.accept(' super ') ? 'super' : null
      return variance ? { kind: 'wildcard', variance, bound: this.type() } : ANY_WILDCARD
    }
    let result = this.resolve(this.name())
    let args: JavaType[] | null = null
    while (this.is('<')) {
      args = this.arguments()
      // Reflection prints a nested type of a generic class as `Outer<T>$Inner<U>`.
      if (this.is('$') || this.is('.') && !this.is('...')) {
        const outer = result.kind === 'class' ? result.name : ''
        this.position += 1
        result = this.resolve(`${outer}.${this.name()}`)
        args = null
      }
    }
    if (args && result.kind === 'class') result = classType(result.name, args)
    while (this.accept('[]')) result = { kind: 'array', element: result }
    return result
  }

  arguments(): JavaType[] {
    const result: JavaType[] = []
    this.accept('<')
    while (!this.accept('>') && this.position < this.text.length) {
      result.push(this.type())
      if (this.accept(',')) this.accept(' ')
    }
    return result
  }
}

type Variables = Map<string, JavaTypeVariable>

function resolveTableName(name: string, variables: Variables): JavaType {
  return variables.get(name) ?? primitiveType(name) ?? (name === 'void' ? VOID : classType(readIndex().names.get(name) ?? name))
}

/** Read `<T:Bound&Bound,U>` and add the variables to `variables`. */
function readTypeParameters(reader: SignatureReader, owner: string, variables: Variables): JavaTypeVariable[] {
  if (!reader.accept('<')) return []
  const result: { kind: 'typeVariable'; name: string; owner: string; bounds: JavaType[] }[] = []
  const boundsAt: number[] = []
  // Bounds may mention variables that follow, so read all names first.
  let depth = 0
  let expectsName = true
  const start = reader.position
  for (let index = start; index < reader.text.length; index += 1) {
    const char = reader.text[index]
    if (char === '<') depth += 1
    else if (char === '>') {
      if (depth === 0) break
      depth -= 1
    } else if (char === ',' && depth === 0) expectsName = true
    else if (expectsName) {
      const name = /^\w+/.exec(reader.text.slice(index))![0]
      const variable = { kind: 'typeVariable' as const, name, owner, bounds: [] as JavaType[] }
      result.push(variable)
      variables.set(name, variable)
      boundsAt.push(index + name.length)
      expectsName = false
    }
  }
  result.forEach((variable, index) => {
    reader.position = boundsAt[index]
    if (!reader.accept(':')) return
    do variable.bounds.push(reader.type())
    while (reader.accept('&'))
  })
  if (result.length > 0 && boundsAt.at(-1)! > reader.position) reader.position = boundsAt.at(-1)!
  reader.accept('>')
  return result
}

const FORMS: Record<string, JavaClassInfo['form']> = { c: 'class', i: 'interface', e: 'enum', r: 'record', '@': 'annotation' }

export function bundledClass(name: string): JavaClassInfo | null {
  const known = parsedClasses.get(name)
  if (known) return known
  const index = readIndex()
  const block = index.blocks.get(name)
  if (!block) return null
  const lines = JAVA_LIBRARY_TABLE.slice(block.from, block.to).trimEnd().split('\n')
  const variables: Variables = new Map()
  const header = new SignatureReader(lines[0], (typeName) => resolveTableName(typeName, variables))
  const kind = lines[0][1]
  header.position = 2
  header.name()
  const typeParameters = readTypeParameters(header, name, variables)
  header.accept('|')
  const supertypes: JavaClassType[] = []
  while (header.position < header.text.length) {
    const supertype = header.type()
    if (supertype.kind === 'class') supertypes.push(supertype)
    if (!header.accept(';')) break
  }
  const form = FORMS[kind.toLowerCase()] ?? 'class'
  const isNested = JAVA_LIBRARY_TABLE.slice(block.from, block.from + lines[0].length).split('<')[0].includes('$')
  let members: { fields: JavaFieldInfo[]; methods: JavaMethodInfo[]; constructors: JavaMethodInfo[] } | null = null
  const read = () => {
    members ??= readMembers(name, lines, variables)
    return members
  }
  const info: JavaClassInfo = {
    name,
    form,
    isAbstract: kind === 'C' || form === 'interface',
    isStatic: true,
    access: 'public',
    outer: isNested ? name.slice(0, name.lastIndexOf('.')) : null,
    typeParameters,
    supertypes,
    // Some classes are listed for their hierarchy only.
    isKnown: lines[1] !== '?',
    get fields() { return read().fields },
    get methods() { return read().methods },
    get constructors() { return read().constructors },
    nested: index.nested.get(name) ?? [],
    node: null,
  }
  parsedClasses.set(name, info)
  return info
}

function readMembers(owner: string, lines: string[], classVariables: Variables): {
  fields: JavaFieldInfo[]
  methods: JavaMethodInfo[]
  constructors: JavaMethodInfo[]
} {
  const fields: JavaFieldInfo[] = []
  const methods: JavaMethodInfo[] = []
  const constructors: JavaMethodInfo[] = []
  let previousName = ''
  for (let index = 1; index < lines.length; index += 1) {
    let line = lines[index]
    if (line === '?') break
    const access: JavaAccess = line[0] === '#' ? 'protected' : 'public'
    if (access === 'protected') line = line.slice(1)
    const marker = line[0]
    if (marker === '-' || marker === '=') {
      const space = line.indexOf(' ')
      const reader = new SignatureReader(line, (typeName) => resolveTableName(typeName, classVariables))
      reader.position = space + 1
      fields.push({
        name: line.slice(1, space), owner, type: reader.type(), isStatic: marker === '=', isFinal: true, access, node: null,
      })
      continue
    }
    const variables: Variables = new Map(classVariables)
    const reader = new SignatureReader(line, (typeName) => resolveTableName(typeName, variables))
    reader.position = 1
    const isConstructor = marker === '+'
    const name = reader.name() || previousName
    if (!isConstructor) previousName = name
    const typeParameters = readTypeParameters(reader, `${owner}.${isConstructor ? '<init>' : name}(${index})`, variables)
    reader.accept('(')
    const parameters: { name: string | null; type: JavaType }[] = []
    let isVarargs = false
    while (!reader.accept(')') && reader.position < line.length) {
      let type = reader.type()
      if (reader.accept('...')) {
        isVarargs = true
        type = arrayType(type)
      }
      parameters.push({ name: reader.accept(' ') ? reader.name() : null, type })
      reader.accept(',')
    }
    const method: JavaMethodInfo = {
      name: isConstructor ? '<init>' : name,
      owner,
      typeParameters,
      parameters,
      returnType: isConstructor ? VOID : reader.type(),
      isVarargs,
      isStatic: marker === ':',
      isAbstract: marker === '!',
      access,
      node: null,
    }
    if (isConstructor) constructors.push(method)
    else methods.push(method)
  }
  return { fields, methods, constructors }
}

/**
 * A class described by reflected member metadata. Its type variables, its
 * supertypes, and its constructors are not part of that metadata, so types that
 * mention a variable stay unknown.
 */
export function classFromMembers(members: JavaTypeMembers): JavaClassInfo {
  const read = (text: string): JavaType => new SignatureReader(text, (name) => {
    if (!name) return UNKNOWN
    return primitiveType(name) ?? (name === 'void' ? VOID : name.includes('.') ? classType(name.replaceAll('$', '.')) : UNKNOWN)
  }).type()
  let methods: JavaMethodInfo[] | null = null
  return {
    name: members.typeName,
    form: 'class',
    isAbstract: false,
    isStatic: true,
    access: 'public',
    outer: null,
    typeParameters: [],
    supertypes: [],
    isKnown: false,
    fields: members.fields.map((field) => ({
      name: field.name, owner: members.typeName, type: read(field.typeName), isStatic: field.isStatic, isFinal: false, access: 'public', node: null,
    })),
    get methods() {
      methods ??= members.methods.map((method) => {
        const isVarargs = method.parameters.at(-1)?.typeName.endsWith('...') ?? false
        return {
          name: method.name,
          owner: members.typeName,
          typeParameters: [],
          parameters: method.parameters.map((parameter) => ({ name: parameter.name, type: read(parameter.typeName.replace(/\.\.\.$/, '[]')) })),
          returnType: read(method.returnType),
          isVarargs,
          isStatic: method.isStatic,
          isAbstract: false,
          access: 'public',
          node: null,
        }
      })
      return methods
    },
    constructors: null,
    nested: [],
    node: null,
  }
}
