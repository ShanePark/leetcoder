import { afterEach, beforeEach, vi } from 'vitest'

import type { FileOperationsControllerHooks } from '../../../src/app/file-operations-controller'
import type {
  ProblemFileEntry,
  ProjectSearchMatch,
  PsLibraryMetadata,
} from '../../../src/backend'
import type { WorkspaceShortcutId } from '../../../src/shortcuts'
import type { ProgressOverlayState } from '../../../src/app/progress-overlay'

const testMocks = vi.hoisted(() => ({
  editorInstances: [] as Array<{
    source: string
    emitChange: (source: string) => void
    triggerProjectSearch: () => void
    triggerWorkspaceShortcut: (id: WorkspaceShortcutId) => void
    moveCursor: (testMethod: string | null) => void
    refuseRefactoring: (message: string) => void
    applyAiTests: (statements: readonly string[]) => unknown
    /** The waiting AI request's lock as last shown, or null when none is. */
    aiPending: { kind: string; status: { label: string; detail: string | null; step: number } } | null
    focus: () => void
    metadataUpdates: Array<PsLibraryMetadata | null>
    revealedLocations: Array<{ line: number; column?: number | null }>
  }>,
  fileViewCallbacks: [] as Array<{
    onFileSelect: (file: ProblemFileEntry) => void
  }>,
  filenameMatchedPaths: [] as string[],
  testRunControllers: [] as Array<{
    runCurrentTest: ReturnType<typeof vi.fn>
    rerunLastTest: ReturnType<typeof vi.fn>
    rerunTestMethod: string | null
    stopCurrentRun: ReturnType<typeof vi.fn>
  }>,
  /** What the mocked editor reports as the @Test method at the cursor. */
  testMethodAtCursor: null as string | null,
  contentSearchControllers: [] as Array<{
    update: ReturnType<typeof vi.fn>
    reset: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    options: {
      canNavigate: (match: ProjectSearchMatch) => boolean
      onNavigate: (match: ProjectSearchMatch, query: string) => Promise<void>
    }
  }>,
  paneLayouts: [] as Array<{
    sidebarCollapsed: boolean
    setSidebarCollapsed: ReturnType<typeof vi.fn>
  }>,
  overlayOptions: [] as Array<{ llmSettings?: { activate: () => void } }>,
  fileOperationsHooks: [] as FileOperationsControllerHooks[],
  settingsSections: [] as Array<string | undefined>,
  /** Every progress popup update, with null for removal. */
  progressOverlays: [] as Array<ProgressOverlayState | null>,
  /** Every AI lock shown in the editor, as `kind: label`, with null for removal. */
  aiPendingUpdates: [] as Array<string | null>,
  toasts: [] as Array<{
    message: string
    tone: string
    actions: ReadonlyArray<{ label: string; run: () => Promise<void> | void }>
    dismiss: ReturnType<typeof vi.fn>
  }>,
}))

export { testMocks }

