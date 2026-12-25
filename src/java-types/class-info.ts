import type { ClassNode, MethodNode, VariableNode } from './syntax'
import type { JavaClassType, JavaType, JavaTypeVariable } from './types'

export type JavaAccess = 'public' | 'protected' | 'package' | 'private'

export interface JavaFieldInfo {
  readonly name: string
  readonly owner: string
  /** Null when the declaration does not reveal it. */
  readonly type: JavaType | null
  readonly isStatic: boolean
  readonly isFinal: boolean
  readonly access: JavaAccess
  readonly node: VariableNode | null
}

export interface JavaMethodInfo {
  /** `<init>` for a constructor. */
  readonly name: string
  readonly owner: string
  readonly typeParameters: readonly JavaTypeVariable[]
  /** A varargs parameter has an array type. */
  readonly parameters: readonly { readonly name: string | null; readonly type: JavaType }[]
  readonly returnType: JavaType
  readonly isVarargs: boolean
  readonly isStatic: boolean
  readonly isAbstract: boolean
  readonly access: JavaAccess
  readonly node: MethodNode | null
}

/** One class, whether it comes from the file, the bundled table, or the project's class path. */
export interface JavaClassInfo {
  readonly name: string
  readonly form: 'class' | 'interface' | 'enum' | 'record' | 'annotation' | 'anonymous'
  readonly isAbstract: boolean
  /** Whether instances have no enclosing instance. */
  readonly isStatic: boolean
  readonly access: JavaAccess
  readonly outer: string | null
  readonly typeParameters: readonly JavaTypeVariable[]
  /** Direct supertypes, the superclass first; `Object` is implied. */
  readonly supertypes: readonly JavaClassType[]
  /** False when members or supertypes may exist that are not listed. */
  readonly isKnown: boolean
  readonly fields: readonly JavaFieldInfo[]
  readonly methods: readonly JavaMethodInfo[]
  /** Null when constructors are not known. */
  readonly constructors: readonly JavaMethodInfo[] | null
  /** Qualified names of member types. */
  readonly nested: readonly string[]
  readonly node: ClassNode | null
}
