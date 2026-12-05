import { javaLanguage } from '@codemirror/lang-java'

import type { JavaMethodExtractionResult } from './java-refactor/types'
import { collectDeclarations, collectMethods } from './java-refactor/declarations'
import { selectJavaSource } from './java-refactor/selection'
import { expressionPlan, statementPlan, uniqueMethodName } from './java-refactor/edits'
import { inferJavaExpressionType } from './java-refactor/expression-types'
import { EXPRESSION_NODES } from './java-refactor/syntax'

export type {
  JavaRefactorChange,
  JavaMethodNameRange,
  JavaMethodExtractionPlan,
  JavaMethodExtractionFailure,
  JavaMethodExtractionResult,
  JavaRefactorSelection,
} from './java-refactor/types'
export { findJavaRefactorSelection } from './java-refactor/selection'

/**
 * Plan a bounded Extract Method operation. It accepts an exact
 * Java expression or complete direct statements inside one method body and
 * returns source edits without mutating editor state.
 */
export function planJavaMethodExtraction(
  source: string,
  selectionFrom: number,
  selectionTo: number,
  requestedName?: string,
): JavaMethodExtractionResult {
  const tree = javaLanguage.parser.parse(source).topNode
  const methods = collectMethods(source, tree)
  if (methods.length === 0) return { reason: 'No Java method was found.' }
  const declarations = collectDeclarations(source, tree, methods)
  const selection = selectJavaSource(source, tree, methods, selectionFrom, selectionTo)
  if ('reason' in selection) return selection
  if (selection.method.node.getChild('TypeParameters')) {
    return { reason: 'Generic method type parameters are not yet supported.' }
  }
  const name = uniqueMethodName(source, selection.method.classBody, requestedName)
  return selection.expression
    ? expressionPlan(source, selection, declarations, methods, name)
    : statementPlan(source, selection, declarations, methods, name)
}

export { planJavaFieldInlining } from './java-refactor/inline-field'
export type { JavaFieldInliningPlan, JavaFieldInliningResult } from './java-refactor/inline-field'
export {
  isJavaElementReadMethod,
  javaLibraryReturnType,
  javaTypeBasedName,
} from './java-refactor/library-types'

/** The declared type of the expression spanning exactly `from`..`to`, or null when it is unknown. */
export function inferJavaExpressionTypeAt(source: string, from: number, to: number): string | null {
  const tree = javaLanguage.parser.parse(source).topNode
  let node: typeof tree | null = tree.resolveInner(from, 1)
  while (node && !(node.from === from && node.to === to && EXPRESSION_NODES.has(node.name))) {
    if (node.from < from || node.to > to) return null
    node = node.parent
  }
  if (!node) return null
  const methods = collectMethods(source, tree)
  const type = inferJavaExpressionType(source, node, collectDeclarations(source, tree, methods), methods)
  return type && type !== 'var' && type !== 'void' ? type : null
}
