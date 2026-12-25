import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DocumentController,
  type DocumentControllerBackend,
  type DocumentControllerContext,
  type DocumentControllerEditor,
  type DocumentControllerState,
} from '../../../src/app/document-controller'
import type { ProblemFileEntry } from '../../../src/backend'

const fileA: ProblemFileEntry = {
  path: 'src/main/java/easy/Q1TwoSum.java',
  name: 'Q1TwoSum.java',
  packageSegment: 'easy',
}
const fileB: ProblemFileEntry = {
  path: 'src/main/java/easy/Q20ValidParentheses.java',
  name: 'Q20ValidParentheses.java',
  packageSegment: 'easy',
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function createState(overrides: Partial<DocumentControllerState> = {}): DocumentControllerState {
  return {
    repoPath: '/repo',
    projectValid: true,
    files: [fileA, fileB],
    openTabs: [],
    activeTabId: null,
    selectedPath: null,
    selectedSource: '',
    savedSource: '',
    selectedFqcn: null,
    dirty: false,
    saveError: null,
    testRun: null,
    busy: false,
    ...overrides,
  }
}

function createHarness(overrides: Partial<DocumentControllerState> = {}): {
  controller: DocumentController
  state: DocumentControllerState
  backend: {
    readProblemFile: ReturnType<typeof vi.fn<DocumentControllerBackend['readProblemFile']>>
    saveProblemFile: ReturnType<typeof vi.fn<DocumentControllerBackend['saveProblemFile']>>
  }
  editor: {
    value: string
    setValue: ReturnType<typeof vi.fn<DocumentControllerEditor['setValue']>>
    reloadExternalValue: ReturnType<typeof vi.fn<DocumentControllerEditor['reloadExternalValue']>>
    focus: ReturnType<typeof vi.fn<DocumentControllerEditor['focus']>>
    setIssues: ReturnType<typeof vi.fn<DocumentControllerEditor['setIssues']>>
    isRenaming: ReturnType<typeof vi.fn<DocumentControllerEditor['isRenaming']>>
    finishRename: ReturnType<typeof vi.fn<DocumentControllerEditor['finishRename']>>
  }
  hooks: {
    resetTestState: ReturnType<typeof vi.fn>
    renderAll: ReturnType<typeof vi.fn>
    renderFileHeading: ReturnType<typeof vi.fn>
    renderFileTabs: ReturnType<typeof vi.fn>
    updateFileTabState: ReturnType<typeof vi.fn>
    updateFileExplorerState: ReturnType<typeof vi.fn>
    updateEditorVisibility: ReturnType<typeof vi.fn>
    renderResult: ReturnType<typeof vi.fn>
    setExpandedGroup: ReturnType<typeof vi.fn>
    scheduleLiveDiagnostics: ReturnType<typeof vi.fn>
    markGitStale: ReturnType<typeof vi.fn>
    setSavedSource: ReturnType<typeof vi.fn>
    setMessage: ReturnType<typeof vi.fn>
    renderBusyControls: ReturnType<typeof vi.fn>
    documentLoaded: ReturnType<typeof vi.fn>
  }
  setGeneration: (generation: number) => void
} {
  const state = createState(overrides)
  const backend = {
    readProblemFile: vi.fn<DocumentControllerBackend['readProblemFile']>(),
    saveProblemFile: vi.fn<DocumentControllerBackend['saveProblemFile']>(),
  }
  backend.readProblemFile.mockImplementation(async (_repoPath, path) => (
    path === fileA.path ? 'class A {}' : 'class B {}'
  ))
  backend.saveProblemFile.mockResolvedValue(undefined)

  const editor = {
    value: '',
    setValue: vi.fn<DocumentControllerEditor['setValue']>((source) => {
      editor.value = source
    }),
    reloadExternalValue: vi.fn<DocumentControllerEditor['reloadExternalValue']>((source) => {
      editor.value = source
    }),
    focus: vi.fn<DocumentControllerEditor['focus']>(),
    setIssues: vi.fn<DocumentControllerEditor['setIssues']>(),
    isRenaming: vi.fn<DocumentControllerEditor['isRenaming']>(() => false),
    finishRename: vi.fn<DocumentControllerEditor['finishRename']>(),
  }
  const hooks = {
    resetTestState: vi.fn(),
    renderAll: vi.fn(),
    renderFileHeading: vi.fn(),
    renderFileTabs: vi.fn(),
    updateFileTabState: vi.fn(),
    updateFileExplorerState: vi.fn(),
    updateEditorVisibility: vi.fn(),
    renderResult: vi.fn(),
    setExpandedGroup: vi.fn(),
    scheduleLiveDiagnostics: vi.fn(),
    markGitStale: vi.fn(),
    setSavedSource: vi.fn(),
    setMessage: vi.fn(),
    renderBusyControls: vi.fn(),
    documentLoaded: vi.fn(),
  }
  let generation = 0
  const context: DocumentControllerContext = {
    state,
    backend,
    editor,
    getRepositoryGeneration: () => generation,
    resetTestState: hooks.resetTestState,
    renderAll: hooks.renderAll,
    renderFileHeading: hooks.renderFileHeading,
    renderFileTabs: hooks.renderFileTabs,
    updateFileTabState: hooks.updateFileTabState,
    updateFileExplorerState: hooks.updateFileExplorerState,
    updateEditorVisibility: hooks.updateEditorVisibility,
    renderResult: hooks.renderResult,
    setExpandedGroup: hooks.setExpandedGroup,
    scheduleLiveDiagnostics: hooks.scheduleLiveDiagnostics,
    markGitStale: hooks.markGitStale,
    setSavedSource: hooks.setSavedSource,
    setMessage: hooks.setMessage,
    renderBusyControls: hooks.renderBusyControls,
    documentLoaded: hooks.documentLoaded,
  }
  const controller = new DocumentController(context)
  return {
    controller,
    state,
    backend,
    editor,
    hooks,
    setGeneration: (value) => {
      generation = value
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('DocumentController', () => {
  it('opens and switches case-distinct files in separate tabs with their own source and save path', async () => {
    const caseVariant: ProblemFileEntry = {
      ...fileA,
      path: 'src/main/java/easy/Q1Twosum.java',
      name: 'Q1Twosum.java',
    }
    const { controller, state, backend, editor } = createHarness({ files: [fileA, caseVariant] })

    await controller.openFile(fileA)
    await controller.openFile(caseVariant)

    expect(state.openTabs.map((tab) => tab.path)).toEqual([fileA.path, caseVariant.path])
    expect(state.selectedPath).toBe(caseVariant.path)
    expect(state.selectedFqcn).toBe('easy.Q1Twosum')
    expect(editor.value).toBe('class B {}')
    expect(controller.openTabForPath(fileA.path)?.id).toBe(1)
    expect(controller.openTabForPath(caseVariant.path)?.id).toBe(2)
    const editedSource = 'class B { int value = 2; }'
    controller.onEditorChange(editedSource)
    await controller.flushPendingSave()
    expect(backend.saveProblemFile).toHaveBeenLastCalledWith('/repo', caseVariant.path, editedSource)

    await controller.openTab(1)

    expect(state.selectedPath).toBe(fileA.path)
    expect(state.selectedFqcn).toBe('easy.Q1TwoSum')
    expect(editor.value).toBe('class A {}')

    backend.readProblemFile.mockResolvedValueOnce(editedSource)
    await controller.openTab(2)

    expect(state.selectedPath).toBe(caseVariant.path)
    expect(editor.value).toBe(editedSource)
    expect(backend.readProblemFile.mock.calls.map((call) => call[1])).toEqual([
      fileA.path, caseVariant.path, fileA.path, caseVariant.path,
    ])
    controller.dispose()
  })

  it('opens a file, creates its tab, and resets the editor through one lifecycle', async () => {
    const { controller, state, backend, editor, hooks } = createHarness()

    await controller.openFile(fileA)

    expect(backend.readProblemFile).toHaveBeenCalledWith('/repo', fileA.path)
    expect(state.openTabs).toEqual([{
      id: 1,
      path: fileA.path,
      name: fileA.name,
      packageSegment: fileA.packageSegment,
    }])
    expect(state.activeTabId).toBe(1)
    expect(state.selectedPath).toBe(fileA.path)
    expect(state.selectedFqcn).toBe('easy.Q1TwoSum')
    expect(state.selectedSource).toBe('class A {}')
    expect(state.savedSource).toBe('class A {}')
    expect(state.dirty).toBe(false)
    expect(editor.value).toBe('class A {}')
    expect(hooks.resetTestState).toHaveBeenCalledOnce()
    expect(hooks.setSavedSource).toHaveBeenCalledWith('class A {}')
    expect(state.busy).toBe(false)
    controller.dispose()
  })

  it('keeps navigation responsive and applies only the newest file read', async () => {
    const { controller, state, backend, editor, hooks } = createHarness()
    const reads = new Map<string, ReturnType<typeof deferred<string>>>()
    backend.readProblemFile.mockImplementation((_repoPath, path) => {
      const pending = deferred<string>()
      reads.set(path, pending)
      return pending.promise
    })

    const openingA = controller.openFile(fileA)
    await Promise.resolve()
    await Promise.resolve()
    const openingB = controller.openFile(fileB)
    await Promise.resolve()
    await Promise.resolve()

    expect(state.busy).toBe(false)
    expect(hooks.renderBusyControls).not.toHaveBeenCalled()
    expect(reads.has(fileA.path)).toBe(true)
    expect(reads.has(fileB.path)).toBe(true)

    reads.get(fileB.path)?.resolve('class B {}')
    await openingB
    reads.get(fileA.path)?.resolve('class A {}')
    await openingA

    expect(state.selectedPath).toBe(fileB.path)
    expect(hooks.renderBusyControls).toHaveBeenCalledOnce()
    expect(state.openTabs).toEqual([{
      id: 1,
      path: fileB.path,
      name: fileB.name,
      packageSegment: fileB.packageSegment,
    }])
    expect(editor.value).toBe('class B {}')
    controller.dispose()
  })

  it('cancels a pending navigation when the user returns to the active file', async () => {
    const { controller, state, backend, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'
    const pendingRead = deferred<string>()
    backend.readProblemFile.mockReturnValue(pendingRead.promise)

    const opening = controller.openFile(fileB)
    await Promise.resolve()
    await Promise.resolve()
    await controller.openFile(fileA)
    pendingRead.resolve('class B {}')
    await opening

    expect(state.selectedPath).toBe(fileA.path)
    expect(state.activeTabId).toBe(1)
    expect(state.openTabs).toEqual([{ id: 1, ...fileA }])
    expect(editor.value).toBe('class A {}')
    controller.dispose()
  })

  it('ignores a read invalidated by an exclusive operation', async () => {
    const { controller, state, backend, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'
    const pendingRead = deferred<string>()
    backend.readProblemFile.mockReturnValue(pendingRead.promise)

    const opening = controller.openFile(fileB)
    await Promise.resolve()
    await Promise.resolve()
    controller.invalidatePendingNavigation()
    pendingRead.resolve('class B {}')
    await opening

    expect(state.selectedPath).toBe(fileA.path)
    expect(state.activeTabId).toBe(1)
    expect(editor.value).toBe('class A {}')
    controller.dispose()
  })

  it('flushes edits made while reading before replacing the editor', async () => {
    const { controller, state, backend, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'
    const pendingRead = deferred<string>()
    backend.readProblemFile.mockReturnValue(pendingRead.promise)

    const opening = controller.openFile(fileB)
    await Promise.resolve()
    await Promise.resolve()
    controller.onEditorChange('class A { int changed = 1; }')
    pendingRead.resolve('class B {}')
    await opening

    expect(backend.saveProblemFile).toHaveBeenCalledWith(
      '/repo',
      fileA.path,
      'class A { int changed = 1; }',
    )
    expect(state.selectedPath).toBe(fileB.path)
    expect(editor.value).toBe('class B {}')
    controller.dispose()
  })

  it('keeps the current file and reports a read failure without a busy flash', async () => {
    const { controller, state, backend, hooks, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'
    backend.readProblemFile.mockRejectedValue(new Error('disk read failed'))

    await controller.openFile(fileB)

    expect(state.selectedPath).toBe(fileA.path)
    expect(editor.value).toBe('class A {}')
    expect(state.busy).toBe(false)
    expect(hooks.renderBusyControls).not.toHaveBeenCalled()
    expect(hooks.setMessage).toHaveBeenCalledWith(
      'Could not open Q20ValidParentheses.java: disk read failed',
      'error',
    )
    controller.dispose()
  })

  it('does not reopen a tab that was closed while its source was pending', async () => {
    const { controller, state, backend, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }, { id: 2, ...fileB }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'
    const pendingRead = deferred<string>()
    backend.readProblemFile.mockReturnValue(pendingRead.promise)

    const opening = controller.openFile(fileB)
    await Promise.resolve()
    await Promise.resolve()
    controller.removeOpenTab(2)
    pendingRead.resolve('class B {}')
    await opening

    expect(state.selectedPath).toBe(fileA.path)
    expect(state.activeTabId).toBe(1)
    expect(state.openTabs).toEqual([{ id: 1, ...fileA }])
    controller.dispose()
  })

  it('flushes edits before navigation and keeps the current file after a failed save', async () => {
    const { controller, state, backend, hooks } = createHarness({
      selectedPath: fileA.path,
      selectedSource: 'class A { int value = 1; }',
      savedSource: 'class A {}',
      dirty: true,
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
    })
    backend.saveProblemFile.mockRejectedValue(new Error('disk full'))

    controller.onEditorChange(state.selectedSource)
    await controller.openFile(fileB)

    expect(backend.saveProblemFile).toHaveBeenCalledWith('/repo', fileA.path, state.selectedSource)
    expect(backend.readProblemFile).not.toHaveBeenCalled()
    expect(state.selectedPath).toBe(fileA.path)
    expect(state.activeTabId).toBe(1)
    expect(state.saveError).toBe('disk full')
    expect(hooks.setMessage).toHaveBeenCalledWith('Could not save the file: disk full', 'error')
    expect(state.busy).toBe(false)
    controller.dispose()
  })

  it('rejects a stale open response after the repository generation changes', async () => {
    let releaseRead: ((source: string) => void) | undefined
    const { controller, state, backend, setGeneration } = createHarness()
    backend.readProblemFile.mockImplementation(() => new Promise<string>((resolve) => {
      releaseRead = resolve
    }))

    const opening = controller.openFile(fileA)
    await Promise.resolve()
    setGeneration(1)
    state.repoPath = '/other-repo'
    releaseRead?.('stale source')
    await opening

    expect(state.openTabs).toEqual([])
    expect(state.selectedPath).toBeNull()
    expect(state.busy).toBe(false)
    controller.dispose()
  })

  it('closes the active tab and opens the nearest replacement after flushing', async () => {
    const { controller, state, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }, { id: 2, ...fileB }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = 'class A {}'

    await controller.closeOpenTab(1)

    expect(state.openTabs).toEqual([{ id: 2, ...fileB }])
    expect(state.activeTabId).toBe(2)
    expect(state.selectedPath).toBe(fileB.path)
    expect(editor.value).toBe('class B {}')
    expect(state.busy).toBe(false)
    controller.dispose()
  })

  it('keeps local edits when an external reload arrives with a clean snapshot race', async () => {
    const { controller, state, backend, hooks, editor } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A { int local = 1; }',
      savedSource: 'class A {}',
      dirty: true,
    })
    editor.value = state.selectedSource
    backend.readProblemFile.mockResolvedValue('class A { int external = 2; }')

    await controller.reloadOpenFileFromDisk(fileA.path)

    expect(editor.value).toBe(state.selectedSource)
    expect(state.selectedSource).toBe('class A { int local = 1; }')
    expect(state.savedSource).toBe('class A {}')
    expect(hooks.setMessage).toHaveBeenCalledWith(
      'Q1TwoSum.java changed on disk. Your unsaved edits were kept.',
      'info',
    )
    expect(hooks.markGitStale).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('adopts a clean external edit while preserving the editor cursor operation', async () => {
    const { controller, state, backend, editor, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    editor.value = state.selectedSource
    backend.readProblemFile.mockResolvedValue('class A { int external = 2; }')

    await controller.reloadOpenFileFromDisk(fileA.path)

    expect(state.selectedSource).toBe('class A { int external = 2; }')
    expect(state.savedSource).toBe(state.selectedSource)
    expect(state.dirty).toBe(false)
    expect(editor.reloadExternalValue).toHaveBeenCalledWith('class A { int external = 2; }')
    expect(hooks.setSavedSource).toHaveBeenCalledWith('class A { int external = 2; }')
    expect(hooks.markGitStale).toHaveBeenCalledOnce()
    expect(hooks.scheduleLiveDiagnostics).toHaveBeenCalledOnce()
    controller.dispose()
  })

  it('keeps a running test run on edit and suppresses autosave during Git discard', async () => {
    const { controller, state, backend, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
      testRun: {
        id: 1,
        status: 'running',
        phase: 'running',
        startedAt: 0,
        tests: [],
        stdout: '',
        stderr: '',
        activeTest: null,
        error: null,
        testMethod: null,
        stopRequested: false,
      },
      busy: true,
    })

    controller.beginGitDiscard()
    controller.onEditorChange('class A { int changed = 1; }')
    await controller.flushPendingSave()

    expect(state.testRun?.status).toBe('running')
    expect(state.busy).toBe(true)
    expect(backend.saveProblemFile).not.toHaveBeenCalled()

    controller.endGitDiscard()
    controller.onEditorChange('class A { int changed = 2; }')
    await controller.flushPendingSave()
    expect(backend.saveProblemFile).toHaveBeenCalledWith(
      '/repo',
      fileA.path,
      'class A { int changed = 2; }',
    )
    controller.dispose()
  })

  it('leaves the issues to the editor, which moves them with the code while the user types', () => {
    const { controller, editor, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })

    controller.onEditorChange('class A { }')

    expect(editor.setIssues).not.toHaveBeenCalled()
    expect(hooks.scheduleLiveDiagnostics).toHaveBeenCalledOnce()
    controller.dispose()
  })

  it('keeps edits unsaved while autosave is held and saves them after release', async () => {
    vi.useFakeTimers()
    const { controller, state, backend } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })

    controller.setAutosaveHeld(true)
    controller.onEditorChange('class A { int held; }')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(backend.saveProblemFile).not.toHaveBeenCalled()
    expect(state.dirty).toBe(true)
    expect(controller.hasPendingChanges).toBe(true)

    controller.setAutosaveHeld(false)
    await vi.advanceTimersByTimeAsync(500)
    expect(backend.saveProblemFile).toHaveBeenCalledTimes(1)
    expect(backend.saveProblemFile).toHaveBeenCalledWith('/repo', fileA.path, 'class A { int held; }')
    expect(state.dirty).toBe(false)
    controller.dispose()
  })

  it('writes an explicit flush immediately while autosave is held', async () => {
    vi.useFakeTimers()
    const { controller, state, backend } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })

    controller.setAutosaveHeld(true)
    controller.onEditorChange('class A { int flushed; }')
    await expect(controller.flushPendingSave()).resolves.toBe(true)
    expect(backend.saveProblemFile).toHaveBeenCalledWith('/repo', fileA.path, 'class A { int flushed; }')
    expect(state.dirty).toBe(false)

    controller.setAutosaveHeld(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(backend.saveProblemFile).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('does not save on release when no edit was made while held', async () => {
    vi.useFakeTimers()
    const { controller, backend } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })

    controller.setAutosaveHeld(true)
    controller.setAutosaveHeld(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(backend.saveProblemFile).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('does not save a name that is still being typed', async () => {
    vi.useFakeTimers()
    const { controller, state, backend, editor, hooks } = createHarness({ files: [fileA] })
    await controller.openFile(fileA)
    controller.onEditorChange('class A { int edited; }')
    editor.isRenaming.mockReturnValue(true)
    hooks.scheduleLiveDiagnostics.mockClear()
    controller.onEditorChange('class A { int ; }')
    expect(state).toMatchObject({ selectedSource: 'class A { int ; }', dirty: true })
    expect(hooks.scheduleLiveDiagnostics).toHaveBeenCalledOnce()

    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.saveProblemFile.mock.calls).toEqual([['/repo', fileA.path, 'class A { int edited; }']])
    expect(state.dirty).toBe(true)

    editor.isRenaming.mockReturnValue(false)
    controller.scheduleAutosave()
    await vi.advanceTimersByTimeAsync(500)
    expect(backend.saveProblemFile).toHaveBeenCalledTimes(2)
    expect(backend.saveProblemFile).toHaveBeenLastCalledWith('/repo', fileA.path, 'class A { int ; }')
    controller.dispose()
  })

  it.each<[string, (controller: DocumentController) => Promise<unknown>]>([
    ['saving', (controller) => controller.saveCurrentFile()],
    ['closing the app', (controller) => controller.prepareToClose()],
    ['closing the tab', (controller) => controller.closeOpenTab(1)],
    ['opening another file', (controller) => controller.openFile(fileB)],
  ])('finishes a name that is being typed before %s, and saves once', async (_what, leave) => {
    vi.useFakeTimers()
    const { controller, backend, editor } = createHarness({ files: [fileA, fileB] })
    await controller.openFile(fileA)
    let isRenaming = true
    editor.isRenaming.mockImplementation(() => isRenaming)
    editor.finishRename.mockImplementation(() => {
      if (!isRenaming) return
      isRenaming = false
      controller.onEditorChange('class A { int finished; }')
    })
    controller.onEditorChange('class A { int ; }')

    await leave(controller)
    await vi.advanceTimersByTimeAsync(5000)
    expect(backend.saveProblemFile.mock.calls).toEqual([['/repo', fileA.path, 'class A { int finished; }']])
    controller.dispose()
  })

  it('shows a saved flash after a successful write and clears it on disposal', async () => {
    vi.useFakeTimers()
    const { controller, state, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })

    controller.onEditorChange('class A { int changed = 1; }')
    await controller.flushPendingSave()

    expect(state.savedSource).toBe('class A { int changed = 1; }')
    expect(state.dirty).toBe(false)
    expect(controller.savedFlash).toBe(true)
    expect(controller.saveWriteInFlight).toBe(false)
    await vi.advanceTimersByTimeAsync(1500)
    expect(controller.savedFlash).toBe(false)
    expect(hooks.renderFileHeading).toHaveBeenCalled()

    controller.dispose()
    expect(controller.hasPendingChanges).toBe(false)
  })

  it('ignores a save that settles after disposal', async () => {
    let resolveSave: (() => void) | undefined
    const { controller, state, backend, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    backend.saveProblemFile.mockImplementation(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))

    controller.onEditorChange('class A { int changed = 1; }')
    const flushing = controller.flushPendingSave()
    await Promise.resolve()
    controller.dispose()
    resolveSave?.()
    await flushing

    expect(state.savedSource).toBe('class A {}')
    expect(state.dirty).toBe(true)
    expect(state.saveError).toBeNull()
    expect(hooks.markGitStale).not.toHaveBeenCalled()
  })

  it('does not apply a save result after the repository generation changes', async () => {
    let resolveSave: (() => void) | undefined
    const { controller, state, backend, hooks, setGeneration } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    backend.saveProblemFile.mockImplementation(() => new Promise<void>((resolve) => {
      resolveSave = resolve
    }))

    controller.onEditorChange('class A { int changed = 3; }')
    const flushing = controller.flushPendingSave()
    await Promise.resolve()
    setGeneration(1)
    // Simulate leaving and returning to the same repository path while the
    // native write from the previous generation is still settling.
    resolveSave?.()
    await flushing

    expect(state.savedSource).toBe('class A {}')
    expect(state.dirty).toBe(true)
    expect(hooks.markGitStale).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('ignores a rejected save that settles after disposal', async () => {
    let rejectSave: ((error: unknown) => void) | undefined
    const { controller, state, backend, hooks } = createHarness({
      openTabs: [{ id: 1, ...fileA }],
      activeTabId: 1,
      selectedPath: fileA.path,
      selectedSource: 'class A {}',
      savedSource: 'class A {}',
    })
    backend.saveProblemFile.mockImplementation(() => new Promise<void>((_resolve, reject) => {
      rejectSave = reject
    }))

    controller.onEditorChange('class A { int changed = 2; }')
    const flushing = controller.flushPendingSave()
    await Promise.resolve()
    controller.dispose()
    rejectSave?.(new Error('late disk failure'))
    await expect(flushing).resolves.toBe(false)

    expect(state.saveError).toBeNull()
    expect(hooks.setMessage).not.toHaveBeenCalledWith(
      'Could not save the file: late disk failure',
      'error',
    )
  })
})

describe('DocumentController closed-file rewrites', () => {
  /** Files on a fake disk that reads return and saves change. */
  function diskHarness(): ReturnType<typeof createHarness> & { disk: Map<string, string> } {
    const harness = createHarness()
    const disk = new Map([[fileA.path, 'class A {}'], [fileB.path, 'class B {}']])
    harness.backend.readProblemFile.mockImplementation(async (_repoPath, path) => {
      const source = disk.get(path)
      if (source === undefined) throw new Error('missing')
      return source
    })
    harness.backend.saveProblemFile.mockImplementation(async (_repoPath, path, source) => {
      disk.set(path, source)
    })
    return { ...harness, disk }
  }

  const addField = (source: string): string => source.replace('{}', '{ int added; }')

  it('rewrites a file that is not open on disk and leaves the editor alone', async () => {
    const { controller, editor, hooks, disk } = diskHarness()
    await controller.openFile(fileA)
    hooks.markGitStale.mockClear()

    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, addField)).resolves.toBe('written')

    expect(disk.get(fileB.path)).toBe('class B { int added; }')
    expect(editor.value).toBe('class A {}')
    expect(hooks.markGitStale).toHaveBeenCalledOnce()
    controller.dispose()
  })

  it('refuses the open file, a changed repository, and a file that is gone', async () => {
    const { controller, backend, disk, setGeneration } = diskHarness()
    await controller.openFile(fileA)
    backend.readProblemFile.mockClear()

    await expect(controller.rewriteClosedFile('/repo', fileA.path, 0, addField)).resolves.toBe('open')
    await expect(controller.rewriteClosedFile('/repo', 'src/main/java/easy/Q3Gone.java', 0, addField))
      .resolves.toBe('missing')
    expect(backend.readProblemFile).not.toHaveBeenCalled()

    disk.delete(fileB.path)
    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, addField)).resolves.toBe('missing')

    setGeneration(1)
    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, addField)).resolves.toBe('stale')
    expect(backend.saveProblemFile).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('saves nothing when the edit leaves the file alone', async () => {
    const { controller, backend } = diskHarness()
    await controller.openFile(fileA)

    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, () => null)).resolves.toBe('unchanged')

    expect(backend.saveProblemFile).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('rejects when the save fails', async () => {
    const { controller, backend } = diskHarness()
    await controller.openFile(fileA)
    backend.saveProblemFile.mockRejectedValueOnce(new Error('disk full'))

    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, addField)).rejects.toThrow('disk full')
    controller.dispose()
  })

  it('opens a file being rewritten only once the rewrite is saved', async () => {
    const { controller, backend, editor, state, disk } = diskHarness()
    await controller.openFile(fileA)
    const save = deferred<void>()
    backend.saveProblemFile.mockImplementationOnce(async (_repoPath, path, source) => {
      await save.promise
      disk.set(path, source)
    })

    const rewriting = controller.rewriteClosedFile('/repo', fileB.path, 0, addField)
    const opening = controller.openFile(fileB)
    await new Promise((resolve) => setTimeout(resolve))
    expect(state.selectedPath).toBe(fileA.path)

    save.resolve()
    await expect(rewriting).resolves.toBe('written')
    await opening
    expect(state.selectedPath).toBe(fileB.path)
    expect(editor.value).toBe('class B { int added; }')
    controller.dispose()
  })

  it('reads again when a rewrite starts while the file is being opened', async () => {
    const { controller, backend, editor, disk } = diskHarness()
    await controller.openFile(fileA)
    const firstRead = deferred<string>()
    backend.readProblemFile.mockImplementationOnce(() => firstRead.promise)

    const opening = controller.openFile(fileB)
    await new Promise((resolve) => setTimeout(resolve))
    await expect(controller.rewriteClosedFile('/repo', fileB.path, 0, addField)).resolves.toBe('written')
    firstRead.resolve('class B {}')
    await opening

    expect(disk.get(fileB.path)).toBe('class B { int added; }')
    expect(editor.value).toBe('class B { int added; }')
    controller.dispose()
  })

  it('reports each document it loads into the editor', async () => {
    const { controller, hooks, disk } = diskHarness()
    await controller.openFile(fileA)
    expect(hooks.documentLoaded).toHaveBeenCalledOnce()

    disk.set(fileA.path, 'class A { int external; }')
    await controller.reloadOpenFileFromDisk(fileA.path)
    expect(hooks.documentLoaded).toHaveBeenCalledTimes(2)
    controller.dispose()
  })
})
