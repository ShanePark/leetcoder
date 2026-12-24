import { invoke as tauriInvoke } from '@tauri-apps/api/core'

import {
  createBackendClient,
  errorMessage,
  type BackendClient,
  type ProblemFileEntry,
  type PsLibraryMetadata,
} from './backend'
import {
  findJavaTestMethodAt,
  JavaEditor,
  isShortcutHelpAltShortcut,
} from './editor'
import { iconFor } from './icons'
import { createProblemWithRetry } from './problem-generator'
import {
  isFileSearchShortcut,
  isGitClearRowSelectionShortcut,
  isGitSelectAllRowsShortcut,
  isProjectSearchShortcut,
  isSettingsShortcut,
  isShortcutHelpCtrlShortcut,
  advertisedModifierKey,
  isAdvertisedModifierPress,
  runShortcutAction,
  shortcutHints,
  shortcutLabel,
  workspaceShortcutAction,
  type WorkspaceShortcutId,
} from './shortcuts'
import {
  createUpdateController,
  UPDATE_CHECK_INTERVAL_MS,
  type UpdateController,
  type UpdatePhase,
} from './update-controller'
import {
  createUpdateStatusView,
  listenForUpdateProgress,
  updateActionPresentation,
  type UpdateStatusView,
} from './update-progress'
import { clearGitProgressOverlay } from './app/git-progress'
import { LiveDiagnosticsController } from './app/live-diagnostics-controller'

import {
  isCloseAllTabsShortcut,
  isCloseTabShortcut,
} from './app/navigation'
import { createGitState, GitController } from './app/git-controller'
import { GitCommitDialog } from './app/git-commit-dialog'
import { createPaneLayoutController, type PaneLayoutController } from './app/pane-layout'
import { ProblemSelectionController } from './app/problem-selection-controller'
import { DocumentController } from './app/document-controller'
import { FileOperationsController } from './app/file-operations-controller'
import { EditorMenuController } from './app/editor-menu-controller'
import { FileDialogController } from './app/file-dialog-controller'
import { AiCaseDialog } from './app/ai-case-dialog'
import { AiReviewModelDialog } from './app/ai-review-model-dialog'
import { sourceBasename } from './app/path-helpers'
import { RepositoryController } from './app/repository-controller'
import { RepositoryAccessController } from './app/repository-access-controller'
import { ProjectContentSearchController } from './app/project-search-controller'
import { PsLibraryController } from './app/ps-library-controller'
import { JavaTypeMembersController } from './app/java-type-members-controller'
import { FileExplorerController } from './app/file-explorer-controller'
import { BOTTOM_PANEL_TABS, ShellControlsView, SIDEBAR_TABS } from './app/shell-controls-view'
import {
  createFileTabsView,
  renderFileHeading as renderFileHeadingView,
  type FileTabsView,
  type FileTabsViewModel,
} from './app/tabs-view'
import { TestRunController } from './app/test-run-controller'
import { ToastController } from './app/toast-controller'
import { LlmSettingsController, readLlmResponseLanguage } from './app/llm-settings-controller'
import { readPreferredTestProvider, readTestModelIds } from './app/ai-providers'
import {
  aiButtonMode,
  aiFillMayTakeFocus,
  aiReviewTestRunSelection,
  createAiController,
  openFileProblemLoaded,
  psSignatures,
  type AiController,
  type StoredAiReview,
} from './app/ai-controller'
import { renderAiReviewPanel } from './app/ai-review-view'
import { AiReviewStreamView } from './app/ai-review-stream-view'
import { AiUsageMeter, aiMeterState } from './app/ai-usage-meter'
import { AiFollowUpView } from './app/ai-follow-up-view'
import { AiEditDiffDialog } from './app/ai-edit-diff-dialog'
import type { AiReviewFollowUp } from './app/ai-follow-up'
import { OverlayController } from './app/overlay-controller'
import {
  renderGitPanel as renderGitPanelView,
} from './app/git-view'
import { findTodayProblemFile } from './app/file-helpers'
import {
  DEFAULT_GIT_FILE_LIST_WIDTH,
  MAX_BOTTOM_PANEL_HEIGHT,
  MAX_SIDEBAR_WIDTH,
  MIN_BOTTOM_PANEL_HEIGHT,
  MIN_GIT_DIFF_WIDTH,
  MIN_GIT_FILE_LIST_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_TAB_KEY,
  isMacPlatform,
  readSidebarTab,
} from './app/layout'
import { renderShellView } from './app/shell-view'
import { renderTestResults } from './app/results-view'
import {
  createDailyProblemView,
  type DailyProblemViewRenderer,
} from './app/daily-view'
import type {
  AppOptions,
  AppState,
  BottomPanelTab,
  DirectoryPicker,
  OpenFileTab,
  SidebarTab,
} from './app/types'
const APP_VERSION = '0.1.0'
/** How long the advertised modifier must be held alone before keytips show. */
const KEYTIP_DELAY_MS = 350

/** The desktop application's single-window state and DOM orchestration. */
export class LeetcoderApp {
  private readonly root: HTMLElement
  private readonly backend: BackendClient
  private readonly storage: Storage | undefined
  private readonly requestClose: (() => Promise<void>) | undefined
  private readonly toastController: ToastController
  private readonly repositoryAccess: RepositoryAccessController
  private readonly overlay: OverlayController
  private updateController: UpdateController
  private readonly updateStatusView: UpdateStatusView
  private updateProgressListenerStop: (() => void) | null = null
  private updateCheckTimer: ReturnType<typeof setInterval> | null = null
  private updatePollingInstalled = false
  private updateWorkspaceLocked = false
  private readonly state: AppState = {
    repoPath: null,
    projectValid: false,
    files: [],
    openTabs: [],
    activeTabId: null,
    selectedPath: null,
    selectedSource: '',
    savedSource: '',
    selectedFqcn: null,
    dirty: false,
    dailyProblem: null,
    problemSelection: 'daily',
    dailyProblemDateKey: null,
    dailyRetryPending: false,
    dailyError: null,
    dailyLoading: false,
    testResult: null,
    testRun: null,
    liveDiagnosticsError: null,
    selectedTestKey: null,
    busy: false,
    fileSearch: '',
    saveError: null,
    bottomPanelTab: 'tests',
    contextMenu: null,
    gitContextMenu: null,
    git: createGitState(),
  }
  private editor: JavaEditor
  private readonly liveDiagnostics: LiveDiagnosticsController
  private readonly psLibraryController: PsLibraryController
  private psLibraryMetadata: PsLibraryMetadata | null = null
  private readonly aiController: AiController
  private readonly aiCaseDialog: AiCaseDialog
  private readonly aiReviewModelDialog: AiReviewModelDialog
  private readonly aiFollowUpView: AiFollowUpView
  private readonly aiEditDiffDialog: AiEditDiffDialog
  private readonly aiUsageMeter: AiUsageMeter
  private readonly aiReviewStreamView: AiReviewStreamView
  /** The last review only; a new one replaces it. */
  private aiReview: StoredAiReview | null = null
  /** Where the AI panel was scrolled when it was hidden, and for which content. */
  private reviewScroll: { content: object | null; top: number } | null = null
  private readonly llmSettings: LlmSettingsController
  private readonly javaTypeMembersController: JavaTypeMembersController
  private readonly dailyProblemView: DailyProblemViewRenderer
  private readonly problemSelectionController: ProblemSelectionController
  private readonly appListeners: Array<() => void> = []
  private destroyed = false
  private keytipTimer: ReturnType<typeof setTimeout> | null = null
  private sidebarTab: SidebarTab = 'problems'
  private readonly gitController: GitController
  private readonly gitCommitDialog: GitCommitDialog
  private readonly paneLayout: PaneLayoutController
  private readonly fileTabsView: FileTabsView
  private readonly testRunController: TestRunController
  private readonly documentController: DocumentController
  private readonly controlsView: ShellControlsView
  private readonly fileExplorer: FileExplorerController
  private readonly repository: RepositoryController
  private readonly fileDialogs: FileDialogController
  private readonly editorMenu: EditorMenuController
  private readonly fileOperationsController: FileOperationsController
  private readonly projectContentSearchController: ProjectContentSearchController
  private readonly handleGlobalKeydown = (event: KeyboardEvent): void => {
    if (this.gitCommitDialog.isOpen || this.aiEditDiffDialog.isOpen) return
    // A commit and push shows a blocking progress popup, so nothing behind it may run.
    if (this.gitController.commitPushInProgress) {
      event.preventDefault()
      return
    }
    const editorTarget = event.target instanceof Node && this.element('#editor').contains(event.target)
    const workspaceAction = workspaceShortcutAction(event, currentIsMacPlatform())
    if (workspaceAction) {
      // The editor stops propagation for the Alt forms it handles itself, so
      // whatever arrives here runs exactly once.
      event.preventDefault()
      this.runWorkspaceShortcut(workspaceAction)
      return
    }
    if (isProjectSearchShortcut(event, currentIsMacPlatform())) {
      event.preventDefault()
      this.focusFileSearch()
      return
    }
    if (isFileSearchShortcut(event, currentIsMacPlatform())) {
      event.preventDefault()
      this.focusFileSearch()
      return
    }
    if (isSettingsShortcut(event, currentIsMacPlatform())) {
      event.preventDefault()
      this.overlay.openSettingsDialog('appearance')
      return
    }
    if (isShortcutHelpAltShortcut(event) || isShortcutHelpCtrlShortcut(event, currentIsMacPlatform())) {
      // The keymap has to be reachable from anywhere, including the file
      // explorer and the run panel.
      event.preventDefault()
      this.overlay.openSettingsDialog('keymap')
      return
    }
    if (isCloseAllTabsShortcut(event, currentIsMacPlatform())) {
      // Handle this before the editor guard so the entire tab strip can close
      // while CodeMirror has focus, without allowing the native window to
      // consume the shortcut first.
      event.preventDefault()
      void this.closeAllOpenTabs()
      return
    }
    if (isCloseTabShortcut(event, currentIsMacPlatform())) {
      // Handle this before the editor guard so the active tab can be closed
      // even while CodeMirror has focus. An empty or busy tab strip is a safe
      // no-op inside closeOpenTab, but the native window must not close.
      event.preventDefault()
      if (this.state.activeTabId !== null) {
        void this.closeOpenTab(this.state.activeTabId)
      }
      return
    }
    // CodeMirror owns shortcuts while the editor has focus. Handling them
    // again on window would run/save the same document twice.
    const runAction = runShortcutAction(event)
    if (runAction) {
      if (editorTarget) {
        return
      }
      event.preventDefault()
      if (runAction === 'run-test') {
        void this.testRunController.rerunLastTest()
      } else {
        // Ctrl+Shift+R is still useful outside an @Test method. In that
        // context it runs the complete test class.
        void this.testRunController.runCurrentTest(findJavaTestMethodAt(this.editor.view.state) ?? undefined)
      }
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey || editorTarget) {
      return
    }
    if (event.key.toLowerCase() === 's') {
      event.preventDefault()
      void this.saveCurrentFile()
    }
  }

