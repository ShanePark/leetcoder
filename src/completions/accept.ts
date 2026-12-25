import { insertCompletionText, pickedCompletion, type Completion } from '@codemirror/autocomplete'
import { EditorSelection, type ChangeSpec, type EditorState, type StateEffect } from '@codemirror/state'
import type { Command } from '@codemirror/view'

import { applyJavaTypeText } from './imports'

export type Apply = Extract<Completion['apply'], (...args: never[]) => void>

export function restOfLine(state: EditorState, position: number): string {
  return state.sliceDoc(position, state.doc.lineAt(position).to)
}

let replacesRest = false

/** Run a command so that the completion it accepts takes the place of the rest of the word, as Tab does. */
export function replacingRestOfWord(command: Command): Command {
  return (view) => {
    replacesRest = true
    try {
      return command(view)
    } finally {
      replacesRest = false
    }
  }
}

/**
 * Accept in front of more letters. They stay behind the inserted text, unless
 * they are the end of the accepted name, as in `co|unt`, or are to be replaced.
 */
export function insideWord(completion: Completion): Completion {
  const { apply, label } = completion
  return {
    ...completion,
    apply(view, picked, from, to) {
      const rest = /^[\w$]*/.exec(restOfLine(view.state, to))![0]
      const isEnd = label.endsWith(rest) && label.length >= to - from + rest.length
      const end = replacesRest || isEnd ? to + rest.length : to
      if (typeof apply === 'function') apply(view, picked, from, end)
      else {
        view.dispatch({
          ...insertCompletionText(view.state, apply ?? label, from, end),
          annotations: pickedCompletion.of(picked),
        })
      }
    },
  }
}

/** Insert a statement or an import that ends in a semicolon, reusing one that is already there. */
export function applyWithSemicolon(text: string): Apply {
  return (view, completion, from, to) => {
    const end = view.state.sliceDoc(to, to + 1) === ';' ? to + 1 : to
    view.dispatch({
      ...insertCompletionText(view.state, `${text};`, from, end),
      annotations: pickedCompletion.of(completion),
    })
  }
}

/** What to insert for the text between two positions, and where the cursor goes in it. */
type Edit = (state: EditorState, from: number, to: number) => { insert: string, cursor: number, effects?: StateEffect<unknown> }

/** Accept at every cursor that follows the same typed text, together with changes that are needed elsewhere. */
export function applyEdit(edit: Edit, otherChanges: (state: EditorState, from: number) => ChangeSpec = () => []): Apply {
  return (view, completion, from, to) => {
    const { state } = view
    const { main } = state.selection
    const replaced = state.sliceDoc(from, to)
    view.dispatch(state.update({
      ...state.changeByRange((range) => {
        const start = range.from + from - main.from
        const end = to === main.from ? range.to : range.from + to - main.from
        if (range !== main && from !== to && state.sliceDoc(start, end) !== replaced) return { range }
        const { insert, cursor, effects } = edit(state, start, end)
        return { changes: { from: start, to: end, insert }, range: EditorSelection.cursor(start + cursor), effects }
      }),
      annotations: pickedCompletion.of(completion),
      scrollIntoView: true,
      userEvent: 'input.complete',
    }, { changes: otherChanges(state, from) }))
  }
}

/** Parentheses that already follow `to`, as far as the place of the first argument and in full. */
export function parenthesesAfter(state: EditorState, to: number): { inside: number, length: number } | null {
  const existing = /^[ \t]*\(([ \t]*\))?/.exec(restOfLine(state, to))
  return existing && { inside: existing[0].length - (existing[1]?.length ?? 0), length: existing[0].length }
}

/**
 * Accept a call: `name()` with the cursor where the arguments go, or behind the
 * parentheses when no overload takes any. Parentheses that already follow stay
 * as they are, and a method reference gets the name only.
 */
export function applyJavaCall(
  name: string, takesParameters: boolean, otherChanges?: (state: EditorState, from: number) => ChangeSpec,
): Apply {
  return applyEdit((state, from, to) => {
    if (/::[ \t]*$/.test(state.sliceDoc(state.doc.lineAt(from).from, from))) return { insert: name, cursor: name.length }
    const existing = parenthesesAfter(state, to)
    if (!existing) return { insert: `${name}()`, cursor: name.length + (takesParameters ? 1 : 2) }
    return { insert: name, cursor: name.length + (takesParameters ? existing.inside : existing.length) }
  }, otherChanges)
}

/** Accept a type after `new`, keeping type arguments, parentheses, or array brackets that already follow. */
export function applyJavaConstructor(fullyQualifiedName: string | undefined, name: string, generic: boolean): Apply {
  return (view, completion, from, to) => {
    const after = restOfLine(view.state, to)
    const typeArguments = /^[ \t]*<[^;(){}]*>/.exec(after)?.[0] ?? ''
    const next = /^[ \t]*([([])/.exec(after.slice(typeArguments.length))
    const text = generic && !typeArguments && next?.[1] !== '[' ? `${name}<>` : name
    const behind = text.length + typeArguments.length
    const apply = next?.[1] === '(' ? applyJavaTypeText(fullyQualifiedName, text, behind + next[0].length)
      : next || typeArguments ? applyJavaTypeText(fullyQualifiedName, text, behind)
        : applyJavaTypeText(fullyQualifiedName, `${text}()`, text.length + 1)
    ;(apply as Apply)(view, completion, from, to)
  }
}