vi.mock('../../../src/editor', async () => {
  // The real stub and validation code runs against the fake document, so tests
  // see the same accept and reject decisions as the editor.
  const {
    findAiCaseTestSlot,
    listJavaMethodHeaders,
    planAiCaseTestInsertion,
    planAiTestInsertion,
  } = await import('../../../src/editor/ai-tests')
  const { findBareJavaTest } = await import('../../../src/editor/test-markers')

  class FakeJavaEditor {
    readonly view = { state: {} }
    source = ''
    aiPending: { kind: string; status: { label: string; detail: string | null; step: number } } | null = null
    readonly revealedLocations: Array<{ line: number; column?: number | null }> = []
    readonly metadataUpdates: Array<PsLibraryMetadata | null> = []
    private readonly callbacks: {
      onChange?: (source: string) => void
      onSearchProject?: () => void
      onWorkspaceShortcut?: (id: WorkspaceShortcutId) => void
      onCursorChange?: () => void
      onRefactorError?: (message: string) => void
    }

    constructor(_parent: HTMLElement, callbacks: {
      onChange?: (source: string) => void
      onSearchProject?: () => void
      onWorkspaceShortcut?: (id: WorkspaceShortcutId) => void
      onCursorChange?: () => void
      onRefactorError?: (message: string) => void
    }) {
      this.callbacks = callbacks
      testMocks.editorInstances.push(this)
    }

    // Loading a document drops any lock, as in the editor.
    setValue(source: string): void {
      this.source = source
      this.aiPending = null
    }

    reloadExternalValue(source: string): void {
      this.source = source
      this.aiPending = null
    }

    showAiPending(kind: string, status: { label: string; detail: string | null; step: number }): void {
      this.aiPending = { kind, status }
      testMocks.aiPendingUpdates.push(`${kind}: ${status.label}`)
    }

    clearAiPending(): void {
      if (this.aiPending === null) return
      this.aiPending = null
      testMocks.aiPendingUpdates.push(null)
    }

    replaceValue(source: string): void {
      this.source = source
      this.callbacks.onChange?.(source)
    }

    aiTestStub(): string {
      return findBareJavaTest(this.source).status
    }

    aiCaseTestAvailable(): boolean {
      return findAiCaseTestSlot(this.source) !== null
    }

    aiTestContext(): { stub: string; methodHeaders: string[]; canAddCase: boolean } {
      return {
        stub: findBareJavaTest(this.source).status,
        methodHeaders: listJavaMethodHeaders(this.source),
        canAddCase: findAiCaseTestSlot(this.source) !== null,
      }
    }

    applyAiTests(statements: readonly string[]): ReturnType<typeof planAiTestInsertion> {
      const plan = planAiTestInsertion(this.source, statements)
      if (plan.ok) {
        this.aiPending = null
        this.emitChange(`${this.source.slice(0, plan.from)}${plan.insert}${this.source.slice(plan.to)}`)
      }
      return plan
    }

    applyAiCaseTest(statements: readonly string[]): ReturnType<typeof planAiCaseTestInsertion> {
      const plan = planAiCaseTestInsertion(this.source, statements)
      if (plan.ok) {
        this.aiPending = null
        this.emitChange(`${this.source.slice(0, plan.from)}${plan.insert}${this.source.slice(plan.to)}`)
      }
      return plan
    }

    fillAiTestsInSource(kind: string, source: string, statements: readonly string[]): {
      result: ReturnType<typeof planAiTestInsertion> | ReturnType<typeof planAiCaseTestInsertion>
      source: string | null
    } {
      const result = kind === 'case' ? planAiCaseTestInsertion(source, statements) : planAiTestInsertion(source, statements)
      return {
        result,
        source: result.ok ? `${source.slice(0, result.from)}${result.insert}${source.slice(result.to)}` : null,
      }
    }

    focus(): void {}

    setIssues(_issues: readonly unknown[], _options?: { reveal?: boolean }): void {}

    isRenaming(): boolean {
      return false
    }

    finishRename(): void {}

    setPsLibraryMetadata(metadata: PsLibraryMetadata | null): void {
      this.metadataUpdates.push(metadata)
    }

    revealLine(line: number, column?: number | null): void {
      this.revealedLocations.push({ line, column })
    }

    destroy(): void {}

    emitChange(source: string): void {
      this.source = source
      this.callbacks.onChange?.(source)
    }

    triggerProjectSearch(): void {
      this.callbacks.onSearchProject?.()
    }

    triggerWorkspaceShortcut(id: WorkspaceShortcutId): void {
      this.callbacks.onWorkspaceShortcut?.(id)
    }

    refuseRefactoring(message: string): void {
      this.callbacks.onRefactorError?.(message)
    }

    moveCursor(testMethod: string | null): void {
      testMocks.testMethodAtCursor = testMethod
      this.callbacks.onCursorChange?.()
    }
  }

  return {
    JavaEditor: FakeJavaEditor,
    findJavaTestMethodAt: () => testMocks.testMethodAtCursor,
    isShortcutHelpAltShortcut: () => false,
  }
})

vi.mock('../../../src/icons', () => ({
  iconFor: () => ({}),
}))

vi.mock('../../../src/app/project-search-controller', () => ({
  ProjectContentSearchController: class {
    readonly options: {
      canNavigate: (match: ProjectSearchMatch) => boolean
      onNavigate: (match: ProjectSearchMatch, query: string) => Promise<void>
    }
    readonly update = vi.fn()
    readonly reset = vi.fn()
    readonly dispose = vi.fn()

    constructor(options: unknown) {
      this.options = options as typeof this.options
      testMocks.contentSearchControllers.push(this)
    }
  },
}))

