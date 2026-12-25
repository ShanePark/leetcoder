import type { javaLanguage } from '../java-language'

export interface JavaRange {
  from: number
  to: number
}

/** Why a change cannot be made. */
export interface JavaRefusal {
  reason: string
}

/** A source edit expressed in the coordinates of the input document. */
export interface JavaRefactorChange {
  from: number
  to: number
  insert: string
}

export type JavaSyntaxNode = ReturnType<typeof javaLanguage.parser.parse>['topNode']
