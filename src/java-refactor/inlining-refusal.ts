import { whyUnreadable, type JavaFile } from './scope'
import type { JavaSyntaxNode } from './types'

/** Tells the user why inlining would not keep the program the same. The planner catches it. */
export class InliningRefusal extends Error {}

/** Refuse code that is still being written, or that the parser could not follow. */
export function checkReadable(code: JavaFile, node: JavaSyntaxNode): void {
  const reason = whyUnreadable(code, node)
  if (reason) throw new InliningRefusal(reason)
}
