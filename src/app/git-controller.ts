import { errorMessage, type GitPushResult } from '../backend'

import {
  asGitCommitResult,
  asGitPushResult,
  defaultGitCommitMessage,
  gitResultToastMessage,
  normalizeGitDiff,
  normalizeGitStatus,
} from './git-helpers'
import type { GitBackendClient, GitRowSelectModifiers, GitState } from './types'

const GIT_REFRESH_DEBOUNCE_MS = 250
const GIT_POLL_INTERVAL_MS = 4000

export type GitMessageTone = 'info' | 'success' | 'error'

export interface GitCommitConfirmation {
  readonly branch: string | null
  readonly paths: readonly string[]
  readonly message: string
  readonly pushAfterCommit: boolean
}

/** The repository identity used to reject responses from an older selection. */
export interface GitRepositoryContext {
  repoPath: string | null
  projectValid: boolean
  repositoryGeneration: number
  appBusy: boolean
}

/** Narrow application hooks used by Git without coupling it to the DOM. */
export interface GitControllerHooks {
  getContext: () => GitRepositoryContext
  flushPendingSave: () => Promise<boolean>
  confirmCommit: (request: GitCommitConfirmation) => Promise<boolean>
  setAppBusy: (busy: boolean) => void
  render: () => void
  renderPanel: () => void
  isGitPanelVisible: () => boolean
  isWindowVisible: () => boolean
  isDestroyed: () => boolean
  setMessage: (message: string, tone: GitMessageTone) => void
}

/** A token shared with app-level Git operations such as discard. */
export interface GitOperationToken {
  readonly id: number
  readonly repoPath: string
  readonly repositoryGeneration: number
}

export interface GitStatusRequestToken {
  readonly id: number
  readonly repoPath: string
  readonly repositoryGeneration: number
}

/** Keep the mutable app state shape stable while giving Git one owner. */
export function createGitState(): GitState {
  return {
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
  }
}

/**
 * Own Git requests and mutations while leaving repository/file orchestration
 * to the application controller.
 *
 * The controller deliberately receives callbacks for persistence and repaint.
 * It can therefore be tested without constructing the full desktop DOM, and
 * stale async responses can be rejected using one consistent identity check.
 */
export class GitController {
  readonly state: GitState

  private readonly backend: GitBackendClient
  private readonly hooks: GitControllerHooks
  private statusRequestId = 0
  private diffRequestId = 0
  private operationId = 0
  private operationLabel: string | null = null
  private operationKind: 'commit-push' | null = null
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private pendingDiffPath: string | null = null
  private disposed = false

  constructor(
    backend: GitBackendClient,
    hooks: GitControllerHooks,
    state: GitState = createGitState(),
  ) {
    this.backend = backend
    this.hooks = hooks
    this.state = state
  }

  get progressLabel(): string | null {
    return this.operationLabel
  }

  get commitPushInProgress(): boolean {
    return this.operationKind === 'commit-push'
  }

  /** Invalidate all work tied to the previous repository and clear its view. */
  reset(): void {
    if (this.disposed) {
      return
    }
    this.clearScheduledRefresh()
    this.statusRequestId += 1
    this.diffRequestId += 1
    this.operationId += 1
    this.operationLabel = null
    this.operationKind = null
    this.pendingDiffPath = null
    Object.assign(this.state, createGitState())
  }

  /** Stop timers and reject any late response after the app is destroyed. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.clearScheduledRefresh()
    this.statusRequestId += 1
    this.diffRequestId += 1
    this.operationId += 1
    this.operationLabel = null
    this.operationKind = null
    this.pendingDiffPath = null
  }

  /** Mark the status snapshot stale after a file-system mutation. */
  markStale(): void {
    if (!this.isAlive()) {
      return
    }
    this.statusRequestId += 1
    this.diffRequestId += 1
    this.clearScheduledRefresh()
    this.state.stale = true
    this.state.loading = false
    this.state.diffLoading = false
    if (this.hooks.isGitPanelVisible()) {
      this.hooks.renderPanel()
    }
    this.scheduleRefreshIfNeeded()
  }

