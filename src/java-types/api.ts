import type { VariableRole } from './syntax'
import type { JavaType, JavaTypeVariable } from './types'

export interface JavaRange { readonly from: number; readonly to: number }

export interface JavaReceiver {
  readonly type: JavaType
  /** The name of a class stands before the dot, so only static members follow. */
  readonly isStatic: boolean
  readonly isSuper: boolean
  /** The receiver expression in the source. */
  readonly range: JavaRange
  /** Start of the member name typed so far, or the position itself. */
  readonly nameFrom: number
}

export type JavaVariableKind = VariableRole

export interface JavaVariable {
  readonly name: string
  readonly type: JavaType | null
  readonly kind: JavaVariableKind
  readonly isStatic: boolean
  readonly isFinal: boolean
  readonly hasInitializer: boolean
  /** False for an instance field seen from a static context and for a member the place may not use. */
  readonly accessible: boolean
  /** The declared name in this file; null for a library field. */
  readonly declaration: JavaRange | null
  readonly scope: JavaRange | null
  /** Qualified name of the class that declares a field. */
  readonly declaringType: string | null
}

export interface JavaMethod {
  /** `<init>` for a constructor. */
  readonly name: string
  /** A varargs parameter has an array type. */
  readonly parameters: readonly { readonly name: string | null; readonly type: JavaType }[]
  readonly isVarargs: boolean
  readonly isStatic: boolean
  readonly isAbstract: boolean
  readonly isConstructor: boolean
  readonly returnType: JavaType
  /** The method's own type parameters, which stay as they are in the signature. */
  readonly typeParameters: readonly JavaTypeVariable[]
  readonly accessible: boolean
  readonly declaringType: string
  readonly declaration: JavaRange | null
}

export interface JavaMembers {
  readonly fields: readonly JavaVariable[]
  readonly methods: readonly JavaMethod[]
  /** Qualified names of member types. */
  readonly types: readonly string[]
}

export interface JavaCall {
  readonly name: string
  /** With the parentheses; reaches as far as the arguments go when the closing one is missing. */
  readonly argumentList: JavaRange
  readonly argumentIndex: number
  readonly candidates: readonly JavaMethod[]
  /** The overload that fits the arguments typed so far. */
  readonly selected: JavaMethod | null
}

/** What a type name refers to. */
export interface JavaTypeName {
  readonly kind: 'class' | 'typeParameter'
  /** The bare name for a type parameter. */
  readonly qualifiedName: string
  /** The declared name in this file; null for a library class. */
  readonly declaration: JavaRange | null
}

/** A class declared in the file. */
export interface JavaVisibleType {
  readonly name: string
  readonly qualifiedName: string
  readonly kind: 'class' | 'interface' | 'enum' | 'record'
  readonly isAbstract: boolean
  readonly isGeneric: boolean
  readonly declaration: JavaRange
}