  /**
   * Keytips show once the advertised modifier has been held alone for a
   * moment, so chords and modifier-clicks never flash them. Any other key or
   * a pointer press hides them. The modifier's keyup never arrives when the
   * window loses focus mid-chord (Alt+Tab), so blur and any visibility change
   * hide them too. Keys and pointers are watched in the capture phase because
   * the editor stops propagation of the chords it handles.
   */
  private readonly handleKeytipKeydown = (event: KeyboardEvent): void => {
    if (this.gitCommitDialog.isOpen || this.aiEditDiffDialog.isOpen) {
      this.hideKeytips()
      return
    }
    if (!isAdvertisedModifierPress(event, currentIsMacPlatform())) {
      this.hideKeytips()
      return
    }
    // A held modifier auto-repeats; keep the first press's timer.
    if (this.keytipTimer !== null || this.keytipsShown()) {
      return
    }
    this.keytipTimer = setTimeout(() => {
      this.keytipTimer = null
      this.element<HTMLElement>('.app-shell').classList.add('is-modifier-held')
    }, KEYTIP_DELAY_MS)
  }

  private readonly handleKeytipKeyup = (event: KeyboardEvent): void => {
    if (event.key === advertisedModifierKey(currentIsMacPlatform())) {
      this.hideKeytips()
    }
  }

  private readonly hideKeytips = (): void => {
    this.clearKeytipTimer()
    this.element<HTMLElement>('.app-shell').classList.remove('is-modifier-held')
  }

  private keytipsShown(): boolean {
    return this.element<HTMLElement>('.app-shell').classList.contains('is-modifier-held')
  }

  private clearKeytipTimer(): void {
    if (this.keytipTimer !== null) {
      clearTimeout(this.keytipTimer)
      this.keytipTimer = null
    }
  }

  private readonly handleWindowFocus = (): void => {
    this.handleAppVisibilityReturn()
  }

  private readonly handleEditorFocus = (): void => {
    this.fileExplorer.revealSelectedFileInExplorer()
  }

