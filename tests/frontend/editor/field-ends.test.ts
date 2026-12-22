import { snippet } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { keymap, type EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { java } from '../../../src/java-language'
import { fieldEnds } from '../../../src/editor/field-ends'
import { javaIntentionsExtension } from '../../../src/editor/intentions'
import { setJavaTemplate } from '../../../src/editor/intentions/template'
import { isJavaRenameActive, javaRenameExtension, renameJavaSymbol } from '../../../src/editor/rename'
import { mutableEditorView } from './helpers'

function field(source: string) {
  const harness = mutableEditorView(EditorState.create({
    doc: source.replace('|', ''),
    selection: { anchor: source.indexOf('|') },
    extensions: [java(), javaRenameExtension, javaIntentionsExtension, fieldEnds, EditorState.allowMultipleSelections.of(true)],
  }))
  return {
    ...harness,
    press: (key: string, shift = false): boolean => harness.state().facet(keymap).flat()
      .some((binding) => binding.key === key && (shift ? binding.shift : binding.run)?.(harness.view)),
    type: (text: string) => harness.view.dispatch(harness.state().replaceSelection(text), { userEvent: 'input.type' }),
    selected: () => harness.state().selection.ranges.map(({ anchor, head }) => [anchor, head]),
  }
}

describe('Home and End in a field being filled in', () => {
  const source = 'class A { void m() { int co|unt = 0; } }'
  const start = source.indexOf('count'.slice(0, 2) + '|')
  const end = start + 'count'.length

  function renaming() {
    const harness = field(source)
    expect(renameJavaSymbol(harness.view, () => undefined)).toBe(true)
    return harness
  }

  it('go to the ends of a new name first', () => {
    const harness = renaming()
    expect(harness.press('End')).toBe(true)
    harness.type('2')
    expect(harness.press('Home')).toBe(true)
    harness.type('my')
    expect(harness.state().doc.toString()).toBe('class A { void m() { int mycount2 = 0; } }')
    expect(isJavaRenameActive(harness.state())).toBe(true)
  })

  it('leave the field from its end', () => {
    const harness = renaming()
    expect(harness.press('End')).toBe(true)
    expect(harness.press('End')).toBe(false)
    expect(harness.press('Home')).toBe(true)
    expect(harness.press('Home')).toBe(false)
  })

  it('select within the field with Shift', () => {
    const harness = renaming()
    harness.view.dispatch({ selection: { anchor: start + 2 } })
    expect(harness.press('End', true)).toBe(true)
    expect(harness.selected()).toEqual([[start + 2, end]])
    expect(harness.press('End', true)).toBe(false)
    expect(harness.press('Home', true)).toBe(true)
    expect(harness.selected()).toEqual([[start + 2, start]])
  })

  it('go to the ends of each linked template field', () => {
    const harness = field('|')
    snippet('for (int ${index} = 0; ${index} < ${limit}; ) {}')(harness.view as EditorView, null!, 0, 0)
    const [first, second] = harness.selected()
    expect(harness.press('End')).toBe(true)
    expect(harness.selected()).toEqual([[first[1], first[1]], [second[1], second[1]]])
    harness.type('2')
    expect(harness.state().doc.toString()).toBe('for (int index2 = 0; index2 < limit; ) {}')
    expect(harness.press('Home')).toBe(true)
    expect(harness.selected()).toEqual([[first[0], first[0]], [second[0] + 1, second[0] + 1]])
  })

  it('go to the ends of a field of a created method', () => {
    const harness = field('class A { int f(int a) { } }|')
    harness.view.dispatch({
      selection: { anchor: 20, head: 21 },
      effects: setJavaTemplate.of({ fields: [{ from: 16, to: 19 }, { from: 20, to: 21 }], final: { from: 25, to: 25 }, active: 1 }),
    })
    expect(harness.press('End')).toBe(true)
    harness.type('b')
    expect(harness.press('Home')).toBe(true)
    harness.type('c')
    expect(harness.state().doc.toString()).toBe('class A { int f(int cab) { } }')
    expect(harness.press('Tab')).toBe(true)
    expect(harness.selected()).toEqual([[27, 27]])
  })

  it('do nothing special elsewhere', () => {
    const harness = field(source)
    expect(harness.press('End')).toBe(false)
    expect(harness.press('Home')).toBe(false)
  })
})
