import { history } from '@codemirror/commands'
import { ensureSyntaxTree, indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { expect } from 'vitest'
import { javaIndentation } from '../../../src/editor/java-indent'
import { java } from '../../../src/java-language'

/** Build a parsed state from Java code in which `|` marks cursors and `«»` a selection. */
export function markedState(marked: string, extensions: Extension = []): EditorState {
  const ranges = [...marked.matchAll(/\||«[^»]*»/g)].map((match) => {
    const from = marked.slice(0, match.index).replace(/[|«»]/g, '').length
    return EditorSelection.range(from, from + match[0].replace(/[|«»]/g, '').length)
  })
  const state = EditorState.create({
    doc: marked.replace(/[|«»]/g, ''),
    selection: EditorSelection.create(ranges),
    extensions: [
      java(),
      javaIndentation,
      history(),
      indentUnit.of('    '),
      EditorState.tabSize.of(4),
      EditorState.allowMultipleSelections.of(true),
      extensions,
    ],
  })
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull()
  return state.update({}).state
}

/** Write a state the way `markedState` reads it. */
export function markedSource(state: EditorState): string {
  return [...state.selection.ranges].reverse().reduce((text, range) => range.empty
    ? `${text.slice(0, range.head)}|${text.slice(range.head)}`
    : `${text.slice(0, range.from)}«${text.slice(range.from, range.to)}»${text.slice(range.to)}`,
  state.doc.toString())
}

/** Put statements into a method body, eight columns deep. */
export function inMethod(statements: string): string {
  return `class A {\n    void m() {\n${statements.replace(/^(?=[^\n])/gm, '        ')}\n    }\n}\n`
}