  private readonly handleVisibilityChange = (): void => {
    this.hideKeytips()
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      this.gitController.clearScheduledRefresh()
      this.problemSelectionController.clearScheduledRefresh()
      this.pauseUpdatePolling()
      return
    }
    this.handleAppVisibilityReturn()
  }

  private readonly handleContextMenuOutside = (event: PointerEvent): void => {
    if (this.gitController.commitPushInProgress) {
      event.preventDefault()
      return
    }
    this.overlay.handleOutsidePointerDown(event)
    this.fileDialogs.handleOutsidePointerDown(event)
  }

  private readonly handleContextMenuKeydown = (event: KeyboardEvent): void => {
    if (this.gitCommitDialog.isOpen || this.aiEditDiffDialog.isOpen) return
    if (this.gitController.commitPushInProgress) {
      event.preventDefault()
      return
    }
    if (
      this.overlay.handleEscape(event)
      || this.aiCaseDialog.handleEscape(event)
      || this.aiReviewModelDialog.handleEscape(event)
    ) {
      return
    }
    this.fileDialogs.handleEscape(event)
  }

  constructor(root: HTMLElement, options: AppOptions = {}) {
    this.root = root
    this.backend = options.backend ?? createBackendClient()
    this.storage = options.storage ?? safeStorage()
    this.requestClose = options.requestClose
    this.sidebarTab = readSidebarTab(this.storage)
    this.gitController = new GitController(this.backend, {
      getContext: () => ({
        repoPath: this.state.repoPath,
        projectValid: this.state.projectValid,
        repositoryGeneration: this.repository.generation,
        appBusy: this.state.busy,
      }),
      flushPendingSave: () => this.flushPendingSave(),
      confirmCommit: (request) => this.gitCommitDialog.confirm(request),
      setAppBusy: (busy) => {
        this.state.busy = busy
      },
      render: () => this.renderAll(),
      renderPanel: () => this.renderGitPanel(),
      isGitPanelVisible: () => this.state.bottomPanelTab === 'git',
      isWindowVisible: () => this.isWindowVisible(),
      isDestroyed: () => this.destroyed,
      setMessage: (message, tone) => this.setMessage(message, tone),
    }, this.state.git)
    this.renderShell()
    this.gitCommitDialog = new GitCommitDialog(this.root)
    this.updateStatusView = createUpdateStatusView(this.root, {
      onRestart: () => {
        void this.updateController.activate()
      },
    })
    this.toastController = new ToastController(this.element<HTMLElement>('#toast-stack'))
    this.llmSettings = new LlmSettingsController({ root: this.root, backend: this.backend, storage: this.storage })
    this.overlay = new OverlayController({
      root: this.root,
      storage: this.storage,
      macPlatform: currentIsMacPlatform(),
      llmSettings: this.llmSettings,
      onRequestUpdate: () => this.requestApplicationUpdate(),
      onRequestClose: () => this.requestApplicationClose(),
    })
    this.paneLayout = createPaneLayoutController(this.root, { storage: this.storage })
    this.fileTabsView = createFileTabsView(this.element<HTMLElement>('#file-tabs'), {
      onOpenTab: (tabId) => this.openTab(tabId),
      onCloseTab: (tabId) => this.closeOpenTab(tabId),
    }, this.element<HTMLElement>('.file-tabs-shell'))
    this.problemSelectionController = new ProblemSelectionController({
      state: this.state,
      backend: this.backend,
      storage: this.storage,
      render: () => this.renderAll(),
      setMessage: (message, tone) => this.setMessage(message, tone),
      isWindowVisible: () => this.isWindowVisible(),
      isDestroyed: () => this.destroyed,
    })
    this.dailyProblemView = createDailyProblemView(
      {
        header: this.element<HTMLElement>('#daily-header'),
        description: this.element<HTMLElement>('#daily-description'),
      },
      {
        onLookupInput: (value) => this.problemSelectionController.setProblemUrlDraft(value),
        onLookupSubmit: (value) => {
          void this.problemSelectionController.loadProblemFromUrl(value)
        },
        onRetry: () => {
          this.problemSelectionController.retry()
        },
        onBackToToday: () => {
          this.problemSelectionController.selectToday()
        },
        onOpenFile: (file) => {
          void this.openFile(file).then(() => this.showDescriptionForOpenedFile(file.path))
        },
        onCreateFile: () => {
          const problem = this.state.dailyProblem
          void this.createFileForToday().then(() => {
            const created = problem ? findTodayProblemFile(this.state.files, problem) : null
            if (!created) return
            this.showDescriptionForOpenedFile(created.path)
            void this.fillCreatedFileTests(created.path)
          })
        },
      },
    )
    this.updateController = createUpdateController(
      {
        checkForUpdate: () => this.backend.checkForUpdate(),
        buildUpdate: () => this.backend.buildUpdate(),
        prepareToClose: () => this.prepareToClose(),
        applyUpdate: () => this.backend.applyUpdate(),
      },
      {
        setPhase: (phase, build) => {
          this.lockWorkspaceForUpdate(phase === 'applying')
          this.overlay.setUpdatePhase(phase)
          this.renderUpdateButton(phase)
          this.updateStatusView.setPhase(phase, build)
        },
        showError: (kind, message) => {
          if (kind === 'prepare') {
            this.setMessage(`Could not prepare update: ${message}`, 'error')
          } else {
            this.updateStatusView.showFailed(message)
          }
        },
      },
    )
    this.liveDiagnostics = new LiveDiagnosticsController({
      state: this.state,
      backend: this.backend,
      testRun: () => this.testRunController,
      setEditorIssues: (issues, options) => this.editor.setIssues(issues, options),
      renderResult: () => this.renderResult(),
      isActive: () => this.isAppActive(),
    })
    this.testRunController = new TestRunController({
      state: this.state,
      runProblemTest: this.backend.runProblemTest.bind(this.backend),
      stopProblemTest: this.backend.stopProblemTest.bind(this.backend),
      flushPendingSave: () => this.flushPendingSave(),
      setEditorIssues: (issues) => this.editor.setIssues(issues),
      setLiveDiagnosticsBlocked: (blocked) => this.liveDiagnostics.setBlocked(blocked),
      setAutosaveHeld: (held) => this.documentController.setAutosaveHeld(held),
      cancelLiveDiagnostics: () => this.liveDiagnostics.cancel(),
      clearLiveDiagnosticsError: () => {
        this.state.liveDiagnosticsError = null
      },
      selectTestsTab: () => this.selectBottomPanelTab('tests'),
      renderAll: () => this.renderAll(),
      renderResult: () => this.renderResult(),
      setMessage: (message, tone) => this.setMessage(message, tone),
      focusTestResult: (key) => {
        const item = Array.from(this.root.querySelectorAll<HTMLButtonElement>('.test-tree-item'))
          .find((entry) => entry.dataset.testKey === key)
        item?.focus()
      },
      isDestroyed: () => this.destroyed,
    })
    this.javaTypeMembersController = new JavaTypeMembersController({ backend: this.backend })
    this.editor = new JavaEditor(this.element('#editor'), {
      storage: this.storage,
      // JavaEditor may emit a bootstrap change while it is being constructed;
      // the document controller is wired immediately afterwards.
      onChange: (source) => {
        this.documentController?.onEditorChange(source)
        this.controlsView?.updateAiButton()
      },
      onSave: () => {
        void this.saveCurrentFile()
        return true
      },
      onRun: () => {
        void this.testRunController.rerunLastTest()
        return true
      },
      onShowShortcuts: () => {
        this.overlay.openSettingsDialog('keymap')
      },
      onShowSettings: () => {
        this.overlay.openSettingsDialog('appearance')
      },
      onFocusFileSearch: () => {
        this.focusFileSearch()
      },
      onSearchProject: () => {
        this.focusFileSearch()
      },
      onWorkspaceShortcut: (id) => {
        this.runWorkspaceShortcut(id)
      },
      // Hints and refusals only: nothing has failed or needs attention later.
      onRefactorError: (message) => this.setMessage(message, 'info'),
      onRenameFile: () => {
        const file = this.selectedFile()
        if (file) {
          this.fileDialogs.openRenameFileDialog(file, document.activeElement as HTMLElement | null)
        }
      },
      onRenameEnd: () => this.documentController?.scheduleAutosave(),
      onContextMenu: (request) => this.editorMenu.open(request),
      requestJavaTypeMembers: typeof this.backend.inspectJavaTypeMembers === 'function'
        ? (typeNames) => this.javaTypeMembersController.inspect(typeNames)
        : undefined,
      onRunTestAtCursor: (methodName) => {
        // A cursor miss falls back to an all-tests run. This keeps the editor
        // keymap and the window-level shortcut consistent.
        void this.testRunController.runCurrentTest(methodName ?? undefined)
        return true
      },
      onCursorChange: () => {
        this.controlsView?.updateRunSelectedButton()
      },
    })
    this.psLibraryController = new PsLibraryController({
      backend: this.backend,
      setMetadata: (metadata) => {
        this.psLibraryMetadata = metadata
        this.editor.setPsLibraryMetadata(metadata)
      },
      setMessage: (message, tone) => this.setMessage(message, tone),
    })
    this.documentController = new DocumentController({
      state: this.state,
      backend: this.backend,
      editor: this.editor,
      getRepositoryGeneration: () => this.repository.generation,
      resetTestState: () => this.testRunController.resetTestState(),
      renderAll: () => this.renderAll(),
      renderFileHeading: () => this.renderFileHeading(),
      renderFileTabs: () => this.renderFileTabs(),
      updateFileTabState: () => this.updateFileTabState(),
      updateFileExplorerState: () => {
        this.fileExplorer.updateFileExplorerState()
        // The daily card's primary button and the Description tab depend on which
        // file is selected.
        this.renderDailyProblem()
        this.renderSidebarTabs()
      },
      updateEditorVisibility: () => this.controlsView.updateEditorVisibility(),
      renderResult: () => this.renderResult(),
      setExpandedGroup: (group, expanded) => this.fileExplorer.setExpandedGroup(group, expanded),
      scheduleLiveDiagnostics: () => this.liveDiagnostics.scheduleLiveDiagnostics(),
      markGitStale: () => this.gitController.markStale(),
      setSavedSource: (source) => {
        this.element<HTMLElement>('#editor-host').dataset.savedSource = source
      },
      setMessage: (message, tone) => this.setMessage(message, tone),
      renderBusyControls: () => this.controlsView.updateBusyControls(),
      revealSelectedFileInExplorer: () => this.fileExplorer.revealSelectedFileInExplorer(),
      isDestroyed: () => this.destroyed,
      // The AI controller is built after this one; no document loads before it is.
      documentLoaded: () => this.aiController?.documentLoaded(),
    })
    this.fileOperationsController = new FileOperationsController({
      state: this.state,
      backend: this.backend,
      document: this.documentController,
      git: this.gitController,
      createProblem: (repoPath, problem) => createProblemWithRetry(this.backend, repoPath, problem),
      refreshFiles: () => this.repository.refreshFiles(),
      repositoryGeneration: () => this.repository.generation,
      getGitFiles: () => this.state.git.files,
      keepCursor: () => {
        const { doc, selection } = this.editor.view.state
        const line = doc.lineAt(selection.main.head)
        return () => this.editor.revealLine(line.number, selection.main.head - line.from + 1)
      },
      setAppBusy: (busy) => {
        this.state.busy = busy
      },
      render: () => this.renderAll(),
      setMessage: (message, tone) => this.setMessage(message, tone),
      isDestroyed: () => this.destroyed,
    })
    this.fileDialogs = new FileDialogController({
      root: this.root,
      state: this.state,
      operations: this.fileOperationsController,
      setMessage: (message, tone) => this.setMessage(message, tone),
    })
    this.editorMenu = new EditorMenuController({
      root: this.root,
      isBusy: () => this.state.busy,
      duplicate: () => {
        const file = this.selectedFile()
        if (file) void this.fileOperationsController.duplicateFile(file)
      },
      discardChanges: () => {
        const path = this.state.selectedPath
        if (path) this.fileDialogs.openEditorDiscardDialog(path, this.editor.view.contentDOM)
      },
      deleteFile: () => {
        const file = this.selectedFile()
        if (file) this.fileDialogs.openDeleteFileDialog(file, this.editor.view.contentDOM)
      },
      focusEditor: () => this.editor.focus(),
    })
    this.projectContentSearchController = new ProjectContentSearchController({
      host: this.element<HTMLElement>('#project-content-search-results'),
      backend: this.backend,
      getRepositoryPath: () => this.state.projectValid && !this.state.busy ? this.state.repoPath : null,
      beforeSearch: () => this.documentController.flushPendingSave(),
      canNavigate: (match) => this.fileExplorer.canNavigateProjectSearchMatch(match),
      onNavigate: (match, query) => this.fileExplorer.navigateToProjectSearchMatch(match, query),
    })
    this.fileExplorer = new FileExplorerController({
      root: this.root,
      state: this.state,
      document: this.documentController,
      dialogs: this.fileDialogs,
      search: this.projectContentSearchController,
      repositoryGeneration: () => this.repository.generation,
      isActive: () => this.isAppActive(),
      revealLine: (line, column) => this.editor.revealLine(line, column),
    })
    this.repository = new RepositoryController({
      state: this.state,
      backend: this.backend,
      directoryPicker: options.directoryPicker ?? defaultDirectoryPicker,
      storage: this.storage,
      document: this.documentController,
      git: this.gitController,
      dialogs: this.fileDialogs,
      search: this.projectContentSearchController,
      psLibrary: this.psLibraryController,
      javaTypes: this.javaTypeMembersController,
      isActive: () => this.isAppActive(),
      render: () => this.renderAll(),
      setMessage: (message, tone) => this.setMessage(message, tone),
    })
    this.repositoryAccess = new RepositoryAccessController({
      isMacPlatform: currentIsMacPlatform,
      getPath: () => this.repository.recoveryPath,
      chooseRepository: () => this.repository.chooseRepository(),
      retryRepository: (path) => this.repository.selectRepository(path, true),
      openSettings: options.openPermissionSettings ?? (() => tauriInvoke<void>('open_repository_permission_settings')),
      showError: (message, actions, detail) => this.toastController.show(message, 'error', actions, detail),
    })
    this.aiEditDiffDialog = new AiEditDiffDialog(this.root, currentIsMacPlatform())
    this.aiUsageMeter = new AiUsageMeter(this.root.ownerDocument)
    this.aiReviewStreamView = new AiReviewStreamView({
      body: () => this.element<HTMLElement>('#review-body'),
      meter: () => this.aiUsageMeter.element,
    })
    this.aiFollowUpView = new AiFollowUpView({
      root: this.root,
      send: (question) => this.aiReview
        ? this.aiController.askFollowUp(this.aiReview, question)
        : Promise.resolve(false),
      viewProposal: (turn) => this.openProposal(turn),
    })
    this.aiController = createAiController(
      {
        aiStatus: () => this.backend.aiStatus(),
        aiListModels: (refresh) => this.backend.aiListModels(refresh),
        aiGenerateTests: (request, onProgress) => this.backend.aiGenerateTests(request, onProgress),
        reviewAiCode: (request, onProgress, onEvent) => this.backend.reviewAiCode(request, onProgress, onEvent),
        askAiReviewFollowUp: (request, onEvent) => this.backend.askAiReviewFollowUp(request, onEvent),
        currentTarget: () => ({
          repoPath: this.state.repoPath,
          path: this.state.selectedPath,
          repositoryGeneration: this.repository.generation,
        }),
        headerProblem: () => this.state.dailyProblem,
        readContext: () => this.editor.aiTestContext(),
        testModelIds: () => readTestModelIds(this.storage),
        preferredTestProvider: () => readPreferredTestProvider(this.storage),
        psSignatures: () => psSignatures(this.psLibraryMetadata),
        applyStatements: (statements) => this.editor.applyAiTests(statements),
        applyCaseStatements: (statements) => this.editor.applyAiCaseTest(statements),
        fillSource: (kind, source, statements) => this.editor.fillAiTestsInSource(kind, source, statements),
        rewriteFile: (target, edit) => target.repoPath === null || target.path === null
          ? Promise.resolve('stale')
          : this.documentController.rewriteClosedFile(target.repoPath, target.path, target.repositoryGeneration, edit),
        showPendingTests: (kind, status) => this.editor.showAiPending(kind, status),
        clearPendingTests: () => this.editor.clearAiPending(),
        focusEditor: () => {
          const button = this.element<HTMLElement>('#ai-generate-tests')
          if (aiFillMayTakeFocus(this.root, button)) this.editor.focus()
        },
        readSource: () => this.state.selectedSource,
        replaceSource: (code) => this.editor.replaceValue(code),
        reviewTestRun: () => {
          const source = this.testRunController.resultSource
          return aiReviewTestRunSelection(
            this.state.testResult,
            source,
            source !== null && this.testRunController.isResultSourceCurrent(source),
            { repoPath: this.state.repoPath, path: this.state.selectedPath },
          )
        },
        responseLanguage: () => readLlmResponseLanguage(this.storage),
      },
      {
        requestChanged: () => {
          this.controlsView.updateAiButton()
          this.updateFollowUpComposer()
        },
        showMessage: (message, tone) => this.setMessage(message, tone),
        showMissingKey: () => this.overlay.openSettingsDialog('llm'),
        generationFinished: () => this.llmSettings.refreshUsageIfVisible(),
        caseAdded: () => this.aiCaseDialog.clearDraft(),
        reviewed: (review) => {
          this.aiReview = review
          this.renderReviewPanel()
          this.selectBottomPanelTab('review')
        },
        reviewStreamChanged: (stream) => {
          const view = this.aiReviewStreamView
          if (stream === null) {
            view.hide()
            this.renderReviewPanel()
            this.restoreReviewButtonFocus()
          } else if (view.stream !== stream) {
            this.aiUsageMeter.reset()
            view.show(stream)
            this.updateUsageMeter()
            this.selectBottomPanelTab('review')
          } else {
            view.update()
            this.updateUsageMeter()
          }
        },
        usageChanged: () => this.updateUsageMeter(),
        chooseReviewModel: (request) => this.aiReviewModelDialog.show(request),
        followUpsChanged: () => {
          const added = this.aiReview?.followUps.at(-1)?.status === 'streaming'
          this.renderReviewPanel()
          if (added) this.aiFollowUpView.scrollToEnd()
        },
        followUpAnswerChanged: (turn) => {
          this.aiFollowUpView.updateTurn(turn)
          this.updateUsageMeter()
        },
        proposalArrived: (stored, turn) => {
          // Another dialog keeps the user's attention; the card's View diff button opens it later.
          if (stored === this.aiReview && !this.modalOpen()) this.openProposal(turn)
        },
      },
    )
    this.controlsView = new ShellControlsView({
      root: this.root,
      state: this.state,
      pickerOpen: () => this.repository.pickerOpen,
      macPlatform: currentIsMacPlatform,
      invalidatePendingNavigation: () => this.documentController.invalidatePendingNavigation(),
      aiRequestPath: () => this.aiController.requestPath,
      aiRequestKind: () => this.aiController.requestKind,
      aiRequestReviewMode: () => this.aiController.reviewMode,
      aiTestStub: () => this.editor.aiTestStub(),
      aiCaseTestAvailable: () => this.editor.aiCaseTestAvailable(),
      testMethodAtCursor: () => findJavaTestMethodAt(this.editor.view.state),
      rerunTestMethod: () => this.testRunController.rerunTestMethod,
    })
    this.aiCaseDialog = new AiCaseDialog({
      root: this.root,
      confirm: (failingCase) => {
        void this.aiController.generateCase(failingCase)
      },
      showMessage: (message, tone) => this.setMessage(message, tone),
    })
    this.aiReviewModelDialog = new AiReviewModelDialog({ root: this.root, storage: this.storage })
    this.bindEvents()
    this.renderReviewPanel()
    this.renderAll()
  }

  async start(): Promise<void> {
    this.updateProgressListenerStop = await listenForUpdateProgress((payload) => {
      this.updateStatusView.update(payload)
    })
    await this.repository.installWatcher()
    // Daily problem loading uses the network and can take considerably longer
    // than local repository setup. Start both operations together so a
    // remembered repository is usable while the daily card is still loading,
    // while keeping start()'s completion contract intact.
    const dailyProblemLoad = this.problemSelectionController.loadDailyProblem()
    const rememberedPath = this.repository.rememberedPath
    let repositoryLoad: Promise<boolean> = Promise.resolve(false)
    if (rememberedPath) {
      repositoryLoad = this.repository.selectRepository(rememberedPath, false)
    } else {
      this.setMessage('Choose a repository to get started.', 'info')
    }
    await Promise.all([dailyProblemLoad, repositoryLoad])
    this.installUpdatePolling()
  }

  private installUpdatePolling(): void {
    this.updatePollingInstalled = true
    this.pauseUpdatePolling()
    if (!this.isWindowVisible() || !this.isAppActive()) {
      return
    }
    void this.updateController.checkForUpdate()
    this.updateCheckTimer = setInterval(() => {
      void this.updateController.checkForUpdate()
    }, UPDATE_CHECK_INTERVAL_MS)
  }

  private pauseUpdatePolling(): void {
    if (this.updateCheckTimer === null) {
      return
    }
    clearInterval(this.updateCheckTimer)
    this.updateCheckTimer = null
  }

  async prepareToClose(): Promise<void> {
    await this.documentController.prepareToClose()
  }

  async destroy(): Promise<void> {
    if (this.destroyed) {
      return
    }
    await this.prepareToClose()
    this.destroyed = true
    this.aiController.dispose()
    this.aiCaseDialog.dispose()
    this.aiReviewModelDialog.dispose()
    this.aiFollowUpView.dispose()
    this.aiEditDiffDialog.dispose()
    this.aiReviewStreamView.dispose()
    this.aiUsageMeter.dispose()
    this.projectContentSearchController.dispose()
    this.psLibraryController.dispose()
    this.javaTypeMembersController.dispose()
    this.fileOperationsController.dispose()
    this.testRunController.dispose()
    this.liveDiagnostics.dispose()
    this.gitController.dispose()
    this.gitCommitDialog.dispose()
    clearGitProgressOverlay(this.root)
    this.documentController.dispose()
    this.fileTabsView.dispose()
    this.paneLayout.destroy()
    this.editor.destroy()
    this.fileDialogs.dispose()
    this.editorMenu.dispose()
    for (const remove of this.appListeners.splice(0)) {
      remove()
    }
    this.clearKeytipTimer()
    this.problemSelectionController.dispose()
    this.pauseUpdatePolling()
    this.updateProgressListenerStop?.()
    this.updateProgressListenerStop = null
    this.updateStatusView.dispose()
    this.repositoryAccess.dispose()
    this.toastController.dispose()
    this.overlay.dispose()
    this.repository.dispose()
  }

  private renderShell(): void {
    renderShellView(this.root, {
      appVersion: APP_VERSION,
      macPlatform: currentIsMacPlatform(),
      minSidebarWidth: MIN_SIDEBAR_WIDTH,
      maxSidebarWidth: MAX_SIDEBAR_WIDTH,
      minBottomPanelHeight: MIN_BOTTOM_PANEL_HEIGHT,
      maxBottomPanelHeight: MAX_BOTTOM_PANEL_HEIGHT,
      minGitFileListWidth: MIN_GIT_FILE_LIST_WIDTH,
      maxGitFileListWidth: DEFAULT_GIT_FILE_LIST_WIDTH + MIN_GIT_DIFF_WIDTH,
    })
    this.installStaticIcons()
    this.renderEditorEmptyState()
  }

  private installStaticIcons(): void {
    this.element<HTMLButtonElement>('#app-menu-button').append(iconFor('menu', 'button-icon'))
    this.element<HTMLElement>('#settings-menu-icon').append(iconFor('settings', 'app-menu-action-icon'))
    this.element<HTMLElement>('#about-menu-icon').append(iconFor('info', 'app-menu-action-icon'))
    this.element<HTMLElement>('#exit-menu-icon').append(iconFor('power', 'app-menu-action-icon'))
    this.element<HTMLButtonElement>('#choose-repository').prepend(iconFor('folderOpen', 'button-icon'))
    this.element<HTMLElement>('#file-search-icon').append(iconFor('search', 'search-icon'))
    this.element<HTMLElement>('#shortcuts-search-icon').append(iconFor('search', 'search-icon'))
    this.element<HTMLButtonElement>('#run-test').prepend(iconFor('play', 'button-icon'))
    this.element<HTMLButtonElement>('#run-selected-test').prepend(iconFor('play', 'button-icon'))
    this.element<HTMLElement>('#git-branch-icon').append(iconFor('gitBranch', 'button-icon'))
    this.element<HTMLButtonElement>('#sidebar-toggle').prepend(iconFor('panelLeft', 'button-icon'))
  }

  private renderEditorEmptyState(): void {
    const empty = this.element<HTMLElement>('#editor-empty')
    empty.innerHTML = ''
    empty.append(iconFor('fileCode', 'editor-empty-icon'))
    const copy = document.createElement('p')
    copy.className = 'editor-empty-copy'
    copy.textContent = 'Select a problem to start'
    empty.append(copy)
    const hints = document.createElement('div')
    hints.className = 'editor-empty-hints'
    for (const [keys, label] of shortcutHints(currentIsMacPlatform())) {
      const hint = document.createElement('span')
      hint.className = 'editor-empty-hint'
      const kbd = document.createElement('kbd')
      kbd.textContent = keys
      hint.append(kbd, document.createTextNode(` ${label}`))
      hints.append(hint)
    }
    empty.append(hints)
  }

  private selectedFile(): ProblemFileEntry | undefined {
    return this.state.files.find((file) => file.path === this.state.selectedPath)
  }

  private bindEvents(): void {
    this.listen(this.element<HTMLButtonElement>('#update-button'), 'click', () => {
      void this.requestApplicationUpdate()
    })
    this.listen(this.element<HTMLButtonElement>('#choose-repository'), 'click', () => {
      void this.repository.chooseRepository()
    })
    this.listen(this.element<HTMLElement>('#editor-host'), 'focusin', this.handleEditorFocus)
    this.listen(this.element<HTMLInputElement>('#file-search'), 'input', (event) => {
      this.fileDialogs.closeFileContextMenu()
      this.state.fileSearch = (event.target as HTMLInputElement).value
      this.fileExplorer.renderFiles()
    })
    this.listen(this.element<HTMLInputElement>('#file-search'), 'keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        const input = event.currentTarget as HTMLInputElement
        if (input.value.length > 0 || this.state.fileSearch.length > 0) {
          input.value = ''
          this.state.fileSearch = ''
          this.fileExplorer.renderFiles()
        }
      }
    })
    this.listen(this.element<HTMLButtonElement>('#run-test'), 'click', () => {
      if (this.state.testRun?.status === 'running') {
        void this.testRunController.stopCurrentRun()
      } else {
        void this.testRunController.rerunLastTest()
      }
    })
    this.listen(this.element<HTMLButtonElement>('#run-selected-test'), 'click', () => {
      // Like Ctrl+Shift+R, a cursor off an @Test method runs every test.
      const methodName = findJavaTestMethodAt(this.editor.view.state)
      void this.testRunController.runCurrentTest(methodName ?? undefined)
    })
    this.listen(this.element<HTMLButtonElement>('#ai-generate-tests'), 'click', () => {
      const mode = aiButtonMode(
        this.state.selectedPath,
        this.state.dailyProblem,
        this.editor.aiTestStub(),
        this.editor.aiCaseTestAvailable(),
      )
      if (mode === 'case') {
        if (this.state.selectedPath && this.aiController.requestPath === null) {
          this.aiCaseDialog.show(sourceBasename(this.state.selectedPath))
        }
      } else {
        // The controller re-checks everything, so a stale click sends nothing.
        void this.aiController.generate()
      }
    })
    this.listen(this.element<HTMLButtonElement>('#ai-review-code'), 'click', () => {
      // The controller checks the key and opens the model picker; only the picker sends.
      void this.aiController.review()
    })
    SIDEBAR_TABS.forEach((tab, index) => {
      const button = this.element<HTMLButtonElement>(`#sidebar-${tab}-tab`)
      this.listen(button, 'click', () => {
        this.selectSidebarTab(tab)
      })
      this.listen(button, 'keydown', (event) => {
        const last = SIDEBAR_TABS.length - 1
        const target = event.key === 'ArrowLeft'
          ? (index + last) % SIDEBAR_TABS.length
          : event.key === 'ArrowRight'
            ? (index + 1) % SIDEBAR_TABS.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : null
        if (target === null) {
          return
        }
        event.preventDefault()
        this.selectSidebarTab(SIDEBAR_TABS[target], true)
      })
    })
    BOTTOM_PANEL_TABS.forEach((tab, index) => {
      const button = this.element<HTMLButtonElement>(`#${tab}-tab`)
      this.listen(button, 'click', () => {
        this.selectBottomPanelTab(tab)
      })
      this.listen(button, 'keydown', (event) => {
        const last = BOTTOM_PANEL_TABS.length - 1
        const target = event.key === 'ArrowLeft'
          ? (index + last) % BOTTOM_PANEL_TABS.length
          : event.key === 'ArrowRight'
            ? (index + 1) % BOTTOM_PANEL_TABS.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? last : null
        if (target === null) {
          return
        }
        event.preventDefault()
        this.selectBottomPanelTab(BOTTOM_PANEL_TABS[target], true)
      })
    })
    this.listen(this.element<HTMLElement>('#git-file-list'), 'keydown', (event) => {
      // Without this the browser selects every text node on the page.
      if (isGitSelectAllRowsShortcut(event, currentIsMacPlatform())) {
        event.preventDefault()
        this.gitController.selectAllRows()
      } else if (isGitClearRowSelectionShortcut(event)) {
        event.preventDefault()
        this.gitController.clearRowSelection()
      }
    })
    this.listen(this.element<HTMLInputElement>('#git-select-all-checkbox'), 'change', (event) => {
      if ((event.target as HTMLInputElement).checked) this.gitController.selectAllFiles()
      else this.gitController.selectNoFiles()
    })
    this.listen(this.element<HTMLButtonElement>('#git-select-all'), 'click', () => {
      this.gitController.selectAllFiles()
    })
    this.listen(this.element<HTMLButtonElement>('#git-select-none'), 'click', () => {
      this.gitController.selectNoFiles()
    })
    this.listen(this.element<HTMLInputElement>('#git-commit-message'), 'input', (event) => {
      // Typing must not re-render the panel — a rerender would fight the
      // caret. Only the commit-control enablement updates directly.
      this.state.git.commitMessage = (event.target as HTMLInputElement).value
      this.state.git.commitMessageEdited = this.state.git.commitMessage.trim().length > 0
      this.controlsView.updateGitCommitControls()
    })
    this.listen(this.element<HTMLButtonElement>('#git-commit'), 'click', () => {
      void this.gitController.commitSelectedFiles(false)
    })
    this.listen(this.element<HTMLButtonElement>('#git-commit-push'), 'click', () => {
      void this.gitController.commitSelectedFiles(true)
    })
    this.listen(this.element<HTMLButtonElement>('#sidebar-toggle'), 'click', () => {
      this.toggleSidebarTab('problems')
    })
    this.fileDialogs.bindEvents()
    this.editorMenu.bindEvents()
    this.aiCaseDialog.bindEvents()
    this.aiReviewModelDialog.bindEvents()
    this.aiFollowUpView.bindEvents()
    this.listen(window, 'pointerdown', this.handleContextMenuOutside)
    this.listen(window, 'keydown', this.handleContextMenuKeydown)
    this.listen(window, 'keydown', this.handleGlobalKeydown)
    this.listen(window, 'focus', this.handleWindowFocus)
    this.listen(document, 'visibilitychange', this.handleVisibilityChange)
    this.listen(window, 'keydown', this.handleKeytipKeydown, true)
    this.listen(window, 'pointerdown', this.hideKeytips, true)
    this.listen(window, 'keyup', this.handleKeytipKeyup)
    this.listen(window, 'blur', this.hideKeytips)
  }

  private isAppActive(): boolean {
    return !this.destroyed
  }


  private openFile(file: ProblemFileEntry): Promise<void> {
    return this.documentController.openFile(file)
  }

  private openTab(tabId: number): Promise<void> {
    return this.documentController.openTab(tabId)
  }

  private closeOpenTab(tabId: number): Promise<void> {
    return this.documentController.closeOpenTab(tabId)
  }

  private closeAllOpenTabs(): Promise<void> {
    return this.documentController.closeAllOpenTabs()
  }

  private createFileForToday(): Promise<void> {
    return this.fileOperationsController.createFileForToday()
  }


  private saveCurrentFile(): Promise<boolean> {
    return this.documentController.saveCurrentFile()
  }

  private flushPendingSave(): Promise<boolean> {
    return this.documentController.flushPendingSave()
  }

  private selectBottomPanelTab(tab: BottomPanelTab, focus = false): void {
    const previous = this.state.bottomPanelTab
    const reviewBody = this.element<HTMLElement>('#review-body')
    if (previous === 'review' && tab !== 'review') {
      this.reviewScroll = { content: this.reviewContent(), top: reviewBody.scrollTop }
    }
    this.state.bottomPanelTab = tab
    if (tab !== 'git') {
      // Stop the visible-panel poll but keep a pending stale refresh.
      this.gitController.clearScheduledRefresh()
      this.gitController.scheduleRefreshIfNeeded()
    }
    this.controlsView.renderBottomPanelTabs()
    // A hidden panel loses its scroll position, so the same review returns to
    // where it was read; new content starts at its top.
    if (tab === 'review' && previous !== 'review' && this.reviewScroll?.content === this.reviewContent()) {
      reviewBody.scrollTop = this.reviewScroll.top
    }
    this.renderGitPanel()
    if (tab === 'git') {
      // The workspace has just become measurable; reclamp persisted width
      // against its actual client width instead of the hidden-panel fallback.
      this.paneLayout.applyGitFileListWidth()
    } else if (tab === 'tests') {
      this.paneLayout.applyTestListWidth()
    }
    if (focus) {
      this.element<HTMLButtonElement>(`#${tab}-tab`).focus()
    }
    if (tab === 'git' && this.state.repoPath && this.state.projectValid
      && !this.state.busy && !this.state.git.loading) {
      void this.gitController.refreshStatus()
    }
  }

  private runWorkspaceShortcut(id: WorkspaceShortcutId): void {
    if (this.gitController.commitPushInProgress || this.gitCommitDialog.isOpen || this.aiEditDiffDialog.isOpen) {
      return
    }
    switch (id) {
      case 'show-problems-tab':
        this.toggleSidebarTab('problems')
        return
      case 'show-description-tab':
        this.toggleSidebarTab('description')
        return
      case 'show-tests-panel':
        this.selectBottomPanelTab('tests')
        return
      case 'show-git-panel':
        this.selectBottomPanelTab('git')
        return
      case 'git-commit':
      case 'git-commit-push':
        this.commitFromShortcut(id === 'git-commit-push')
    }
  }

  /**
   * Follow the buttons: when one is enabled (a typed message, or the default
   * message offered as the placeholder), Commit runs from the message field
   * and Commit & Push from anywhere, through the button so its guards apply.
   * With nothing checked, a shortcut that would commit first checks every
   * change when they can only mean one commit. Otherwise both bring the
   * message field forward.
   */
  private commitFromShortcut(push: boolean): void {
    const input = this.element<HTMLInputElement>('#git-commit-message')
    const button = this.element<HTMLButtonElement>(push ? '#git-commit-push' : '#git-commit')
    const inMessageField = input.ownerDocument.activeElement === input
    if (push || inMessageField) {
      // Selecting repaints the panel synchronously, which enables the button.
      if (button.disabled) this.gitController.selectAllForShortcutCommit()
      if (!button.disabled) {
        button.click()
        return
      }
    }
    this.selectBottomPanelTab('git')
    input.focus()
  }

  /**
   * A tab's shortcut, and the header toggle for Problems: hide the sidebar
   * when that tab is already on screen, otherwise show the sidebar on it.
   */
  private toggleSidebarTab(tab: SidebarTab): void {
    const active = this.root.ownerDocument.activeElement
    const focusIn = (selector: string): boolean => active instanceof Node
      && this.element<HTMLElement>(selector).contains(active)
    const visibleTab = this.visibleSidebarTab()
    if (this.paneLayout.sidebarCollapsed || visibleTab !== tab) {
      // Hiding the focused control would drop focus to the document body.
      const focusInHiddenPanel = focusIn(`#sidebar-${visibleTab}-panel`)
      this.showSidebarTab(tab, focusInHiddenPanel)
      return
    }
    const focusInSidebar = focusIn('.sidebar')
    this.paneLayout.setSidebarCollapsed(true)
    this.renderSidebarTabs()
    if (focusInSidebar) {
      if (this.state.selectedPath) this.editor.focus()
      else this.element<HTMLButtonElement>('#sidebar-toggle').focus()
    }
  }

  /** Opening today's file from the header brings its description forward. */
  private showDescriptionForOpenedFile(path: string): void {
    if (this.destroyed || this.state.selectedPath !== path) {
      return
    }
    this.showSidebarTab('description')
  }

  /**
   * Fill a newly created file's bare `test()` as the Fill test button would,
   * but only when an API key is saved: without one, nothing is shown.
   */
  private async fillCreatedFileTests(path: string): Promise<void> {
    if (!this.canFillCreatedFileTests(path)) return
    const configured = await this.backend.aiStatus().then((status) => status.configured, () => false)
    // The status read is async, so the file, problem, or app may have moved on.
    if (configured && this.canFillCreatedFileTests(path)) await this.aiController.generate()
  }

  private canFillCreatedFileTests(path: string): boolean {
    return !this.destroyed
      && !this.state.busy
      && this.state.selectedPath === path
      && this.aiController.requestPath === null
      && aiButtonMode(
        path,
        this.state.dailyProblem,
        this.editor.aiTestStub(),
        this.editor.aiCaseTestAvailable(),
      ) === 'examples'
  }

  /** The search field lives on the sidebar's Problems tab, so that opens first. */
  private focusFileSearch(): void {
    this.showSidebarTab('problems')
    this.fileExplorer.focusFileSearch()
  }

  private showSidebarTab(tab: SidebarTab, focus = false): void {
    if (tab === 'description' && !this.descriptionAvailable()) {
      return
    }
    if (this.paneLayout.sidebarCollapsed) {
      this.paneLayout.setSidebarCollapsed(false)
    }
    this.selectSidebarTab(tab, focus)
  }

  private selectSidebarTab(tab: SidebarTab, focus = false): void {
    if (tab === 'description' && !this.descriptionAvailable()) {
      return
    }
    if (tab !== this.sidebarTab) {
      this.sidebarTab = tab
      this.storage?.setItem(SIDEBAR_TAB_KEY, tab)
    }
    this.renderSidebarTabs()
    if (focus) {
      this.element<HTMLButtonElement>(`#sidebar-${tab}-tab`).focus()
    }
  }

  /** The Description tab shows only the open file's problem, so it is disabled without one. */
  private descriptionAvailable(): boolean {
    return openFileProblemLoaded(this.state.selectedPath, this.state.dailyProblem)
  }

  /**
   * The tab on screen. A chosen Description tab gives way to Problems while it is
   * disabled and comes back once the open file's problem is loaded.
   */
  private visibleSidebarTab(): SidebarTab {
    return this.sidebarTab === 'description' && !this.descriptionAvailable() ? 'problems' : this.sidebarTab
  }

  private renderSidebarTabs(): void {
    this.controlsView.renderSidebarTabs(
      this.visibleSidebarTab(),
      this.paneLayout.sidebarCollapsed,
      this.descriptionAvailable(),
    )
  }

  /**
   * Adopt an external edit to the file currently open in the editor.
   *
   * A write this application started is already in the buffer, so it reloads
   * to the same text and changes nothing. When the buffer holds edits that
   * have not reached disk the local version wins: silently replacing unsaved
   * work cannot be undone by the user, while a stale buffer can be refreshed.
   */
  private reloadOpenFileFromDisk(path: string): Promise<void> {
    return this.documentController.reloadOpenFileFromDisk(path)
  }

  private handleAppVisibilityReturn(): void {
    if (!this.isWindowVisible() || !this.isAppActive()) {
      return
    }
    if (this.updatePollingInstalled && this.updateCheckTimer === null) {
      this.installUpdatePolling()
    }
    this.problemSelectionController.refreshDailyProblemIfStale()
    if (this.repositoryAccess.handleVisibilityReturn()) return
    this.psLibraryController.revalidateIfStale()
    this.javaTypeMembersController.revalidateIfStale()
    // Filesystem events can be missed while the window is hidden, so returning
    // to it re-checks the file list and open file.
    this.repository.handleVisibilityReturn()
    if (this.state.selectedPath && this.state.projectValid) {
      void this.reloadOpenFileFromDisk(this.state.selectedPath)
    }
    this.gitController.handleVisibilityReturn()
  }

  private isWindowVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  private renderGitPanel(): void {
    renderGitPanelView(
      this.root,
      {
        bottomPanelTab: this.state.bottomPanelTab,
        busy: this.state.busy,
        git: this.state.git,
        operationLabel: this.gitController.progressLabel,
        commitPushInProgress: this.gitController.commitPushInProgress,
      },
      {
        onToggleFile: (path, selected) => this.gitController.toggleFile(path, selected),
        onSelectFile: (path, modifiers) => this.gitController.selectRow(path, modifiers),
        onContextMenu: (file, x, y) => {
          this.gitController.selectRowForContextMenu(file.path)
          this.fileDialogs.openGitContextMenu(file, x, y)
        },
      },
    )
    this.paneLayout.applyGitFileListWidth()
    this.fileDialogs.renderGitContextMenu()
  }

  private renderReviewPanel(): void {
    if (this.aiReviewStreamView.stream) {
      this.aiReviewStreamView.render()
    } else {
      renderAiReviewPanel(
        this.element<HTMLElement>('#review-body'),
        this.aiReview,
        this.aiFollowUpView.renderConversation(this.aiReview?.followUps ?? []),
        this.aiReview ? this.aiUsageMeter.element : null,
      )
    }
    this.updateUsageMeter()
    this.updateFollowUpComposer()
  }

  private reviewContent(): object | null {
    return this.aiReviewStreamView.stream ?? this.aiReview
  }

  /** Count the shown conversation, or the review on its way, on the usage meter. */
  private updateUsageMeter(): void {
    const state = aiMeterState(this.aiReview, this.aiReviewStreamView.stream)
    if (state) this.aiUsageMeter.update(state)
  }

  /**
   * The review button loses focus while it is disabled for its request. Give
   * it back once the review ends, unless the user has moved focus elsewhere.
   */
  private restoreReviewButtonFocus(): void {
    const button = this.element<HTMLButtonElement>('#ai-review-code')
    const { activeElement, body } = this.root.ownerDocument
    if ((activeElement === null || activeElement === body) && !button.disabled && !button.hidden && !this.modalOpen()) {
      button.focus()
    }
  }

  /** A modal dialog or picker holds the user's attention. */
  private modalOpen(): boolean {
    return this.gitCommitDialog.isOpen
      || this.aiEditDiffDialog.isOpen
      || this.repository.pickerOpen
      || this.root.querySelectorAll('.dialog-backdrop:not([hidden])').length > 0
  }

  /**
   * Show the change `turn` proposed, with Accept and Reject. A follow-up that
   * settles with a change opens it at once; the card's View diff button opens
   * it again until it is decided.
   */
  private openProposal(turn: AiReviewFollowUp): void {
    const stored = this.aiReview
    if (!stored || !turn.proposal || !stored.followUps.includes(turn)) return
    const { canAccept, note } = this.aiController.proposalState(stored, turn)
    this.aiEditDiffDialog.open({ fileName: stored.fileName, proposal: turn.proposal, canAccept, note }, {
      accept: () => {
        if (this.aiController.acceptProposal(stored, turn)) {
          this.editor.focus()
          return
        }
        const blocked = this.aiController.proposalState(stored, turn).note
        if (blocked) this.setMessage(blocked, 'error')
      },
      reject: () => this.aiController.rejectProposal(stored, turn),
    })
  }

  private updateFollowUpComposer(): void {
    this.aiFollowUpView.update({
      hasReview: this.aiReview !== null,
      help: this.aiReview?.request.mode === 'help',
      busy: this.aiController.requestPath !== null,
    })
  }

  private fileTabsModel(): FileTabsViewModel {
    return {
      openTabs: this.state.openTabs,
      activeTabId: this.state.activeTabId,
      dirty: this.state.dirty,
      hasPendingChanges: this.documentController.hasPendingChanges,
      busy: this.state.busy,
    }
  }

  /** Forward the app-owned tab state to the focused tab-strip view. */
  private updateFileTabState(): void {
    this.fileTabsView.update(this.fileTabsModel())
  }

  private renderAll(): void {
    this.paneLayout.apply()
    this.controlsView.renderHeader()
    this.overlay.render()
    this.controlsView.renderShortcutLabels()
    this.renderDailyProblem()
    this.fileExplorer.renderFiles()
    this.renderFileTabs()
    this.renderFileHeading()
    this.renderResult()
    this.renderSidebarTabs()
    this.controlsView.renderBottomPanelTabs()
    this.renderGitPanel()
    this.fileDialogs.renderContextMenu()
    this.fileDialogs.renderDiscardGitDialog()
    this.fileDialogs.renderDeleteFileDialog()
    this.controlsView.updateBusyControls()
    this.controlsView.updateEditorVisibility()
    this.gitController.scheduleRefreshIfNeeded()
  }

  private renderDailyProblem(): void {
    const problem = this.state.dailyProblem
    const existingFile = problem ? findTodayProblemFile(this.state.files, problem) : null
    this.dailyProblemView({
      problem,
      existingFile,
      existingFileOpen: existingFile !== null && existingFile.path === this.state.selectedPath,
      projectValid: this.state.projectValid,
      busy: this.state.busy,
      dailyLoading: this.state.dailyLoading,
      dailyError: this.state.dailyError,
      problemSelection: this.state.problemSelection,
      problemUrlDraft: this.problemSelectionController.problemUrlDraft,
      viewingToday: problem ? this.problemSelectionController.isViewingTodayProblem(problem) : false,
    })
  }

  private renderFileTabs(): void {
    this.fileTabsView.render(this.fileTabsModel())
  }

  private async requestApplicationClose(): Promise<void> {
    try {
      if (this.requestClose) {
        await this.requestClose()
      } else if (typeof window !== 'undefined') {
        window.close()
      }
    } catch (error) {
      this.setMessage(`Could not close leetcoder: ${errorMessage(error)}`, 'error')
    }
  }

  private async requestApplicationUpdate(): Promise<void> {
    this.overlay.closeAppMenu(false)
    await this.updateController.activate()
  }

  /**
   * The installer stops this process without a close event, so edits made
   * after prepareToClose() flushed autosave would be lost. Only an update lock
   * is released here; the Git progress overlay manages its own.
   */
  private lockWorkspaceForUpdate(locked: boolean): void {
    if (locked === this.updateWorkspaceLocked) return
    this.updateWorkspaceLocked = locked
    this.root.querySelector<HTMLElement>('.app-shell')?.toggleAttribute('inert', locked)
  }

  /**
   * A running build or restart leaves the button looking active but marks it
   * aria-disabled; the controller ignores clicks in those phases.
   */
  private renderUpdateButton(phase: UpdatePhase): void {
    const button = this.root.querySelector<HTMLButtonElement>('#update-button')
    if (!button) return
    const presentation = updateActionPresentation(phase)
    button.hidden = presentation === null
    if (!presentation) return
    if (button.dataset.icon !== presentation.icon) {
      button.dataset.icon = presentation.icon
      button.replaceChildren(iconFor(presentation.icon, 'button-icon'))
    }
    button.classList.toggle('is-spinning', presentation.busy)
    button.setAttribute('aria-disabled', String(presentation.busy))
    button.setAttribute('aria-busy', String(presentation.busy))
    button.setAttribute('aria-label', presentation.label)
    button.title = presentation.title
  }

  private renderFileHeading(): void {
    renderFileHeadingView(
      {
        saveStatus: this.element<HTMLElement>('#save-status'),
        editorHost: this.element<HTMLElement>('#editor-host'),
      },
      {
        selectedPath: this.state.selectedPath,
        savedSource: this.state.savedSource,
        saveError: this.state.saveError,
        saveWriteInFlight: this.documentController.saveWriteInFlight,
        dirty: this.state.dirty,
        hasPendingChanges: this.documentController.hasPendingChanges,
        savedFlash: this.documentController.savedFlash,
        saveShortcutLabel: shortcutLabel('save', currentIsMacPlatform()),
      },
    )
  }

  private renderResult(): void {
    const liveRun = this.state.testRun?.status === 'running' ? this.state.testRun : null
    const output = renderTestResults(
      this.root,
      {
        result: this.state.testResult,
        liveRun,
        testMethod: this.state.testRun?.testMethod ?? null,
        selectedTestKey: this.state.selectedTestKey,
        selectedPath: this.state.selectedPath,
        liveDiagnosticsError: this.state.liveDiagnosticsError,
        macPlatform: currentIsMacPlatform(),
      },
      {
        onSelectTest: (key, focus) => this.testRunController.selectTestResult(key, focus),
        onRevealLocation: (line, column) => this.editor.revealLine(line, column),
      },
    )
    this.testRunController.acceptRenderedSelection(output.selectedTestKey)
    this.paneLayout.applyTestListWidth()
  }

  private setMessage(message: string, tone: 'info' | 'success' | 'error'): void {
    if (tone === 'error' && this.repositoryAccess?.showFailure(message)) return
    this.toastController.show(message, tone)
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ): void
  private listen<K extends keyof DocumentEventMap>(
    target: Document,
    type: K,
    listener: (event: DocumentEventMap[K]) => void,
  ): void
  private listen<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (event: WindowEventMap[K]) => void,
    capture?: boolean,
  ): void
  private listen(
    target: EventTarget,
    type: string,
    listener: (event: Event) => void,
    capture = false,
  ): void {
    const bound = listener as EventListener
    target.addEventListener(type, bound, capture)
    this.appListeners.push(() => target.removeEventListener(type, bound, capture))
  }

  private element<T extends HTMLElement>(selector: string): T {
    const element = this.root.querySelector<T>(selector)
    if (!element) {
      throw new Error(`Missing editor element: ${selector}`)
    }
    return element
  }
}

