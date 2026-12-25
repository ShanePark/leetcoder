import { EditorSelection, EditorState } from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'

import { applyJavaCall, replacingRestOfWord } from '../../../src/completions/accept'
import { applyCompletionState } from './helpers'

/** Accept a call at each `|`, where `typed` stands, and mark where the cursors end up. */
function accept(marked: string, typed: string, name: string, takesParameters: boolean): string {
  const cursors: number[] = []
  let doc = ''
  marked.split('|').forEach((part, index, parts) => {
    doc += part
    if (index < parts.length - 1) cursors.push(doc.length)
  })
  let state = EditorState.create({
    doc,
    selection: EditorSelection.create(cursors.map((position) => EditorSelection.cursor(position))),
    extensions: EditorState.allowMultipleSelections.of(true),
  })
  const view = {
    get state() { return state },
    dispatch(spec: Parameters<EditorState['update']>[0]) { state = state.update(spec).state },
  } as unknown as EditorView
  applyJavaCall(name, takesParameters)(view, { label: name }, cursors[0] - typed.length, cursors[0])
  return [...state.selection.ranges].reverse()
    .reduce((text, { head }) => `${text.slice(0, head)}|${text.slice(head)}`, state.doc.toString())
}

describe('accepting a call', () => {
  it.each([
    ['s.sub|', 'sub', 'substring', true, 's.substring(|)'],
    ['s.le|;', 'le', 'length', false, 's.length()|;'],
    ['s.sub|(1)', 'sub', 'substring', true, 's.substring(|1)'],
    ['s.le|()', 'le', 'length', false, 's.length()|'],
    ['map(String::val|)', 'val', 'valueOf', true, 'map(String::valueOf|)'],
    ['a.ad|; b.ad|;', 'ad', 'add', true, 'a.add(|); b.add(|);'],
  ])('completes %s', (code, typed, name, takesParameters, expected) => {
    expect(accept(code, typed, name, takesParameters)).toBe(expected)
  })

  const inExpression = (code: string) => (
    `class Solution { int size; int helper(int value) { int count = 0, answer = 0; return ${code}; } }`)
  /** The expression after accepting an option at `|`, with the cursor where it ends up. */
  const accepted = (code: string, label: string, command = (run: Command) => run) => {
    let state: EditorState | undefined
    command(() => { state = applyCompletionState(inExpression(code), label); return true })({} as EditorView)
    const { head } = state!.selection.main
    const text = `${state!.sliceDoc(0, head)}|${state!.sliceDoc(head)}`
    return /return (.*); } }$/s.exec(text)![1]
  }

  it.each([
    ['cou|answer + 1', 'count', 'count|answer + 1'],
    ['Math.ma|answer + 1', 'max(a, b)', 'Math.max(|)answer + 1'],
    ['Math.ma|', 'max(a, b)', 'Math.max(|)'],
    ['hel|lo(1)', 'helper(int value)', 'helper(|)lo(1)'],
    ['co|unt + 1', 'count', 'count| + 1'],
    ['hel|per(1)', 'helper(int value)', 'helper(|1)'],
    // The end of the name is not the end of what is still missing of it.
    ['coun|unt', 'count', 'count|unt'],
  ])('keeps what follows in %s unless it is the end of the name', (code, label, expected) => {
    expect(accepted(code, label)).toBe(expected)
  })

  it('replaces the rest of the word on request', () => {
    expect(accepted('hel|lo(1)', 'helper(int value)', replacingRestOfWord)).toBe('helper(|1)')
    expect(accepted('cou|answer + 1', 'count', replacingRestOfWord)).toBe('count| + 1')
    expect(accepted('cou| + 1', 'count', replacingRestOfWord)).toBe('count| + 1')
    expect(accepted('hel|lo(1)', 'helper(int value)')).toBe('helper(|)lo(1)')
  })
})
