import type { JavaVariable } from '../../java-types'
import type { JavaOperandGroup } from '../operators'
import { isMember, type JavaFile } from '../scope'
import type { JavaSyntaxNode } from '../types'
import { JavaCodeIndex } from './code-index'
import { EffectAnalysis, type Effects } from './effects'
import { JavaPlaces } from './places'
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
   * Whether `writer` can change what `reader` reads. With `certain`, not when that takes two names for one array or
   * collection, or code outside this file.
   */
  disturbs(writer: JavaEffects, reader: JavaEffects, certain?: boolean): boolean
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
    disturbs: (writer, reader, certain = false) => [...writer.writes.values()].some((write) => (
      [...reader.reads.values()].some((read) => {
        const overlap = places.overlap(write.place, read.place)
        return overlap === 'sure' || (overlap === 'maybe' && (!certain || (write.place.kind === 'field' && read.place.kind === 'field')))
      }))),
  }
}

/** Whether evaluating again, or not at all, makes a difference beyond the value. */
export function hasSideEffects(effects: JavaEffects): boolean {
  return effects.writes.size > 0
}

/** Whether a value depends on more than local variables, which other methods can change. */
export function readsSharedState(effects: JavaEffects): boolean {
  return [...effects.reads.values()].some(({ place }) => place.kind !== 'variable')
}

export function writesVariable(effects: JavaEffects, variable: JavaVariable): boolean {
  return [...effects.writes.values()].some(({ place }) => (
    place.kind === 'variable' ? place.declaration === variable.declaration?.from : place.kind === 'field' && isMember(variable) && place.name === variable.name))
}
