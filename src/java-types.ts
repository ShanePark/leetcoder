import { JavaTypeModel, type JavaTypeModelOptions } from './java-types/model'

export type {
  JavaCall,
  JavaMembers,
  JavaMethod,
  JavaRange,
  JavaReceiver,
  JavaTypeName,
  JavaVariable,
  JavaVariableKind,
  JavaVisibleType,
} from './java-types/api'
export type { JavaTypeModel, JavaTypeModelOptions } from './java-types/model'
export type { JavaClassType, JavaType, JavaTypeVariable } from './java-types/types'
export {
  boxed,
  erasure,
  isNumeric,
  isPrimitive,
  OBJECT,
  sameType,
  simpleTypeName,
  unboxed,
} from './java-types/types'

/** Read a source file, complete or being typed, to ask for the types in it. Nothing is worked out before it is asked for. */
export function createJavaTypeModel(source: string, options: JavaTypeModelOptions = {}): JavaTypeModel {
  return new JavaTypeModel(source, options)
}