async function defaultDirectoryPicker(): Promise<string | null> {
  return tauriInvoke<string | null>('choose_repository')
}

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

function currentIsMacPlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false
  }
  return isMacPlatform(navigator.platform, navigator.userAgent)
}

// Keep the original app module as a compatibility barrel while feature code
// lives under `app/`. New code can import a focused module directly; existing
// callers and tests do not need to change their import paths.
export {
  accordionGroupKeys,
  isCloseAllTabsShortcut,
  isCloseTabShortcut,
  isCurrentRepositoryRefresh,
  isFileTabsShiftWheel,
  RepositoryPickerCoordinator,
  replacementTabIndex,
} from './app/navigation'
export type { TabCloseShortcutEvent } from './app/navigation'
export { AutosaveCoordinator } from './app/autosave'
export {
  autoSelectedTestKey,
  charDiffSegments,
  conciseTestFailureMessage,
  collectDiagnosticEditorIssues,
  collectEditorIssues,
  defaultVisibleTests,
  filterTestDiagnostics,
  firstFailedTestKey,
  isTestRunSourceCurrent,
  liveSnapshotResult,
  presentTestResult,
  relevantTestStackFrames,
  runnerFailureResult,
  summarizeLiveTests,
  testCaseDetailSectionOrder,
  testCaseHasOutput,
  testFailureMessage,
  testOutputSegments,
  testResultBannerMessage,
} from './app/test-results'
export {
  defaultGitCommitMessage,
  gitFileName,
  gitResultToastMessage,
  normalizeGitDiff,
  normalizeGitStatus,
  parseUnifiedDiffLines,
} from './app/git-helpers'
export {
  discardGitChangesConfirmationMessage,
  discardGitChangesWarningMessage,
  deleteFileConfirmationMessage,
  duplicateFileName,
  filterProblemFiles,
  filterProblemFilesByGroup,
  findFileAfterDuplicate,
  findRestoredFileAfterGitRename,
  findTodayProblemFile,
  normalizeJavaFileName,
} from './app/file-helpers'
export {
  gitDirectoryPath,
  fqcnFromJavaPath,
  sourcePathsMatch,
} from './app/path-helpers'
export {
  applyTheme,
  clampBottomPanelHeight,
  clampContextMenuPosition,
  clampGitFileListWidth,
  clampSidebarWidth,
  defaultShortcutPlatform,
  isMacPlatform,
  macShortcutDialogLabel,
  nextUtcMidnightDelayMs,
  normalizeDailyProblemDateKey,
  normalizeProblemNumber,
  normalizeThemeMode,
  problemSlugFromUrl,
  readThemeMode,
  utcDateKey,
} from './app/layout'
export type {
  AppOptions,
  AutosaveCoordinatorOptions,
  AutosaveSnapshot,
  AutosaveStatus,
  CurrentTestSource,
  DirectoryPicker,
  GitChangedFile,
  GitStatusSnapshot,
  RepositoryRefreshRequest,
  RepositoryRefreshState,
  SettingsSection,
  ShortcutPlatform,
  TestResultPresentation,
  TestRunSnapshot,
  TestRunSourceSnapshot,
  TestRunStatus,
  ThemeMode,
} from './app/types'
export type {
  TestCaseDetailSection,
  TestOutputSegment,
  TestOutputStream,
} from './app/test-results'
export type {
  UnifiedDiffLine,
  UnifiedDiffLineKind,
} from './app/git-helpers'
