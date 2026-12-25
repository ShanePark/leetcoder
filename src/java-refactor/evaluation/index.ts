import type { JavaOperandGroup } from '../operators'
import type { JavaFile } from '../scope'
import { children, descendants } from '../syntax'
import type { JavaSyntaxNode } from '../types'
import { JavaCodeIndex } from './code-index'
import { EffectAnalysis, type Access, type Effects } from './effects'
import { partsBefore } from './path'
import { JavaPlaces, type Place } from './places'
import { mayThrow } from './throwing'

/** What evaluating an expression, or running a statement, does. */
export interface JavaEffects extends Readonly<Pick<Effects, 'reads' | 'writes'>> {
  readonly mayThrow: boolean
  /** Null is the only thing that can make it fail, unlike an index, a division, or a cast. */
  readonly failsOnlyOnNull: boolean
  /** Evaluating it again gives another object. */
  readonly creates: boolean
}

export interface JavaEvaluation {
  effectsOf(code: JavaSyntaxNode | JavaOperandGroup): JavaEffects
  /**
   * What `reader` reads and `writer` can change, or null. With `certain`, not when that takes two variables with one
   * array or collection that the file does not show to be the same, or code outside this file.
   */
  disturbs(writer: JavaEffects, reader: JavaEffects, certain?: boolean): Access | null
  /** The parts of a statement that run before the code at a position in it. */
  partsBefore(statement: JavaSyntaxNode, position: number): JavaSyntaxNode[]
  /** Whether the result of a call can tell that an argument is null. */
  asksForNull(call: JavaSyntaxNode): boolean
}

/** Works out what the code of a file reads and changes when it runs, through calls within the file as well. */
export function createJavaEvaluation(code: JavaFile): JavaEvaluation {
  const index = new JavaCodeIndex(code)
  const places = new JavaPlaces(index)
  const analysis = new EffectAnalysis(index, places)
  return {
    effectsOf: (part) => {
      // Many callers ask for one of these only.
      let known: Effects | null = null
      const effects = (): Effects => known ??= analysis.of(part)
      return {
        get reads() { return effects().reads },
        get writes() { return effects().writes },
        get mayThrow() { return mayThrow(index, part) },
        get failsOnlyOnNull() { return !mayThrow(index, part, false) },
        get creates() { return !('operator' in part) && places.creates('operand' in part ? part.operand : part) },
      }
    },
    disturbs: (writer, reader, certain = false) => [...reader.reads.values()].find((read) => (
      [...writer.writes.values()].some((write) => {
        const overlap = places.overlap(write.place, read.place)
        return overlap === 'sure' || (overlap === 'maybe' && (!certain || isRelated(write.place, read.place)))
      }))) ?? null,
    partsBefore: (statement, position) => {
      const partsIn = (node: JavaSyntaxNode): JavaSyntaxNode[] => {
        const around = children(node).find((part) => part.from <= position && position < part.to)
        return [...partsBefore(index, node, position), ...around ? partsIn(around) : []]
      }
      return partsIn(statement)
    },
    asksForNull: (call) => (index.isLibraryCall(call) ? /^(?:isNull|nonNull)$/.test(index.nameOf(call))
      : index.types.typeOf(call)?.kind !== 'void'
        && index.methodsRunBy(call).some((method) => descendants(method).some((node) => node.name === 'null'))),
  }
}

/** Whether two places that can be the same are fields of one name, or objects that come from one variable. */
function isRelated(left: Place, right: Place): boolean {
  if (left.kind === 'contents') return right.kind === 'contents' && left.root !== null && left.root === right.root
  return left.kind === 'field' && right.kind === 'field'
}

/** Whether evaluating again, or not at all, makes a difference beyond the value. */
export function hasSideEffects(effects: JavaEffects): boolean {
  return effects.writes.size > 0
}

/** Whether a value depends on more than local variables, which other methods can change. */
export function readsSharedState(effects: JavaEffects): boolean {
  return [...effects.reads.values()].some(({ place }) => place.kind !== 'variable')
}
