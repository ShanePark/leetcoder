import { readFileSync } from 'node:fs'
import { closeBrackets } from '@codemirror/autocomplete'
import { undo } from '@codemirror/commands'
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleJavaCloserInput } from '../../../src/editor/closer-input'
import { inputMethodComposition } from '../../../src/editor/composition'
import { mutableEditorView } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

const WEBKIT = 'Apple Computer, Inc.'

afterEach(() => { vi.unstubAllGlobals() })

function extension(vendor: string, macPlatform = false) {
  vi.stubGlobal('navigator', { vendor })
  return inputMethodComposition(macPlatform)
}

type Fields = { data?: string; inputType?: string; keyCode?: number; isComposing?: boolean }

/** An editor on WebKitGTK that gets the events of `fire` the way the library passes them on. */
function harness(marked = '|') {
  const { view, state } = mutableEditorView(markedState(marked, [
    EditorView.inputHandler.of(handleJavaCloserInput), closeBrackets(),
  ]))
  const selection = { focusNode: {}, focusOffset: 3, collapse: vi.fn() }
  const contentDOM = Object.assign(new EventTarget(), { ownerDocument: { getSelection: () => selection } })
  Object.assign(view, { contentDOM })
  const plugin = extension(WEBKIT) as unknown as {
    create(view: EditorView): PluginValue
    domEventObservers: Record<string, (this: PluginValue, event: Event, view: EditorView) => void>
  }
  expect(plugin).toBeInstanceOf(ViewPlugin)
  const value = plugin.create(view)
  const fire = (type: string, fields: Fields = {}) => {
    const event = Object.assign(new Event(type), fields)
    contentDOM.dispatchEvent(event)
    plugin.domEventObservers[type]?.call(value, event, view)
    return event as Event & { synthetic?: boolean }
  }
  return { fire, selection, view, state }
}

describe('input method composition', () => {
  it('changes nothing in other engines', () => {
    expect(extension('Google Inc.')).toEqual([])
    expect(extension(WEBKIT, true)).toEqual([])
  })

  it('keeps the key that follows an open syllable', () => {
    const { fire } = harness()
    expect(fire('keydown', { keyCode: 229, isComposing: true }).synthetic).toBeUndefined()
    fire('compositionend', { data: '안' })
    expect(fire('keydown', { keyCode: 229, isComposing: false }).synthetic).toBeUndefined()
    expect(fire('keydown', { keyCode: 13, isComposing: false }).synthetic).toBe(true)
  })

  it('marks that key the way the installed library expects', () => {
    const library = readFileSync(new URL('../../../node_modules/@codemirror/view/dist/index.js', import.meta.url), 'utf8')
    const rule = /^ {4}ignoreDuringComposition\(event\) \{\n[\s\S]*?^ {4}\}$/m.exec(library)?.[0]
    const input = new Function('browser', `return { ${rule} }`)({ safari: true, ios: false })
    const dropsKey = (marked: boolean) => {
      const { fire } = harness()
      Object.assign(input, { composing: -1, compositionPendingKey: true, compositionEndedAt: Date.now() })
      return input.ignoreDuringComposition(marked
        ? fire('keydown', { keyCode: 13, isComposing: false })
        : Object.assign(new Event('keydown'), { keyCode: 13, isComposing: false }))
    }
    expect(dropsKey(false)).toBe(true)
    expect(dropsKey(true)).toBe(false)
  })

  it('sets the selection again before text that was taken out is put back', () => {
    const { fire, selection } = harness()
    fire('beforeinput', { inputType: 'insertCompositionText', data: 'ㅎ' })
    fire('beforeinput', { inputType: 'deleteByComposition' })
    expect(selection.collapse).not.toHaveBeenCalled()
    fire('beforeinput', { inputType: 'insertCompositionText', data: '하' })
    expect(selection.collapse).toHaveBeenCalledExactlyOnceWith(selection.focusNode, 3)
    fire('beforeinput', { inputType: 'insertCompositionText', data: '한' })
    fire('beforeinput', { inputType: 'insertText', data: 'a' })
    expect(selection.collapse).toHaveBeenCalledOnce()
  })

  it.each([
    ['println("안녕"|");', '안녕"', 'println("안녕"|);'],
    ['foo(한)|);', '한)', 'foo(한)|;'],
    ['foo(한));|;', '한;', 'foo(한));|'],
    ['foo(bar(한)|, 1);', '한)', 'foo(bar(한)|, 1);'],
    ['foo("한)|)");', '한)', 'foo("한)|)");'],
    ['foo(한|);', '한', 'foo(한|);'],
  ])('steps over the closer committed with a syllable: %s', async (typed, data, expected) => {
    const { fire, state } = harness(inMethod(typed))
    fire('compositionend', { data })
    await Promise.resolve()
    expect(markedSource(state())).toBe(inMethod(expected))
  })

  it('steps over at every cursor and undoes as part of the composed text', async () => {
    const { fire, state, view } = harness(inMethod('foo("|");\nfoo("|");'))
    view.dispatch({ ...view.state.replaceSelection('안"'), userEvent: 'input.type.compose' })
    fire('compositionend', { data: '안"' })
    await Promise.resolve()
    expect(markedSource(state())).toBe(inMethod('foo("안"|);\nfoo("안"|);'))
    undo(view)
    expect(markedSource(state())).toBe(inMethod('foo("|");\nfoo("|");'))
  })
})
