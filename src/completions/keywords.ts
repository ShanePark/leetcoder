import type { Completion } from '@codemirror/autocomplete'
import { EditorState, StateEffect, StateField, type ChangeSpec, type Extension } from '@codemirror/state'

import { applyEdit, applyWithSemicolon, parenthesesAfter, restOfLine, type Apply } from './accept'
import type { JavaPlace } from './position'
import { insertJavaTemplate } from './template-insertion'

type KeywordPlace = Extract<JavaPlace, { keywords: unknown }>

/** Accept a keyword that a condition or the like follows: `if ()` with the cursor inside. */
function applyWithParentheses(keyword: string): Apply {
  return applyEdit((state, _from, to) => {
    const existing = parenthesesAfter(state, to)
    if (!existing) return { insert: `${keyword} ()`, cursor: keyword.length + 2 }
    return { insert: keyword, cursor: keyword.length + existing.inside }
  })
}

const setAddedSpace = StateEffect.define<null>()

/** Whether the space in front of the cursor came with the word that was just accepted. */
const addedSpace = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) => transaction.effects.some((effect) => effect.is(setAddedSpace))
    || (value && !transaction.docChanged && !transaction.selection),
})

/** Drops the space of an accepted word for what is written without one, as in `int[]`, or for one that is typed. */
export const acceptedWordSpacing: Extension = [
  addedSpace,
  EditorState.transactionFilter.of((transaction) => {
    if (!transaction.isUserEvent('input.type') || !transaction.startState.field(addedSpace)) return transaction
    const spaces: ChangeSpec[] = []
    transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      if (from === to && /^[ [;]/.test(inserted.sliceString(0, 1))) spaces.push({ from: from - 1, to: from })
    })
    return spaces.length > 0 ? [transaction, { changes: spaces }] : transaction
  }),
]

const BEFORE_NAME = new Set(['class', 'interface', 'enum', 'record', 'extends', 'implements', 'throws'])

/** Accept a word that another one follows, with the space between them. */
export const applyWithSpace: Apply = (view, completion, from, to) => {
  const { label } = completion
  applyEdit((state, _from, end) => {
    const next = state.sliceDoc(end, end + 2)
    // The space in front of a brace is the brace's when something is still to come before it.
    if (next.startsWith(' ') && next !== ' }' && !(next === ' {' && BEFORE_NAME.has(label))) {
      return { insert: label, cursor: label.length + 1 }
    }
    if (/^[\t(){[\];,.:>]/.test(next) && !(next.startsWith('{') && BEFORE_NAME.has(label))) return { insert: label, cursor: label.length }
    return { insert: `${label} `, cursor: label.length + 1, effects: setAddedSpace.of(null) }
  })(view, completion, from, to)
}

/** Accept a keyword that a block follows, with the cursor on the line inside its braces. */
const applyWithBlock: Apply = (view, completion, from, to) => {
  if (restOfLine(view.state, to).trim() !== '') applyWithSpace(view, completion, from, to)
  else insertJavaTemplate(view, completion, `${completion.label} {\n\t\${}\n}`, from, to)
}

const BEFORE_PARENTHESES = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized'])
const BEFORE_BLOCK = new Set(['try', 'finally', 'do'])
const PRIMITIVES = new Set(['boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short'])
const VALUES = new Set(['true', 'false', 'null', 'this', 'super'])

function applyKeyword(keyword: string, place: KeywordPlace): Completion['apply'] {
  if (keyword === 'break' || keyword === 'continue' || (keyword === 'return' && place.returnsNothing)) return applyWithSemicolon(keyword)
  const isModifier = place.kind === 'member'
  if (BEFORE_PARENTHESES.has(keyword) && !isModifier) return applyWithParentheses(keyword)
  if (BEFORE_BLOCK.has(keyword)) return applyWithBlock
  // A cast and a type argument, the only place for a type that has no room for `final`, declare nothing.
  const isDeclared = place.kind !== 'expression' && !(place.kind === 'type' && !place.keywords.has('final'))
  if ((PRIMITIVES.has(keyword) && !isDeclared)
    || (VALUES.has(keyword) && place.kind !== 'words')
    || (keyword === 'default' && !isModifier)
    || place.kind === 'reference') return undefined
  return applyWithSpace
}

const COMMON_KEYWORDS = new Set(['if', 'for', 'return', 'int', 'new', 'public', 'static'])
/** Written more often than the primitive type that begins with the same letter, where they are allowed. */
const ABOVE_PRIMITIVES = new Set(['break', 'case', 'class', 'continue'])
/** Allowed in a method body, but hardly ever written there. */
const RARE_IN_BODIES = new Set(['abstract', 'assert', 'class', 'enum', 'interface', 'record', 'synchronized'])

/** Options for the keywords of a place; `fit` rates those that are values. */
export function keywordCompletions(place: KeywordPlace, fit: (keyword: string) => number = () => 0): Completion[] {
  const boost = place.kind === 'statement' || place.kind === 'member' ? 50 : place.kind === 'type' ? 5 : 15
  return [...place.keywords].map((label) => ({
    label,
    type: 'keyword',
    boost: boost + (COMMON_KEYWORDS.has(label) ? 15 : ABOVE_PRIMITIVES.has(label) ? 5 : 0) - (place.kind === 'statement' && RARE_IN_BODIES.has(label) ? 45 : 0) + fit(label),
    apply: applyKeyword(label, place),
  }))
}