  scheduleRefreshIfNeeded(): void {
    if (!this.isAlive()) {
      return
    }
    const context = this.hooks.getContext()
    if (this.refreshTimer !== null
      || !this.needsRefresh()
      || !context.repoPath
      || !context.projectValid
      || !this.hooks.isWindowVisible()
      || context.appBusy
      || this.state.busy
      || this.state.loading) {
      return
    }
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      if (!this.isAlive()) {
        return
      }
      const current = this.hooks.getContext()
      if (!this.needsRefresh()
        || !current.repoPath
        || !current.projectValid
        || !this.hooks.isWindowVisible()
        || current.appBusy
        || this.state.busy
        || this.state.loading) {
        this.scheduleRefreshIfNeeded()
        return
      }
      // Consume this marker before the request. A regular poll is still
      // scheduled after an error; request guards protect newer state.
      this.state.stale = false
      void this.refreshStatus()
    }, this.state.stale ? GIT_REFRESH_DEBOUNCE_MS : GIT_POLL_INTERVAL_MS)
  }

  clearScheduledRefresh(): void {
    if (this.refreshTimer !== null) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = null
    }
  }

  handleVisibilityReturn(): void {
    const context = this.hooks.getContext()
    if (!this.hooks.isWindowVisible()
      || !this.isAlive()
      || !this.hooks.isGitPanelVisible()
      || !context.projectValid
      || !context.repoPath
      || context.appBusy
      || this.state.busy
      || this.state.loading) {
      return
    }
    this.clearScheduledRefresh()
    void this.refreshStatus()
  }

  async refreshStatus(allowBusy = false): Promise<void> {
    if (!this.isAlive()) {
      return
    }
    const context = this.hooks.getContext()
    const repoPath = context.repoPath
    if (!repoPath || !context.projectValid) {
      this.state.error = 'Choose a repository first'
      this.hooks.renderPanel()
      return
    }
    if ((!allowBusy && context.appBusy) || this.state.loading) {
      return
    }
    this.clearScheduledRefresh()
    const method = this.backend.getGitStatus ?? this.backend.listGitChanges
    const countUnpushed = this.backend.countUnpushedGitCommits
    if (!method) {
      this.state.error = 'Not available in this build'
      this.state.loadedRepoPath = repoPath
      this.hooks.renderPanel()
      return
    }
    const repositoryGeneration = context.repositoryGeneration
    const requestId = ++this.statusRequestId
    this.pendingDiffPath = null
    this.state.loading = true
    this.state.stale = false
    this.state.error = null
    this.hooks.renderPanel()
    try {
      const [status, unpushedCommitCount] = await Promise.all([
        method(repoPath),
        // The count only feeds the tab indicator; failing it must not hide
        // the change list.
        countUnpushed ? countUnpushed(repoPath).catch(() => 0) : 0,
      ])
      const snapshot = normalizeGitStatus(status)
      if (!this.isCurrentStatusRequest({ id: requestId, repoPath, repositoryGeneration })) {
        return
      }
      // Every change starts selected, including one that appears between
      // refreshes; only an explicit uncheck survives while the file stays
      // changed.
      const previouslySelected = new Set(this.state.selectedPaths)
      const previouslyKnown = new Set(this.state.files.map((file) => file.path))
      const preserveSelection = this.state.loadedRepoPath === repoPath
      const selectedPaths = snapshot.files
        .map((file) => file.path)
        .filter((path) => !preserveSelection
          || previouslySelected.has(path)
          || !previouslyKnown.has(path))
      this.state.branch = snapshot.branch
      this.state.files = snapshot.files
      this.state.unpushedCommitCount = unpushedCommitCount
      this.state.selectedPaths = selectedPaths
      this.state.activePath = snapshot.files.some((file) => file.path === this.state.activePath)
        ? this.state.activePath
        : snapshot.files[0]?.path ?? null
      const rowSelected = new Set(this.state.rowSelectedPaths)
      const rowSelectedPaths = snapshot.files
        .map((file) => file.path)
        .filter((path) => rowSelected.has(path))
      this.state.rowSelectedPaths = rowSelectedPaths.length > 0 || !this.state.activePath
        ? rowSelectedPaths
        : [this.state.activePath]
      if (!snapshot.files.some((file) => file.path === this.state.rowSelectionAnchor)) {
        this.state.rowSelectionAnchor = this.state.rowSelectedPaths[0] ?? null
      }
      this.state.diffByPath = {}
      this.state.fallbackDiff = ''
      this.state.loadedRepoPath = repoPath
      // A hidden panel skips the diff; showing it refreshes status again.
      const activePath = this.hooks.isGitPanelVisible() ? this.state.activePath : null
      await this.loadDiff(
        repoPath,
        activePath ? [activePath] : [],
        { id: requestId, repoPath, repositoryGeneration },
      )
      if (!this.isCurrentStatusRequest({ id: requestId, repoPath, repositoryGeneration })) {
        return
      }
      this.state.stale = false
    } catch (error) {
      if (!this.isCurrentStatusRequest({ id: requestId, repoPath, repositoryGeneration })) {
        return
      }
      this.state.error = errorMessage(error)
    } finally {
      if (this.isCurrentStatusRequest({ id: requestId, repoPath, repositoryGeneration })) {
        this.state.loading = false
        this.hooks.render()
      }
    }
  }

  async loadDiff(
    repoPath: string,
    paths: string[],
    statusToken: GitStatusRequestToken = this.currentStatusToken(repoPath),
  ): Promise<void> {
    if (paths.length === 0) {
      if (this.isCurrentStatusRequest(statusToken)) {
        this.state.diffLoading = false
      }
      return
    }
    const method = this.backend.getGitDiff
    if (!method) {
      if (this.isCurrentStatusRequest(statusToken)) {
        this.state.error = 'Not available in this build'
        this.state.diffLoading = false
      }
      return
    }
    const diffRequestId = ++this.diffRequestId
    this.state.diffLoading = true
    this.hooks.renderPanel()
    try {
      const normalized = normalizeGitDiff(await method(repoPath, paths), paths)
      if (!this.isCurrentDiffRequest(statusToken, diffRequestId)) {
        return
      }
      this.state.diffByPath = { ...this.state.diffByPath, ...normalized }
      if (!this.state.activePath && paths[0]) {
        this.state.activePath = paths[0]
      }
    } catch (error) {
      if (!this.isCurrentDiffRequest(statusToken, diffRequestId)) {
        return
      }
      this.state.error = errorMessage(error)
    } finally {
      if (this.isCurrentDiffRequest(statusToken, diffRequestId)) {
        this.state.diffLoading = false
        this.hooks.renderPanel()
        const nextPath = this.pendingDiffPath
        if (nextPath
          && this.state.activePath === nextPath
          && !this.state.diffByPath[nextPath]
          && this.hooks.getContext().repoPath === repoPath
          && this.hooks.getContext().projectValid) {
          this.pendingDiffPath = null
          void this.loadDiff(repoPath, [nextPath], statusToken)
        }
      }
    }
  }

  setActiveFile(path: string): void {
    if (!this.isAlive()) {
      return
    }
    const context = this.hooks.getContext()
    if (context.appBusy || this.state.busy || !this.state.files.some((file) => file.path === path)) {
      return
    }
    this.state.activePath = path
    this.hooks.renderPanel()
    if (this.state.diffByPath[path]) {
      this.pendingDiffPath = null
      return
    }
    if (this.state.diffLoading) {
      this.pendingDiffPath = path
      return
    }
    if (context.repoPath) {
      void this.loadDiff(context.repoPath, [path])
    }
  }

  /**
   * Select list rows the way file lists do: a plain click selects one row,
   * `toggle` (Ctrl/Cmd) adds or removes a row, and `range` (Shift) selects
   * from the anchor to the clicked row, adding to the selection with `toggle`.
   * The last row added becomes active and shows its diff.
   */
  selectRow(path: string, modifiers: GitRowSelectModifiers = { toggle: false, range: false }): void {
    if (!this.isAlive()) {
      return
    }
    const context = this.hooks.getContext()
    const paths = this.state.files.map((file) => file.path)
    const index = paths.indexOf(path)
    if (context.appBusy || this.state.busy || index < 0) {
      return
    }
    const selected = new Set(this.state.rowSelectedPaths)
    if (modifiers.range) {
      const anchorIndex = paths.indexOf(this.state.rowSelectionAnchor ?? '')
      const start = anchorIndex < 0 ? index : anchorIndex
      const range = paths.slice(Math.min(start, index), Math.max(start, index) + 1)
      const next = new Set(modifiers.toggle ? [...selected, ...range] : range)
      this.state.rowSelectedPaths = paths.filter((entry) => next.has(entry))
      if (anchorIndex < 0) {
        this.state.rowSelectionAnchor = path
      }
    } else if (modifiers.toggle && selected.has(path)) {
      // The list always keeps one row selected, so the last row stays.
      if (selected.size > 1) {
        this.state.rowSelectedPaths = this.state.rowSelectedPaths.filter((entry) => entry !== path)
        // Keep the diff on a selected row rather than the one just removed.
        const fallback = this.state.rowSelectedPaths.at(-1)
        if (this.state.activePath === path && fallback) {
          this.setActiveFile(fallback)
        } else {
          this.hooks.renderPanel()
        }
      }
      return
    } else {
      if (!modifiers.toggle) {
        selected.clear()
      }
      selected.add(path)
      this.state.rowSelectedPaths = paths.filter((entry) => selected.has(entry))
      this.state.rowSelectionAnchor = path
    }
    this.setActiveFile(path)
  }

  /** Select every row, keeping the diff on the active file. */
  selectAllRows(): void {
    if (!this.isAlive() || this.hooks.getContext().appBusy || this.state.busy || this.state.files.length === 0) {
      return
    }
    this.state.rowSelectedPaths = this.state.files.map((file) => file.path)
    this.hooks.renderPanel()
  }

  /** Drop a multi-row selection back to the active row, the one whose diff is shown. */
  clearRowSelection(): void {
    if (!this.isAlive() || this.hooks.getContext().appBusy || this.state.busy || !this.state.activePath) {
      return
    }
    this.state.rowSelectedPaths = [this.state.activePath]
    this.state.rowSelectionAnchor = this.state.activePath
    this.hooks.renderPanel()
  }

  /** A context menu acts on the selection, so a click outside it selects only that row. */
  selectRowForContextMenu(path: string): void {
    if (!this.state.rowSelectedPaths.includes(path)) {
      this.selectRow(path)
    }
  }

  updateSelection(paths: string[]): void {
    if (!this.isAlive()) {
      return
    }
    const context = this.hooks.getContext()
    if (context.appBusy || this.state.busy) {
      return
    }
    this.state.selectedPaths = [...new Set(paths)]
    this.state.error = null
    this.hooks.renderPanel()
  }

  toggleFile(path: string, selected: boolean): void {
    const paths = selected
      ? [...this.state.selectedPaths, path]
      : this.state.selectedPaths.filter((entry) => entry !== path)
    this.updateSelection(paths)
  }

  selectAllFiles(): void {
    this.updateSelection(this.state.files.map((file) => file.path))
  }

  selectNoFiles(): void {
    this.updateSelection([])
  }

  /**
   * Let a commit shortcut proceed with nothing checked when the changes can
   * only mean one commit: a single file, or files that share a default
   * message such as a problem and its duplicates. Checks every change and
   * repaints the panel, so the commit buttons reflect it, and returns whether
   * it did. Several unrelated files or an existing selection stay untouched.
   */
  selectAllForShortcutCommit(): boolean {
    const { files, selectedPaths } = this.state
    if (!this.isAlive()
      || this.hooks.getContext().appBusy
      || this.state.busy
      || this.state.loading
      || selectedPaths.length > 0
      || files.length === 0
      || (files.length > 1 && !defaultGitCommitMessage(files))) {
      return false
    }
    this.updateSelection(files.map((file) => file.path))
    return true
  }

  /** Start an app-level Git operation and return the identity guard for it. */
  startOperation(
    label: string | null = null,
    kind: 'commit-push' | null = null,
  ): GitOperationToken | null {
    if (!this.isAlive()) {
      return null
    }
    const context = this.hooks.getContext()
    if (!context.repoPath || !context.projectValid || context.appBusy || this.state.busy) {
      return null
    }
    const token: GitOperationToken = {
      id: ++this.operationId,
      repoPath: context.repoPath,
      repositoryGeneration: context.repositoryGeneration,
    }
    this.state.busy = true
    this.state.error = null
    this.operationLabel = label
    this.operationKind = kind
    this.hooks.setAppBusy(true)
    return token
  }

  setOperationLabel(token: GitOperationToken, label: string | null): boolean {
    if (!this.isCurrentOperation(token)) {
      return false
    }
    this.operationLabel = label
    return true
  }

  finishOperation(token: GitOperationToken): void {
    if (!this.isCurrentOperation(token)) {
      return
    }
    this.operationLabel = null
    this.operationKind = null
    this.state.busy = false
    this.hooks.setAppBusy(false)
    this.hooks.render()
  }

  isCurrentOperation(token: GitOperationToken): boolean {
    const context = this.hooks.getContext()
    return this.isAlive()
      && context.projectValid
      && context.repoPath === token.repoPath
      && context.repositoryGeneration === token.repositoryGeneration
      && this.operationId === token.id
  }

  isCurrentStatusRequest(token: GitStatusRequestToken): boolean {
    const context = this.hooks.getContext()
    return this.isAlive()
      && context.projectValid
      && context.repoPath === token.repoPath
      && context.repositoryGeneration === token.repositoryGeneration
      && this.statusRequestId === token.id
  }

  async commitSelectedFiles(pushAfterCommit: boolean): Promise<void> {
    const context = this.hooks.getContext()
    const repoPath = context.repoPath
    const paths = [...this.state.selectedPaths]
    if (!repoPath || !context.projectValid) {
      this.state.error = 'Choose a repository first'
      this.hooks.renderPanel()
      return
    }
    if (paths.length === 0) {
      this.state.error = 'Select at least one file to commit'
      this.hooks.renderPanel()
      return
    }
    const method = this.backend.commitGitChanges ?? this.backend.commitGit
    if (!method) {
      this.state.error = 'Not available in this build'
      this.hooks.renderPanel()
      return
    }
    const pullMethod = this.backend.pullGit
    const pushMethod = this.backend.pushGit
    if (pushAfterCommit && (!pullMethod || !pushMethod)) {
      this.state.error = 'Not available in this build'
      this.hooks.renderPanel()
      return
    }
    const selectedPathSet = new Set(paths)
    const selectedFiles = this.state.files.filter((file) => selectedPathSet.has(file.path))
    const message = this.state.commitMessage.trim() || defaultGitCommitMessage(selectedFiles)
    if (!message) {
      this.state.error = 'Enter a commit message'
      this.hooks.renderPanel()
      return
    }
    const branch = this.state.branch
    const token = this.startOperation()
    if (!token) {
      return
    }
    this.hooks.render()
    let committed = false
    try {
      const accepted = await this.hooks.confirmCommit({ branch, paths, message, pushAfterCommit })
      if (!accepted || !this.isCurrentOperation(token)) {
        return
      }
      const currentFiles = this.state.files.filter((file) => selectedPathSet.has(file.path))
      const currentMessage = this.state.commitMessage.trim() || defaultGitCommitMessage(currentFiles)
      if (this.state.branch !== branch || currentMessage !== message
        || this.state.selectedPaths.length !== paths.length
        || this.state.selectedPaths.some((path, index) => path !== paths[index])) {
        this.hooks.setMessage('The commit selection changed. Review it and try again.', 'info')
        return
      }
      this.operationKind = pushAfterCommit ? 'commit-push' : null
      this.setOperationLabel(token, pushAfterCommit ? 'Preparing commit and push…' : 'Preparing commit…')
      this.hooks.render()
      if (!(await this.hooks.flushPendingSave()) || !this.isCurrentOperation(token)) {
        return
      }
      // Bring the branch up to date first so the new commit fast-forwards
      // the upstream; a pull failure stops before anything is committed.
      if (pushAfterCommit && pullMethod) {
        this.setOperationLabel(token, 'Pulling latest changes…')
        this.hooks.renderPanel()
        await pullMethod(repoPath)
        if (!this.isCurrentOperation(token)) {
          return
        }
      }
      this.setOperationLabel(token, 'Committing changes…')
      this.hooks.renderPanel()
      const commitResult = asGitCommitResult(await method(repoPath, paths, message))
      if (!this.isCurrentOperation(token)) {
        return
      }
      committed = true
      let pushResult: GitPushResult | null = null
      if (pushAfterCommit && pushMethod) {
        this.setOperationLabel(token, 'Pushing changes…')
        this.hooks.renderPanel()
        pushResult = asGitPushResult(await pushMethod(repoPath))
      }
      if (!this.isCurrentOperation(token)) {
        return
      }
      this.state.commitMessage = ''
      this.state.commitMessageEdited = false
      this.setOperationLabel(token, 'Refreshing Git status…')
      this.hooks.renderPanel()
      await this.refreshStatus(true)
      if (!this.isCurrentOperation(token)) {
        return
      }
      this.hooks.setMessage(
        gitResultToastMessage(paths.length, pushAfterCommit, commitResult, pushResult),
        'success',
      )
    } catch (error) {
      if (!this.isCurrentOperation(token)) {
        return
      }
      const failure = errorMessage(error)
      // Git may have changed the worktree before reporting an error. Refresh
      // first so the visible status reflects the actual repository state.
      await this.refreshStatus(true)
      if (!this.isCurrentOperation(token)) {
        return
      }
      this.state.error = failure
      this.hooks.setMessage(
        committed && pushAfterCommit
          ? `Committed, but could not push: ${this.state.error}`
          : `Could not commit changes: ${this.state.error}`,
        'error',
      )
    } finally {
      this.finishOperation(token)
    }
  }

  private currentStatusToken(repoPath: string): GitStatusRequestToken {
    const context = this.hooks.getContext()
    return {
      id: this.statusRequestId,
      repoPath,
      repositoryGeneration: context.repositoryGeneration,
    }
  }

  /**
   * The visible panel polls. A hidden one refreshes only after a change marks
   * the snapshot stale, which keeps the tab's change indicator current.
   */
  private needsRefresh(): boolean {
    return this.hooks.isGitPanelVisible() || this.state.stale
  }

  private isAlive(): boolean {
    return !this.disposed && !this.hooks.isDestroyed()
  }

  private isCurrentDiffRequest(
    statusToken: GitStatusRequestToken,
    diffRequestId: number,
  ): boolean {
    return this.isCurrentStatusRequest(statusToken) && this.diffRequestId === diffRequestId
  }
}
