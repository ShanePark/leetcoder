import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { javaAutoImports } from '../../../src/editor'
import { java } from '../../../src/java-language'

/** The document after typing the text one character at a time into a method. */
function typed(text: string): string {
  const [before, after] = ['class S {\n    void f() {\n        ', '\n    }\n}\n']
  let state = EditorState.create({ doc: before + after, selection: { anchor: before.length }, extensions: [java(), javaAutoImports] })
  for (const character of text) state = state.update(state.replaceSelection(character), { userEvent: 'input.type' }).state
  const result = state.doc.toString()
  return result.startsWith(before) && result.endsWith(after) ? result.slice(before.length, -after.length) : result
}

describe('typing', () => {
  it.each(['toString', 'constructor', 'valueOf', 'hasOwnProperty'])('keeps what follows %s', (name) => {
    expect(typed(`int n = ${name}.length();`)).toBe(`int n = ${name}.length();`)
    expect(typed(`${name}<Integer> x;`)).toBe(`${name}<Integer> x;`)
  })
})
