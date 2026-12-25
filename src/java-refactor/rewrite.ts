import { ChangeSet, Text } from '@codemirror/state'
import { readJavaCode } from './scope'
import type { JavaRefactorChange } from './types'
import { JavaCodeIndex } from './evaluation/code-index'
import { layOutJavaDraft, type JavaDraftChange } from './layout'

/** A place in the code that moves with the changes around it. */
export interface JavaMark {
  at: number
}

/**
 * A file that changes step by step. Each step can rely on the meaning of the
 * code that the one before it left, and all of them make one set of changes.
 */
export class JavaRewrite {
  changes: ChangeSet
  private marks: JavaMark[] = []

  constructor(public code: JavaCodeIndex, private readonly start = code) {
    this.changes = ChangeSet.empty(code.source.length)
  }

  mark(at: number): JavaMark {
    const mark = { at }
    this.marks.push(mark)
    return mark
  }

  /** Make a change and tell where it moves the code around it. */
  apply(changes: readonly JavaRefactorChange[]): (position: number) => number {
    const { start } = this
    const { source } = this.code
    const step = ChangeSet.of([...changes].sort((left, right) => left.from - right.from || left.to - right.to), source.length)
    this.changes = this.changes.compose(step)
    const back = this.changes.invertedDesc
    const changed = step.apply(Text.of(source.split('\n'))).toString()
    const moved = (position: number): number => step.mapPos(position, 1)
    for (const mark of this.marks) mark.at = moved(mark.at)
    this.code = new JavaCodeIndex({
      ...readJavaCode(start.types.withSource(changed)),
      // Messages name the lines of the user's file.
      line: (position) => start.line(back.mapPos(position)),
    })
    return moved
  }

  /** Indent and make a change. `positions` are the places of the marked offsets in its text. */
  applyDraft(changes: JavaDraftChange[]): { positions: number[]; moved: (position: number) => number } {
    const draft = layOutJavaDraft(this.code.source, { changes, moved: [] }, 0)
    return { moved: this.apply(draft.changes), positions: draft.nameRanges.map(({ from }) => from) }
  }

  /** The same code, for steps that are not kept. */
  branch(): JavaRewrite {
    return new JavaRewrite(this.code)
  }

  /** Take back everything `action` did when it fails. */
  attempt<T>(action: () => T): T {
    const { code, changes } = this
    const positions = this.marks.map(({ at }) => at)
    try {
      return action()
    } catch (error) {
      this.code = code
      this.changes = changes
      this.marks.length = positions.length
      this.marks.forEach((mark, index) => { mark.at = positions[index] })
      throw error
    }
  }
}
