import type { javaLanguage } from '../../java-language'
import type { JavaSyntax } from '../../java-recovery'
import type { JavaTypeModel } from '../../java-types'

/** A source edit expressed in the coordinates of the document it was planned from. */
export interface JavaIntentionChange {
  from: number
  to: number
  insert: string
}

/** A method parameter inferred from the call that triggered the intention. */
export interface JavaMethodParameter {
  name: string
  type: string
}

/** An edit ready to be applied to the source snapshot it was computed from. */
export interface JavaIntentionPlan {
  /** The exact source snapshot this plan was computed from. */
  source: string
  /** Edits in the coordinates of `source`, the defining one first. */
  changes: readonly JavaIntentionChange[]
  /** The post-change selection. */
  selection: { from: number; to: number }
  /** Post-change ranges the user edits in turn before reaching `selection`. */
  fields?: readonly { from: number; to: number }[]
  /** Post-change places, in ascending order, of one generated name that change together while the user edits it. */
  linkedName?: { ranges: readonly { from: number; to: number }[]; primary: number }
}

/** The create-method edit; its selection is usually the generated default return value. */
export interface JavaMethodCreationPlan extends JavaIntentionPlan {
  name: string
  returnType: string
  parameters: readonly JavaMethodParameter[]
}

export interface JavaIntention {
  id:
    | 'add-method-parameter'
    | 'remove-method-parameter'
    | 'create-method'
    | 'create-constructor'
    | 'create-class'
    | 'create-variable'
    | 'change-type'
    | 'convert-value'
    | 'replace-size'
    | 'initialize-variable'
    | 'add-return'
    | 'use-equals'
    | 'simplify-condition'
    | 'simplify-if'
    | 'invert-if'
    | 'flip-comparison'
    | 'add-braces'
    | 'remove-braces'
    | 'unwrap'
    | 'convert-loop'
  label: string
  /** The signature or code the action produces. */
  detail?: string
  /** Where the code the action is about starts. */
  anchor: number
  plan: JavaIntentionPlan
}

/** A compiler message placed on the source range it marks. */
export interface JavaProblem {
  from: number
  to: number
  message: string
}

/** What an action needs to decide whether it applies. */
export interface JavaIntentionContext {
  source: string
  syntax: JavaSyntax
  /** Reads the statements that are still being written as completed, as `model` does, unless the cursor is in one of them. */
  root: JavaSyntaxNode
  model: JavaTypeModel
  cursor: number
  /** The cursor, moved to the first character of the line when it is in the indentation. */
  position: number
}

export type JavaSyntaxNode = ReturnType<typeof javaLanguage.parser.parse>['topNode']
