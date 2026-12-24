import type { EditorState, Transaction, TransactionSpec } from '@codemirror/state'
import { runScopeHandlers } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JavaEditor } from '../../../src/editor'
import { setNavigatorPlatform } from '../app/lifecycle-harness'

// Exercise the assembled keymap without a browser layout engine.
vi.mock('@codemirror/view', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/view')>()
  class StateOnlyEditorView {
    state: EditorState
    constructor(options: { state: EditorState }) { this.state = options.state }
    // Commands may call it unbound, with a finished transaction.
    dispatch = (spec: TransactionSpec | Transaction): void => {
      this.state = 'startState' in spec ? spec.state : this.state.update(spec).state
    }
  }
  Object.setPrototypeOf(StateOnlyEditorView, original.EditorView)
  return { ...original, EditorView: StateOnlyEditorView }
})

describe('Ctrl shortcuts in the editor on Linux', () => {
  let restoreNavigator: () => void
  beforeEach(() => { restoreNavigator = setNavigatorPlatform('Linux x86_64') })
  afterEach(() => restoreNavigator())

  const callbacks = () => ({ onShowSettings: vi.fn(), onShowShortcuts: vi.fn(), onSave: vi.fn() })
  const create = (options = {}) => new JavaEditor({ ownerDocument: { body: {} } } as HTMLElement, options)
  const ctrl = (editor: JavaEditor, key: string, keyCode: number, shiftKey = false): boolean => (
    runScopeHandlers(editor.view, {
      key, keyCode, shiftKey, ctrlKey: true, altKey: false, metaKey: false,
      preventDefault: () => {}, stopPropagation: () => {},
    } as KeyboardEvent, 'editor')
  )

  it('opens settings and the shortcut list, and saves', () => {
    const called = callbacks()
    const editor = create(called)
    expect(ctrl(editor, ',', 188)).toBe(true)
    expect(called.onShowSettings).toHaveBeenCalledOnce()
    expect(ctrl(editor, '?', 191, true)).toBe(true)
    expect(called.onShowShortcuts).toHaveBeenCalledOnce()
    expect(ctrl(editor, 's', 83)).toBe(true)
    expect(called.onSave).toHaveBeenCalledOnce()
  })

  it('duplicates a line and undoes it', () => {
    const editor = create()
    editor.setValue('int a;\n')
    expect(ctrl(editor, 'd', 68)).toBe(true)
    expect(editor.getValue()).toBe('int a;\nint a;\n')
    expect(ctrl(editor, 'z', 90)).toBe(true)
    expect(editor.getValue()).toBe('int a;\n')
  })

  it('leaves the clipboard chords to the webview', () => {
    const editor = create()
    editor.setValue('int a;\n')
    for (const [key, keyCode] of [['x', 88], ['c', 67], ['v', 86]] as const) {
      expect(ctrl(editor, key, keyCode)).toBe(false)
    }
    expect(editor.getValue()).toBe('int a;\n')
  })
})
