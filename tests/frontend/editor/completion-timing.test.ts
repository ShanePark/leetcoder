import { completionStatus } from '@codemirror/autocomplete'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import { runScopeHandlers, ViewPlugin, type EditorView, type PluginValue } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JavaEditor } from '../../../src/editor'

const popup = vi.hoisted(() => ({ parts: [] as unknown[] }))

vi.mock('@codemirror/autocomplete', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/autocomplete')>()
  return {
    ...original,
    autocompletion: (config: Parameters<typeof original.autocompletion>[0]) => {
      popup.parts = original.autocompletion(config) as unknown[]
      return popup.parts
    },
  }
})

/** The editor's state and its completion plugin, which starts the queries, without browser layout. */
vi.mock('@codemirror/view', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/view')>()
  class StateOnlyEditorView {
    state: EditorState
    plugin: PluginValue
    constructor(options: { state: EditorState }) {
      this.state = options.state
      const queries = popup.parts.find((part) => part instanceof original.ViewPlugin) as ViewPlugin<PluginValue>
      this.plugin = (queries as unknown as { create: (view: unknown) => PluginValue }).create(this)
    }
    dispatch = (spec: TransactionSpec) => {
      const startState = this.state
      const transaction = startState.update(spec)
      this.state = transaction.state
      this.plugin.update!({
        startState, state: this.state, transactions: [transaction],
        docChanged: transaction.docChanged, selectionSet: Boolean(transaction.selection),
      } as never)
    }
    focus = () => {}
  }
  Object.setPrototypeOf(StateOnlyEditorView, original.EditorView)
  return { ...original, EditorView: StateOnlyEditorView }
})

describe('the suggestions behind a word that is typed fast', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  async function typed(word: string, gap: number): Promise<EditorView> {
    const editor = new JavaEditor({ ownerDocument: { body: {} } } as HTMLElement)
    editor.setValue('class A {\n    int counter;\n    void f() {\n        \n    }\n}\n')
    const { view } = editor
    view.dispatch({ selection: { anchor: editor.getValue().indexOf('        \n') + 8 } })
    for (const letter of word) {
      view.dispatch({ ...view.state.replaceSelection(letter), userEvent: 'input.type' })
      await vi.advanceTimersByTimeAsync(gap)
    }
    return view
  }

  it.each([['co', 30], ['coun', 60]])('are open and taken by Enter at once: %s at %i ms a letter', async (word, gap) => {
    const view = await typed(word, gap)
    expect(completionStatus(view.state)).toBe('active')
    expect(runScopeHandlers(view, { key: 'Enter', keyCode: 13 } as KeyboardEvent, 'editor')).toBe(true)
    expect(view.state.doc.toString()).toContain('        counter\n')
  })
})
