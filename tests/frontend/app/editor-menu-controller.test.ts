import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDom, type DomHarness } from './lifecycle-harness'
import { EditorMenuController } from '../../../src/app/editor-menu-controller'

describe('editor context menu', () => {
  let dom: DomHarness
  let controller: EditorMenuController
  const options = {
    isBusy: vi.fn(),
    duplicate: vi.fn(),
    discardChanges: vi.fn(),
    deleteFile: vi.fn(),
    focusEditor: vi.fn(),
  }
  const request = {
    x: 10,
    y: 20,
    showContextActions: vi.fn(),
    cut: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    selectAll: vi.fn(),
    rename: vi.fn(),
    run: vi.fn(),
    testMethod: null,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    options.isBusy.mockReturnValue(false)
    dom = installDom()
    Object.assign(dom.root.querySelector('#editor-context-menu'), { style: {} })
    controller = new EditorMenuController({ root: dom.root as unknown as HTMLElement, ...options })
    controller.bindEvents()
  })

  afterEach(() => {
    controller.dispose()
    dom.restore()
  })

  it('duplicates the open file and returns focus to the code', () => {
    controller.open(request)
    expect(dom.root.querySelector('#editor-context-menu').hidden).toBe(false)
    dom.root.querySelector('#editor-duplicate-action').dispatch('click')
    expect(options.duplicate).toHaveBeenCalledOnce()
    expect(options.focusEditor).toHaveBeenCalledOnce()
    expect(dom.root.querySelector('#editor-context-menu').hidden).toBe(true)
  })

  it.each([
    ['#editor-context-actions-action', 'showContextActions'],
    ['#editor-cut-action', 'cut'],
    ['#editor-copy-action', 'copy'],
    ['#editor-paste-action', 'paste'],
    ['#editor-select-all-action', 'selectAll'],
    ['#editor-rename-action', 'rename'],
    ['#editor-run-action', 'run'],
  ] as const)('runs the editor command behind %s', (selector, command) => {
    controller.open(request)
    dom.root.querySelector(selector).dispatch('click')
    expect(request[command]).toHaveBeenCalledOnce()
    expect(options.duplicate).not.toHaveBeenCalled()
  })

  it('hides inapplicable actions but only disables Rename', () => {
    controller.open({ ...request, showContextActions: null, cut: null, copy: null, rename: null, run: null })
    for (const id of ['context-actions', 'cut', 'copy', 'run']) {
      expect(dom.root.querySelector(`#editor-${id}-action`).hidden).toBe(true)
    }
    expect(dom.root.querySelector('#editor-rename-action').hidden).toBe(false)
    expect(dom.root.querySelector('#editor-rename-action').disabled).toBe(true)

    controller.open(request)
    for (const id of ['context-actions', 'cut', 'copy', 'run']) {
      expect(dom.root.querySelector(`#editor-${id}-action`).hidden).toBe(false)
    }
    expect(dom.root.querySelector('#editor-rename-action').disabled).toBe(false)
  })

  it('names the test it will run', () => {
    const run = dom.root.querySelector('#editor-run-action')
    controller.open({ ...request, testMethod: 'test' })
    expect(run.textContent).toBe("Run 'test()'")
    controller.open(request)
    expect(run.textContent).toBe('Run All Tests')
  })

  it('asks the app to delete the open file', () => {
    controller.open(request)
    dom.root.querySelector('#editor-delete-action').dispatch('click')
    expect(options.deleteFile).toHaveBeenCalledOnce()
  })

  it('asks the app to confirm discarding changes to the open file', () => {
    controller.open(request)
    dom.root.querySelector('#editor-discard-action').dispatch('click')
    expect(options.discardChanges).toHaveBeenCalledOnce()
    expect(options.deleteFile).not.toHaveBeenCalled()
    expect(dom.root.querySelector('#editor-context-menu').hidden).toBe(true)
  })

  it('disables running and file mutations while the app is busy', () => {
    options.isBusy.mockReturnValue(true)
    controller.open(request)
    expect(dom.root.querySelector('#editor-run-action').disabled).toBe(true)
    expect(dom.root.querySelector('#editor-duplicate-action').disabled).toBe(true)
    expect(dom.root.querySelector('#editor-discard-action').disabled).toBe(true)
    expect(dom.root.querySelector('#editor-delete-action').disabled).toBe(true)
  })
})
