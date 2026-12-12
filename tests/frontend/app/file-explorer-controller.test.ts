import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProblemFileEntry } from '../../../src/backend'
import type { FilesViewCallbacks, FilesViewModel } from '../../../src/app/files-view'
import type { AppState, OpenFileTab } from '../../../src/app/types'
import { FileExplorerController } from '../../../src/app/file-explorer-controller'

const view = vi.hoisted(() => ({
  callbacks: null as FilesViewCallbacks | null,
  model: null as FilesViewModel | null,
}))

vi.mock('../../../src/app/files-view', () => ({
  FILE_GROUPS: [],
  OTHER_GROUP: { key: 'other' },
  getFilenameMatchedPaths: () => [],
  renderFilesView: (_elements: unknown, model: FilesViewModel, callbacks: FilesViewCallbacks) => {
    view.model = model
    view.callbacks = callbacks
    callbacks.onRendered?.()
  },
}))

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function harness() {
  const files: ProblemFileEntry[] = [1, 2, 3].map((number) => ({
    path: `src/main/java/easy/Q${number}Problem.java`,
    name: `Q${number}Problem.java`,
    packageSegment: 'easy',
  }))
  const state = {
    files,
    openTabs: [] as OpenFileTab[],
    selectedPath: files[0].path,
    fileSearch: '',
    projectValid: true,
    contextMenu: null,
  } as unknown as AppState
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('window', {
    requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
  })
  // The files view is mocked, so rows start as it would render them and then
  // track the classes the controller toggles.
  const rows = files.map((file) => {
    const classes = new Set(file.path === state.selectedPath ? ['is-active'] : [])
    return {
      dataset: { path: file.path },
      classes,
      classList: {
        toggle: vi.fn((name: string, force: boolean) => {
          if (force) classes.add(name)
          else classes.delete(name)
        }),
      },
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      closest: () => ({ hidden: false }),
      scrollIntoView: vi.fn(),
    }
  })
  const element = { classList: { toggle: vi.fn() } }
  const root = {
    querySelector: (selector: string) => {
      if (selector === '.file-item.is-active') {
        return rows.find((row) => row.classes.has('is-active')) ?? null
      }
      return selector.startsWith('#file-group-') ? null : element
    },
    querySelectorAll: () => rows,
  } as unknown as HTMLElement
  const document = {
    openFile: vi.fn<(file: ProblemFileEntry) => Promise<void>>().mockResolvedValue(undefined),
  }
  const controller = new FileExplorerController({
    root,
    state,
    document,
    dialogs: { openFileContextMenu: vi.fn(), renderContextMenu: vi.fn() },
    search: { update: vi.fn() },
    repositoryGeneration: () => 0,
    isActive: () => true,
    revealLine: vi.fn(),
  })
  const flushFrames = () => {
    frames.splice(0).forEach((callback) => callback(0))
  }
  controller.renderFiles()
  flushFrames()
  rows.forEach((row) => row.scrollIntoView.mockClear())
  return { controller, document, state, files, rows, flushFrames }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('file explorer selection scrolling', () => {
  it('preserves the list position through a direct selection and editor focus', async () => {
    const h = harness()
    const opening = deferred()
    h.document.openFile.mockImplementation(async (file) => {
      await opening.promise
      h.state.selectedPath = file.path
      h.controller.updateFileExplorerState()
      h.controller.renderFiles()
      h.controller.revealSelectedFileInExplorer()
    })

    view.callbacks?.onFileSelect(h.files[1])
    opening.resolve()
    await opening.promise
    await Promise.resolve()
    h.flushFrames()

    expect(h.state.selectedPath).toBe(h.files[1].path)
    expect(h.rows.every((row) => row.scrollIntoView.mock.calls.length === 0)).toBe(true)

    h.controller.revealSelectedFileInExplorer()
    h.flushFrames()
    expect(h.rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
  })

  it('preserves the list position when clicking the already-selected file', async () => {
    const h = harness()
    h.document.openFile.mockImplementation(async () => {
      h.controller.revealSelectedFileInExplorer()
    })

    view.callbacks?.onFileSelect(h.files[0])
    await Promise.resolve()
    h.flushFrames()
    expect(h.rows[0].scrollIntoView).not.toHaveBeenCalled()
  })

  it('keeps the latest direct selection suppressed when an older request finishes', async () => {
    const h = harness()
    const first = deferred()
    const second = deferred()
    h.document.openFile
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    view.callbacks?.onFileSelect(h.files[1])
    view.callbacks?.onFileSelect(h.files[2])
    first.resolve()
    await first.promise
    h.state.selectedPath = h.files[2].path
    h.controller.updateFileExplorerState()
    h.flushFrames()
    expect(h.rows[2].scrollIntoView).not.toHaveBeenCalled()
    second.resolve()
    await second.promise
  })

  it('centers external navigation and ignores a queued reveal for an older selection', () => {
    const h = harness()
    h.controller.scrollActiveFileIntoView()
    h.state.selectedPath = h.files[1].path
    h.flushFrames()
    expect(h.rows[0].scrollIntoView).not.toHaveBeenCalled()

    h.controller.updateFileExplorerState()
    h.flushFrames()
    expect(h.rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
  })

  it('does not reveal a row still marked for an older selection', () => {
    const h = harness()
    h.state.selectedPath = h.files[1].path

    h.controller.scrollActiveFileIntoView()
    h.flushFrames()
    expect(h.rows.every((row) => row.scrollIntoView.mock.calls.length === 0)).toBe(true)

    h.controller.updateFileExplorerState()
    h.flushFrames()
    expect(h.rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(h.rows[0].scrollIntoView).not.toHaveBeenCalled()
  })

  it('centers the active row when the selected path uses different separators', () => {
    const h = harness()
    h.state.selectedPath = './src\\main\\java//easy/Q2Problem.java'

    h.controller.updateFileExplorerState()
    h.flushFrames()

    expect(h.rows[1].classList.toggle).toHaveBeenCalledWith('is-active', true)
    expect(h.rows[1].scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    expect(h.rows[0].scrollIntoView).not.toHaveBeenCalled()
  })
})

describe('file explorer open-tab state', () => {
  function openTab(id: number, path: string): OpenFileTab {
    return { id, path, name: path.slice(path.lastIndexOf('/') + 1), packageSegment: 'easy' }
  }

  it('marks open rows from the open tabs, ignoring slash differences but not case', () => {
    const h = harness()
    h.state.openTabs = [
      openTab(1, './src\\main\\java//easy/Q2Problem.java'),
      openTab(2, 'src/main/java/easy/q3problem.java'),
    ]

    h.controller.updateFileExplorerState()

    expect(h.rows[0].classList.toggle).toHaveBeenLastCalledWith('is-open', false)
    expect(h.rows[1].classList.toggle).toHaveBeenLastCalledWith('is-open', true)
    expect(h.rows[2].classList.toggle).toHaveBeenLastCalledWith('is-open', false)
  })

  it('gives the files view the same open-tab lookup', () => {
    const h = harness()
    h.state.openTabs = [openTab(1, 'src/main/java/easy/Q2Problem.java')]

    h.controller.renderFiles()

    expect(view.model?.isFileOpen?.(h.files[1].path)).toBe(true)
    expect(view.model?.isFileOpen?.('/src/main/java//easy/Q2Problem.java')).toBe(true)
    expect(view.model?.isFileOpen?.(h.files[0].path)).toBe(false)
    expect(view.model?.isFileOpen?.('src/main/java/easy/q2problem.java')).toBe(false)
  })
})