vi.mock('../../../src/update-progress', () => ({
  createUpdateStatusView: () => ({
    setPhase: vi.fn(),
    update: vi.fn(),
    showFailed: vi.fn(),
    dispose: vi.fn(),
  }),
  listenForUpdateProgress: vi.fn(async () => () => {}),
  updateActionPresentation: () => null,
}))

vi.mock('../../../src/live-diagnostics', () => ({
  LiveDiagnosticsScheduler: class {
    schedule(_snapshot: unknown): void {}
    cancel(): void {}
    setBlocked(_blocked: boolean): void {}
    dispose(): void {}
  },
}))

vi.mock('../../../src/app/shell-view', () => ({
  renderShellView: vi.fn(),
}))

// The fake document has no selector support, so the popup only records its states.
vi.mock('../../../src/app/progress-overlay', () => ({
  syncProgressOverlay: vi.fn((_root: unknown, state: ProgressOverlayState | null) => {
    testMocks.progressOverlays.push(state)
  }),
  clearProgressOverlay: vi.fn(),
}))

vi.mock('../../../src/app/files-view', () => ({
  FILE_GROUPS: [
    { key: 'easy', label: 'Easy' },
    { key: 'medium', label: 'Medium' },
    { key: 'xhard', label: 'Hard' },
  ],
  OTHER_GROUP: { key: 'other', label: 'Other' },
  renderFilesView: vi.fn((_elements: unknown, model: {
    projectValid: boolean
    files: ProblemFileEntry[]
    fileSearch: string
  }, callbacks: {
    onFileSelect: (file: ProblemFileEntry) => void
  }) => {
    const query = model.fileSearch.trim().toLocaleLowerCase()
    testMocks.filenameMatchedPaths = model.projectValid
      ? model.files.filter((entry) => !query || entry.name.toLocaleLowerCase().includes(query))
        .map((entry) => entry.path)
      : []
    testMocks.fileViewCallbacks.push(callbacks)
  }),
  getFilenameMatchedPaths: vi.fn(() => testMocks.filenameMatchedPaths),
}))

vi.mock('../../../src/app/daily-view', () => ({
  createDailyProblemView: vi.fn(() => vi.fn()),
}))

vi.mock('../../../src/app/dialogs-view', () => ({
  renderDeleteFileDialog: vi.fn(),
  renderDiscardGitDialog: vi.fn(),
  renderFileContextMenu: vi.fn(),
  renderGitContextMenu: vi.fn(),
}))

vi.mock('../../../src/app/git-view', () => ({
  renderGitPanel: vi.fn(),
  updateGitCommitControls: vi.fn(),
}))

vi.mock('../../../src/app/results-view', () => ({
  renderTestResults: vi.fn(() => ({ selectedTestKey: null })),
}))

vi.mock('../../../src/app/tabs-view', () => ({
  createFileTabsView: vi.fn(() => ({
    render: vi.fn(),
    update: vi.fn(),
    dispose: vi.fn(),
  })),
  renderFileHeading: vi.fn(),
}))

vi.mock('../../../src/app/pane-layout', () => ({
  createPaneLayoutController: vi.fn(() => {
    const layout = {
      sidebarCollapsed: false,
      setSidebarCollapsed: vi.fn((collapsed: boolean) => {
        layout.sidebarCollapsed = collapsed
      }),
      apply: vi.fn(),
      applyGitFileListWidth: vi.fn(),
      applyTestListWidth: vi.fn(),
      destroy: vi.fn(),
    }
    testMocks.paneLayouts.push(layout)
    return layout
  }),
}))

vi.mock('../../../src/app/toast-controller', () => ({
  ToastController: class {
    show(
      message: string,
      tone: string,
      actions: ReadonlyArray<{ label: string; run: () => Promise<void> | void }> = [],
    ): { dismiss: ReturnType<typeof vi.fn>; isVisible: () => boolean } {
      const dismiss = vi.fn()
      testMocks.toasts.push({ message, tone, actions, dismiss })
      return { dismiss, isVisible: () => true }
    }
    dispose(): void {}
  },
}))

