import { undoDepth } from '@codemirror/commands'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import { isDefinitionClick, JavaEditor } from '../../../src/editor'
import { applyUndo } from './helpers'

// JavaEditor is exercised through its real extensions without browser layout.
vi.mock('@codemirror/view', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/view')>()
  class StateOnlyEditorView {
    state: EditorState
    constructor(options: { state: EditorState }) { this.state = options.state }
    dispatch = (spec: TransactionSpec) => { this.state = this.state.update(spec).state }
  }
  Object.setPrototypeOf(StateOnlyEditorView, original.EditorView)
  return { ...original, EditorView: StateOnlyEditorView }
})

const FIRST = 'class First {\n    int secret = 1;\n}\n'
const SECOND = 'class Second {\n    int value = 2;\n}\n'

function createEditor(source: string): JavaEditor {
  const editor = new JavaEditor({ ownerDocument: { body: {} } } as HTMLElement)
  editor.setValue(source)
  return editor
}

function removeText(editor: JavaEditor, text: string): void {
  const from = editor.getValue().indexOf(text)
  editor.view.dispatch({ changes: { from, to: from + text.length }, userEvent: 'delete' })
}

describe('loading a document', () => {
  it('cannot undo an edit of the previous document into the new one', () => {
    const editor = createEditor(FIRST)
    removeText(editor, 'int secret = 1;')

    editor.setValue(SECOND)
    expect(undoDepth(editor.view.state)).toBe(0)
    expect(applyUndo(editor.view.state).state.doc.toString()).toBe(SECOND)
  })

  it('forgets the previous edits even when the new document has the same text', () => {
    const editor = createEditor(FIRST)
    removeText(editor, 'int secret = 1;')

    editor.setValue(editor.getValue())
    expect(undoDepth(editor.view.state)).toBe(0)
  })

  it('records edits of the new document', () => {
    const editor = createEditor(FIRST)
    editor.setValue(SECOND)
    removeText(editor, 'int value = 2;')

    const undone = applyUndo(editor.view.state)
    expect(undone.handled).toBe(true)
    expect(undone.state.doc.toString()).toBe(SECOND)
  })
})

describe('adopting a version that changed on disk', () => {
  it('keeps the cursor on its code and undoes only the edits made here', () => {
    const editor = createEditor(SECOND)
    editor.view.dispatch({
      changes: { from: SECOND.indexOf('2'), to: SECOND.indexOf('2') + 1, insert: '3' },
      selection: { anchor: SECOND.indexOf('value') },
      userEvent: 'input.type',
    })
    const onDisk = `// written elsewhere\n${editor.getValue()}`

    editor.reloadExternalValue(onDisk)
    expect(editor.getValue()).toBe(onDisk)
    expect(editor.view.state.selection.main.head).toBe(onDisk.indexOf('value'))
    expect(applyUndo(editor.view.state).state.doc.toString()).toBe(`// written elsewhere\n${SECOND}`)
  })
})

describe('adopting Windows line breaks', () => {
  it('adds no lines', () => {
    const editor = createEditor(FIRST)
    editor.reloadExternalValue(SECOND.replaceAll('\n', '\r\n'))
    expect(editor.getValue()).toBe(SECOND)
  })
})

describe('modified clicks', () => {
  const click = (keys: Partial<MouseEvent>) => ({
    altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...keys,
  }) as MouseEvent

  it('go to the definition without adding a cursor, except Alt+Shift, which only adds one', () => {
    const [addsCursor] = createEditor(FIRST).view.state.facet(EditorView.clickAddsSelectionRange)
    for (const keys of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(isDefinitionClick(click(keys))).toBe(true)
      expect(addsCursor!(click(keys))).toBe(false)
    }
    expect(isDefinitionClick(click({ altKey: true, shiftKey: true }))).toBe(false)
    expect(addsCursor!(click({ altKey: true, shiftKey: true }))).toBe(true)
    expect(isDefinitionClick(click({}))).toBe(false)
  })
})
