import { EditorState } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'

import { documentLoad } from '../../../src/editor/document-load'
import {
  editorChoicesExtension,
  editorChoicesState,
  showEditorChoices,
  type EditorChoice,
} from '../../../src/editor/intentions/choices'

function harness(doc = 'first second first') {
  let state = EditorState.create({ doc, extensions: [editorChoicesExtension] })
  const view = {
    get state() { return state },
    dispatch: (spec: Parameters<EditorView['dispatch']>[0]) => { state = state.update(spec).state },
    focus: () => undefined,
  } as unknown as EditorView
  const press = (key: string, shiftKey = false) => runScopeHandlers(view, {
    key, shiftKey, altKey: false, metaKey: false, ctrlKey: false,
  } as KeyboardEvent, 'editor')
  return { view, press, state: () => state, open: () => state.field(editorChoicesState) }
}

function choices(...labels: string[]): EditorChoice[] {
  return labels.map((label) => ({ label, run: () => undefined }))
}

function highlighted(state: EditorState): string[] {
  const texts: string[] = []
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === 'function') continue
    set.between(0, state.doc.length, (from, to, decoration) => {
      if (decoration.spec.class === 'cm-choice-highlight') texts.push(`${from}:${state.sliceDoc(from, to)}`)
    })
  }
  return texts
}

describe('editor choice popup', () => {
  it('moves through the choices in both directions and wraps around', () => {
    const editor = harness()
    showEditorChoices(editor.view, { title: 'Pick', anchor: 0, choices: choices('a', 'b', 'c') })
    const visited = [editor.open()?.selectedIndex]
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) {
      expect(editor.press(key)).toBe(true)
      visited.push(editor.open()?.selectedIndex)
    }
    expect(visited).toEqual([0, 1, 2, 0, 2])
  })

  it('closes before it runs the selected choice, which may open another popup', () => {
    const editor = harness()
    const run = vi.fn((view: EditorView) => {
      expect(view.state.field(editorChoicesState)).toBeNull()
      showEditorChoices(view, { title: 'Next', anchor: 0, choices: choices('c') })
    })
    showEditorChoices(editor.view, {
      title: 'Pick', anchor: 0, choices: [...choices('a'), { label: 'b', run }],
    })
    editor.press('ArrowDown')
    expect(editor.press('Enter')).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(editor.open()?.title).toBe('Next')
  })

  it('marks the ranges of the selected choice only', () => {
    const editor = harness()
    showEditorChoices(editor.view, {
      title: 'Replace',
      anchor: 0,
      choices: [
        { label: 'This occurrence', highlights: [{ from: 0, to: 5 }], run: () => undefined },
        { label: 'All occurrences', highlights: [{ from: 13, to: 18 }, { from: 0, to: 5 }], run: () => undefined },
        { label: 'None', run: () => undefined },
      ],
    })
    expect(highlighted(editor.state())).toEqual(['0:first'])
    editor.press('ArrowDown')
    expect(highlighted(editor.state())).toEqual(['0:first', '13:first'])
    editor.press('ArrowDown')
    expect(highlighted(editor.state())).toEqual([])
  })

  it('keeps Tab from reaching the text and closes on Escape', () => {
    const editor = harness()
    showEditorChoices(editor.view, { title: 'Pick', anchor: 0, choices: choices('a', 'b') })
    expect(editor.press('Tab')).toBe(true)
    expect(editor.press('Tab', true)).toBe(true)
    expect(editor.open()?.selectedIndex).toBe(0)
    expect(editor.state().doc.toString()).toBe('first second first')

    expect(editor.press('Escape')).toBe(true)
    expect(editor.open()).toBeNull()
  })

  it('leaves every key alone while it is closed', () => {
    const editor = harness()
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape']) {
      expect(editor.press(key)).toBe(false)
    }
    expect(showEditorChoices(editor.view, { title: 'Pick', anchor: 0, choices: [] })).toBe(false)
    expect(editor.open()).toBeNull()
  })

  it('closes when the text, the cursor, the document, or the focus changes', () => {
    const editor = harness()
    const reopen = () => {
      showEditorChoices(editor.view, { title: 'Pick', anchor: 0, choices: choices('a') })
      expect(editor.open()).not.toBeNull()
    }
    reopen()
    editor.view.dispatch({ changes: { from: 0, insert: 'x' } })
    expect(editor.open()).toBeNull()
    reopen()
    editor.view.dispatch({ selection: { anchor: 3 } })
    expect(editor.open()).toBeNull()
    reopen()
    editor.view.dispatch({ annotations: documentLoad.of(true) })
    expect(editor.open()).toBeNull()
    reopen()
    const effects = editor.state().facet(EditorView.focusChangeEffect)
      .flatMap((effect) => effect(editor.state(), false) ?? [])
    editor.view.dispatch({ effects })
    expect(editor.open()).toBeNull()
  })
})