vi.mock('../../../src/app/overlay-controller', () => ({
  OverlayController: class {
    constructor(options: { llmSettings?: { activate: () => void } }) {
      testMocks.overlayOptions.push(options)
    }
    render(): void {}
    setUpdatePhase(_phase: string): void {}
    openSettingsDialog(section?: string): void {
      testMocks.settingsSections.push(section)
    }
    closeAppMenu(_restoreFocus?: boolean): void {}
    handleEscape(_event: KeyboardEvent): boolean { return false }
    handleOutsidePointerDown(_event: PointerEvent): void {}
    dispose(): void {}
  },
}))

vi.mock('../../../src/app/test-run-controller', () => ({
  TestRunController: class {
    resultSource: null = null
    runCurrentTest = vi.fn((_testMethod?: string): Promise<void> => Promise.resolve())
    rerunLastTest = vi.fn((): Promise<void> => Promise.resolve())
    rerunTestMethod: string | null = null
    stopCurrentRun = vi.fn()

    constructor(_options: unknown) {
      testMocks.testRunControllers.push(this)
    }
    resetTestState(): void {}
    selectTestResult(_key: string, _focus: boolean): void {}
    acceptRenderedSelection(_key: string | null): void {}
    isResultSourceCurrent(_source: unknown): boolean { return false }
    dispose(): void {}
  },
}))

vi.mock('../../../src/app/file-operations-controller', () => ({
  FileOperationsController: class {
    constructor(hooks: FileOperationsControllerHooks) {
      testMocks.fileOperationsHooks.push(hooks)
    }
    createFileForToday(): Promise<void> { return Promise.resolve() }
    deleteFile(_file: ProblemFileEntry): Promise<void> { return Promise.resolve() }
    duplicateFile(_file: ProblemFileEntry): Promise<void> { return Promise.resolve() }
    renameFile(_file: ProblemFileEntry, _name: string): Promise<void> { return Promise.resolve() }
    discardGitChanges(_file: unknown): Promise<void> { return Promise.resolve() }
    showGitFileInManager(_path: string): Promise<void> { return Promise.resolve() }
    dispose(): void {}
  },
}))

vi.mock('../../../src/app/git-controller', () => ({
  createGitState: () => ({
    branch: null,
    files: [],
    unpushedCommitCount: 0,
    selectedPaths: [],
    rowSelectedPaths: [],
    rowSelectionAnchor: null,
    activePath: null,
    diffByPath: {},
    fallbackDiff: '',
    loading: false,
    diffLoading: false,
    busy: false,
    error: null,
    commitMessage: '',
    commitMessageEdited: false,
    loadedRepoPath: null,
    stale: false,
  }),
  GitController: class {
    progressLabel: string | null = null

    constructor(_backend: unknown, _options: unknown, _state: unknown) {}
    clearScheduledRefresh(): void {}
    selectAllFiles(): void {}
    selectNoFiles(): void {}
    selectAllForShortcutCommit(): boolean { return false }
    toggleFile(_path: string, _selected: boolean): void {}
    setActiveFile(_path: string): void {}
    selectRow(_path: string, _modifiers?: unknown): void {}
    selectRowForContextMenu(_path: string): void {}
    commitSelectedFiles(_push: boolean): Promise<void> { return Promise.resolve() }
    markStale(): void {}
    reset(): void {}
    refreshStatus(_allowBusy?: boolean): Promise<void> { return Promise.resolve() }
    handleVisibilityReturn(): void {}
    scheduleRefreshIfNeeded(): void {}
    dispose(): void {}
  },
}))

beforeEach(() => {
  testMocks.editorInstances.length = 0
  testMocks.fileViewCallbacks.length = 0
  testMocks.filenameMatchedPaths = []
  testMocks.testRunControllers.length = 0
  testMocks.testMethodAtCursor = null
  testMocks.contentSearchControllers.length = 0
  testMocks.paneLayouts.length = 0
  testMocks.overlayOptions.length = 0
  testMocks.fileOperationsHooks.length = 0
  testMocks.settingsSections.length = 0
  testMocks.progressOverlays.length = 0
  testMocks.aiPendingUpdates.length = 0
  testMocks.toasts.length = 0
})

afterEach(() => {
  vi.clearAllMocks()
})
