import { addJavaTypeImports } from '../../completions/imports'
import type { JavaIntentionChange, JavaIntentionPlan } from './types'

/** A range of the source, or of the text that a change inserts. */
export interface EditedRange {
  from: number
  to: number
  change?: JavaIntentionChange
}

interface EditedPlaces {
  selection: EditedRange
  fields?: readonly EditedRange[]
  linked?: { ranges: readonly EditedRange[]; primary: EditedRange }
}

/** A plan whose places are given relative to the source or to an inserted text. */
export function planEdits(source: string, changes: readonly JavaIntentionChange[], places: EditedPlaces): JavaIntentionPlan {
  const placed = ({ from, to, change }: EditedRange): { from: number; to: number } => {
    const position = change?.from ?? from
    const shift = changes
      .filter((other) => other !== change && (change ? other.from < position : other.to <= position))
      .reduce((total, other) => total + other.insert.length - (other.to - other.from), 0)
    const start = (change ? change.from + from : from) + shift
    return { from: start, to: start + to - from }
  }
  const { selection, fields, linked } = places
  const ranges = linked?.ranges.map((range) => ({ ...placed(range), isPrimary: range === linked.primary }))
    .sort((left, right) => left.from - right.from)
  return {
    source,
    changes,
    selection: placed(selection),
    ...(fields && fields.length > 0 ? { fields: fields.map(placed) } : {}),
    ...(ranges ? {
      linkedName: { ranges: ranges.map(({ from, to }) => ({ from, to })), primary: ranges.findIndex(({ isPrimary }) => isPrimary) },
    } : {}),
  }
}

/** The edit that imports the classes a generated text names, if any is missing. */
export function importChanges(source: string, qualifiedNames: readonly string[]): JavaIntentionChange[] {
  const updated = addJavaTypeImports(source, qualifiedNames.map((name) => name.slice(name.lastIndexOf('.') + 1)))
  if (updated === source) return []
  let from = 0
  while (source[from] === updated[from]) from += 1
  let to = source.length
  while (to > from && source[to - 1] === updated[to - 1 + updated.length - source.length]) to -= 1
  return [{ from, to, insert: updated.slice(from, to + updated.length - source.length) }]
}
