import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { file, deferred, installDom, startApp, createBackend, type DomHarness } from './lifecycle-harness'
import { FileDialogController, type FileDialogState } from '../../../src/app/file-dialog-controller'
import { renderDiscardGitDialog, renderGitContextMenu } from '../../../src/app/dialogs-view'
import { createGitState } from '../../../src/app/git-controller'

function harness(dom: DomHarness) {
  const state: FileDialogState = {
    repoPath: '/repo',
    projectValid: true,
    busy: false,
    files: [file],
    contextMenu: null,
    gitContextMenu: null,
    git: createGitState(),
  }
  const operations = {
    showGitFileInManager: vi.fn().mockResolvedValue(undefined),
    discardGitChanges: vi.fn().mockResolvedValue(undefined),
    deleteFile: vi.fn().mockResolvedValue(undefined),
    duplicateFile: vi.fn().mockResolvedValue(undefined),
    renameFile: vi.fn().mockResolvedValue(undefined),
  }
  const setMessage = vi.fn()
  const controller = new FileDialogController({
    root: dom.root as unknown as HTMLElement,
    state,
    operations,
    setMessage,
  })
  controller.bindEvents()
  return { controller, state, operations, setMessage }
}

describe('file dialog orchestration', () => {
  let dom: DomHarness
  let h: ReturnType<typeof harness>

  beforeEach(() => {
    dom = installDom()
    h = harness(dom)
  })

  afterEach(() => {
    h.controller.dispose()
    dom.restore()
  })

  it('opens mutually exclusive menus, focuses their first action, and closes on Escape', () => {
    h.controller.openFileContextMenu(file, 10, 20)
    expect(h.state.contextMenu).toEqual({ file, x: 10, y: 20 })
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#duplicate-file-action'))

    const gitFile = { path: file.path, status: 'M', staged: false, additions: null, deletions: null }
    h.controller.openGitContextMenu(gitFile, 30, 40)
    expect(h.state.contextMenu).toBeNull()
    expect(h.state.gitContextMenu).toEqual({ file: gitFile, x: 30, y: 40 })
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#git-discard-action'))

    const event = { key: 'Escape', preventDefault: vi.fn() } as unknown as KeyboardEvent
    h.controller.handleEscape(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(h.state.gitContextMenu).toBeNull()
  })

  it('requires delete confirmation and restores search focus when cancelled', async () => {
    h.controller.openFileContextMenu(file, 0, 0)
    dom.root.querySelector('#delete-file-action').dispatch('click')
    await Promise.resolve()
    expect(h.operations.deleteFile).not.toHaveBeenCalled()
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#cancel-delete-file'))
    dom.root.querySelector('#cancel-delete-file').dispatch('click')
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#file-search'))

    h.controller.openFileContextMenu(file, 0, 0)
    dom.root.querySelector('#delete-file-action').dispatch('click')
    const preventDefault = vi.fn()
    dom.root.querySelector('#delete-file-form').dispatch('submit', { preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(h.operations.deleteFile).toHaveBeenCalledExactlyOnceWith(file)
  })

  it('returns focus to the given element when a delete opened elsewhere is cancelled', async () => {
    const origin = dom.document.createElement('div')
    h.controller.openDeleteFileDialog(file, origin as unknown as HTMLElement)
    await Promise.resolve()
    dom.root.querySelector('#cancel-delete-file').dispatch('click')
    expect(dom.document.activeElement).toBe(origin)
    expect(h.operations.deleteFile).not.toHaveBeenCalled()
  })

  it('rejects invalid and existing rename targets before passing a normalized name to operations', async () => {
    h.controller.openFileContextMenu(file, 0, 0)
    dom.root.querySelector('#rename-file-action').dispatch('click')
    const input = dom.root.querySelector('#rename-file-input')
    const form = dom.root.querySelector('#rename-file-form')
    const submit = () => form.dispatch('submit', { preventDefault: vi.fn() })
    expect(input.value).toBe('Q1TwoSum')

    input.value = 'invalid/name'
    submit()
    expect(h.setMessage).toHaveBeenLastCalledWith('Enter a valid Java filename.', 'error')
    expect(h.operations.renameFile).not.toHaveBeenCalled()

    h.state.files.push({ ...file, path: 'src/main/java/easy/Q2.java', name: 'Q2.java' })
    input.value = 'Q2'
    submit()
    expect(h.setMessage).toHaveBeenLastCalledWith('A file named Q2.java already exists.', 'error')
    expect(h.operations.renameFile).not.toHaveBeenCalled()

    input.value = 'Q3'
    submit()
    await Promise.resolve()
    expect(h.operations.renameFile).toHaveBeenCalledExactlyOnceWith(file, 'Q3.java')
    expect(dom.root.querySelector('#rename-file-dialog').hidden).toBe(true)
  })

  it.each([
    ['1bad', "'1bad' is not a valid Java name."],
    ['bad name', "'bad name' is not a valid Java name."],
    ['Bad-name.java', "'Bad-name' is not a valid Java name."],
    ['class', "'class' is a Java keyword."],
    ['record.java', "A type cannot be named 'record'."],
  ])('keeps the rename dialog open for %j, which names no class', async (name, message) => {
    h.controller.openRenameFileDialog(file, null)
    const input = dom.root.querySelector('#rename-file-input')
    input.value = name
    dom.root.querySelector('#rename-file-form').dispatch('submit', { preventDefault: vi.fn() })
    await Promise.resolve()
    expect(h.setMessage).toHaveBeenLastCalledWith(message, 'error')
    expect(h.operations.renameFile).not.toHaveBeenCalled()
    expect(dom.root.querySelector('#rename-file-dialog').hidden).toBe(false)
    expect(dom.document.activeElement).toBe(input)
  })

  it('renames a file opened from the editor and returns focus there', async () => {
    const origin = dom.document.createElement('div')
    h.controller.openRenameFileDialog(file, origin as unknown as HTMLElement)
    const input = dom.root.querySelector('#rename-file-input')
    await Promise.resolve()
    expect(dom.document.activeElement).toBe(input)
    expect(input.value).toBe(file.name.replace('.java', ''))

    input.value = 'Q3'
    dom.root.querySelector('#rename-file-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.renameFile).toHaveBeenCalledExactlyOnceWith(file, 'Q3.java')
    expect(dom.document.activeElement).toBe(origin)
  })

  it('restores Git focus after the confirmed discard operation settles', async () => {
    const pending = deferred<void>()
    h.operations.discardGitChanges.mockImplementation(() => pending.promise)
    const gitFile = { path: file.path, status: 'M', staged: false, additions: null, deletions: null }
    h.controller.openGitContextMenu(gitFile, 0, 0)
    dom.root.querySelector('#git-discard-action').dispatch('click')
    await Promise.resolve()
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#cancel-discard-git'))
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).toHaveBeenCalledExactlyOnceWith(gitFile)
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#cancel-discard-git'))
    pending.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#git-tab'))
  })

  it('confirms only the editor path and returns focus there on cancellation or completion', async () => {
    const origin = dom.document.createElement('div')
    const focusTarget = origin as unknown as HTMLElement
    h.state.git.rowSelectedPaths = [file.path, 'another.java']

    h.controller.openEditorDiscardDialog(file.path, focusTarget)
    expect(renderDiscardGitDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      files: [{ path: file.path }],
    }))
    expect(h.operations.discardGitChanges).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(dom.document.activeElement).toBe(dom.root.querySelector('#cancel-discard-git'))
    dom.root.querySelector('#cancel-discard-git').dispatch('click')
    expect(dom.document.activeElement).toBe(origin)
    expect(h.operations.discardGitChanges).not.toHaveBeenCalled()

    h.controller.openEditorDiscardDialog(file.path, focusTarget)
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).toHaveBeenCalledExactlyOnceWith(file.path)
    await Promise.resolve()
    expect(dom.document.activeElement).toBe(origin)
  })

  it('confirms a snapshot of all highlighted rows when the clicked row is highlighted', () => {
    const changes = ['Q1.java', 'Q2.java', 'Q3.java'].map((path) => ({
      path, status: 'M', staged: false, additions: null, deletions: null,
    }))
    h.state.git.files = changes
    h.state.git.rowSelectedPaths = ['Q1.java', 'Q2.java', 'missing.java']
    h.controller.openGitContextMenu(changes[1], 0, 0)
    expect(renderGitContextMenu).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      targetCount: 2,
    }))
    dom.root.querySelector('#git-discard-action').dispatch('click')
    expect(h.operations.discardGitChanges).not.toHaveBeenCalled()
    expect(renderDiscardGitDialog).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      files: changes.slice(0, 2),
    }))
    h.state.git.rowSelectedPaths = ['Q3.java']
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).toHaveBeenCalledExactlyOnceWith(changes.slice(0, 2))
  })

  it('ignores commit checkboxes when choosing what to discard', () => {
    const changes = ['Q1.java', 'Q2.java', 'Q3.java'].map((path) => ({
      path, status: 'M', staged: false, additions: null, deletions: null,
    }))
    h.state.git.files = changes
    h.state.git.selectedPaths = ['Q1.java', 'Q2.java', 'Q3.java']
    h.state.git.rowSelectedPaths = ['Q2.java']
    h.controller.openGitContextMenu(changes[1], 0, 0)
    expect(renderGitContextMenu).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
      targetCount: 1,
    }))
    dom.root.querySelector('#git-discard-action').dispatch('click')
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).toHaveBeenCalledExactlyOnceWith(changes[1])
    expect(h.state.git.selectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java'])
  })

  it('discards only the clicked file when it is outside the highlighted rows', () => {
    const changes = ['Q1.java', 'Q2.java'].map((path) => ({
      path, status: 'M', staged: false, additions: null, deletions: null,
    }))
    h.state.git.files = changes
    h.state.git.rowSelectedPaths = ['Q1.java']
    h.controller.openGitContextMenu(changes[1], 0, 0)
    dom.root.querySelector('#git-discard-action').dispatch('click')
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).toHaveBeenCalledExactlyOnceWith(changes[1])
  })

  it('wires the heading checkbox to select-all and clear commands', async () => {
    const { backend } = createBackend()
    const app = await startApp(dom, backend)
    try {
      const git = (app as unknown as { gitController: {
        selectAllFiles: () => void; selectNoFiles: () => void
      } }).gitController
      const selectAll = vi.spyOn(git, 'selectAllFiles')
      const selectNone = vi.spyOn(git, 'selectNoFiles')
      const checkbox = dom.root.querySelector('#git-select-all-checkbox')
      checkbox.dispatch('change', { target: { checked: true } })
      expect(selectAll).toHaveBeenCalledOnce()
      expect(selectNone).not.toHaveBeenCalled()
      checkbox.dispatch('change', { target: { checked: false } })
      expect(selectNone).toHaveBeenCalledOnce()
    } finally {
      await app.destroy()
    }
  })

  it('cancels a pending discard when the repository dialog state resets', () => {
    const change = { path: file.path, status: 'M', staged: false, additions: null, deletions: null }
    h.controller.openGitContextMenu(change, 0, 0)
    dom.root.querySelector('#git-discard-action').dispatch('click')
    h.controller.resetGitDiscardDialog()
    dom.root.querySelector('#discard-git-form').dispatch('submit', { preventDefault: vi.fn() })
    expect(h.operations.discardGitChanges).not.toHaveBeenCalled()
  })

  it('blocks busy operations and removes its DOM listeners when disposed', () => {
    h.controller.openFileContextMenu(file, 0, 0)
    h.state.busy = true
    dom.root.querySelector('#duplicate-file-action').dispatch('click')
    dom.root.querySelector('#delete-file-action').dispatch('click')
    expect(h.operations.duplicateFile).not.toHaveBeenCalled()
    expect(h.operations.deleteFile).not.toHaveBeenCalled()
    expect(h.state.contextMenu).not.toBeNull()

    h.state.busy = false
    h.controller.dispose()
    dom.root.querySelector('#duplicate-file-action').dispatch('click')
    expect(h.operations.duplicateFile).not.toHaveBeenCalled()
    expect(dom.root.querySelector('#rename-file-form').totalListenerCount()).toBe(0)
  })
})
