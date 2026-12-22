import { codeFolding } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@codemirror/language', async (importOriginal) => ({
  ...await importOriginal<typeof import('@codemirror/language')>(),
  codeFolding: vi.fn(() => []),
}))

afterEach(() => { vi.unstubAllGlobals() })

it('unfolds when the main button goes down on the placeholder', async () => {
  await import('../../../src/editor/import-folding')
  const { placeholderDOM } = vi.mocked(codeFolding).mock.calls[0][0]!
  vi.stubGlobal('document', { createElement: () => Object.assign(new EventTarget(), { setAttribute: vi.fn() }) })
  const unfold = vi.fn()
  const focus = vi.fn()
  const element = placeholderDOM!({ focus } as unknown as EditorView, unfold, '…')
  const press = (button: number) => element.dispatchEvent(Object.assign(new Event('mousedown'), { button }))

  press(2)
  expect(unfold).not.toHaveBeenCalled()
  press(0)
  element.dispatchEvent(new Event('click'))
  expect(unfold).toHaveBeenCalledOnce()
  expect(focus).toHaveBeenCalledOnce()
})
