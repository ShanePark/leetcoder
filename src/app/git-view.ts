import type { BottomPanelTab, GitChangedFile, GitRowSelectModifiers, GitState } from './types'
import { iconFor } from '../icons'
import {
  defaultGitCommitMessage,
  gitFileName,
  gitStatusGlyph,
  normalizeGitStatusLabel,
  parseUnifiedDiffLines,
} from './git-helpers'
import { syncGitProgressOverlay } from './git-progress'
import { gitDirectoryPath } from './path-helpers'

export interface GitPanelViewModel {
  bottomPanelTab: BottomPanelTab
  busy: boolean
  git: Readonly<GitState>
  /** Human-readable progress for a Git mutation, when one is in flight. */
  operationLabel?: string | null
  /** Whether the current operation is the blocking Commit & Push flow. */
  commitPushInProgress?: boolean
}

export interface GitPanelViewCallbacks {
  onToggleFile: (path: string, selected: boolean) => void
  onSelectFile: (path: string, modifiers: GitRowSelectModifiers) => void
  onContextMenu: (file: GitChangedFile, x: number, y: number) => void
}

interface GitFileRow {
  file: GitChangedFile
  row: HTMLDivElement
  checkbox: HTMLInputElement
  fileButton: HTMLButtonElement
}

interface GitFileListRender {
  rows: GitFileRow[]
  emptyText: string | null
  callbacks: GitPanelViewCallbacks
}

const fileListRenders = new WeakMap<HTMLElement, GitFileListRender>()

function sameGitFile(a: GitChangedFile, b: GitChangedFile): boolean {
  return a.path === b.path
    && a.status === b.status
    && a.staged === b.staged
    && a.additions === b.additions
    && a.deletions === b.deletions
    && a.originalPath === b.originalPath
}

export function selectedGitFiles(
  files: readonly GitChangedFile[],
  selectedPaths: ReadonlySet<string>,
): GitChangedFile[] {
  return files.filter((file) => selectedPaths.has(file.path))
}

/** The row holding focus before a rebuild, or `{ path: null }` for the list itself. */
function focusedGitRow(list: HTMLElement): { path: string | null, checkbox: boolean } | null {
  const active = list.ownerDocument.activeElement
  if (!(active instanceof HTMLElement) || !list.contains(active)) {
    return null
  }
  return {
    path: active.closest<HTMLElement>('.git-file-row')?.dataset.path ?? null,
    checkbox: active.classList.contains('git-file-checkbox'),
  }
}

export function renderGitPanel(
  root: HTMLElement,
  model: GitPanelViewModel,
  callbacks: GitPanelViewCallbacks,
): void {
  const panel = requiredElement<HTMLElement>(root, '#git-panel')
  panel.hidden = model.bottomPanelTab !== 'git'
  const { busy, git } = model
  panel.setAttribute('aria-busy', String(git.busy))
  requiredElement<HTMLElement>(root, '#git-branch').textContent = git.branch ?? ''
  const count = requiredElement<HTMLElement>(root, '#git-file-count')
  count.textContent = git.files.length > 0 ? String(git.files.length) : ''
  count.hidden = git.files.length === 0
  const status = requiredElement<HTMLElement>(root, '#git-status')
  status.className = 'git-status'
  status.removeAttribute('aria-busy')
  if (git.error) {
    status.hidden = false
    status.textContent = git.error
  } else {
    const operationLabel = model.operationLabel ?? (git.busy ? 'Working…' : null)
    status.hidden = operationLabel === null
    status.textContent = ''
    if (operationLabel !== null) {
      status.classList.add('is-progress')
      status.setAttribute('aria-busy', 'true')
      status.append(iconFor('loader', 'git-status-icon is-spinning'))
      status.append(document.createTextNode(operationLabel))
    }
  }

  const selectedPaths = new Set(git.selectedPaths)
  renderGitFileList(requiredElement(root, '#git-file-list'), model, callbacks, selectedPaths)

  const activeFile = git.files.find((file) => file.path === git.activePath)
  const diffFile = requiredElement<HTMLElement>(root, '#git-diff-file')
  diffFile.textContent = activeFile ? gitFileName(activeFile.path) : 'Select a file'
  if (activeFile) {
    diffFile.title = activeFile.path
  } else {
    diffFile.removeAttribute('title')
  }
  const diffState = requiredElement<HTMLElement>(root, '#git-diff-state')
  diffState.textContent = activeFile ? normalizeGitStatusLabel(activeFile.status) : ''
  diffState.hidden = !activeFile
  const diff = requiredElement<HTMLElement>(root, '#git-diff')
  diff.innerHTML = ''
  if (git.diffLoading && activeFile && !git.diffByPath[activeFile.path]) {
    const loading = document.createElement('div')
    loading.className = 'git-empty git-loading'
    loading.textContent = 'Loading…'
    diff.append(loading)
  } else if (activeFile) {
    const text = git.diffByPath[activeFile.path] ?? ''
    if (text) {
      diff.append(renderUnifiedDiff(text))
    } else {
      const empty = document.createElement('div')
      empty.className = 'git-empty'
      empty.textContent = 'No diff available'
      diff.append(empty)
    }
  } else {
    const empty = document.createElement('div')
    empty.className = 'git-empty'
    empty.textContent = git.files.length === 0 ? 'No changes' : 'Select a file'
    diff.append(empty)
  }

  const input = requiredElement<HTMLInputElement>(root, '#git-commit-message')
  if (input.value !== git.commitMessage) {
    input.value = git.commitMessage
  }
  updateGitCommitControls(root, model, selectedPaths)
  syncGitProgressOverlay(root, model.commitPushInProgress === true, model.operationLabel)
}

function renderGitFileList(
  list: HTMLElement,
  { busy, git }: GitPanelViewModel,
  callbacks: GitPanelViewCallbacks,
  selectedPaths: ReadonlySet<string>,
): void {
  let rendered = fileListRenders.get(list)
  const emptyText = git.files.length > 0 ? null
    : git.loading && git.loadedRepoPath === null ? 'Loading…' : 'No changes'
  let focus: ReturnType<typeof focusedGitRow> = null
  if (!rendered || rendered.emptyText !== emptyText
    || rendered.rows.length !== git.files.length
    || rendered.rows.some(({ file }, index) => !sameGitFile(file, git.files[index]))) {
    focus = focusedGitRow(list)
    const next: GitFileListRender = { rows: [], emptyText, callbacks }
    if (emptyText !== null) {
      const empty = document.createElement('div')
      empty.className = emptyText === 'Loading…' ? 'git-empty git-loading' : 'git-empty'
      empty.textContent = emptyText
      list.replaceChildren(empty)
    } else {
      next.rows = git.files.map((file) => createGitFileRow(file, next))
      list.replaceChildren(...next.rows.map(({ row }) => row))
    }
    rendered = next
    fileListRenders.set(list, rendered)
  }
  rendered.callbacks = callbacks
  const rowSelectedPaths = new Set(git.rowSelectedPaths)
  const disabled = busy || git.busy
  let refocus: HTMLButtonElement | HTMLInputElement | null = null
  for (const { file, row, checkbox, fileButton } of rendered.rows) {
    const selected = selectedPaths.has(file.path)
    row.classList.toggle('is-active', file.path === git.activePath)
    row.classList.toggle('is-selected', selected)
    row.classList.toggle('is-row-selected', rowSelectedPaths.has(file.path))
    if (checkbox.checked !== selected) checkbox.checked = selected
    if (checkbox.disabled !== disabled) checkbox.disabled = disabled
    if (fileButton.disabled !== disabled) fileButton.disabled = disabled
    if (focus?.path === file.path) refocus = focus.checkbox ? checkbox : fileButton
  }
  if (focus) {
    const target = refocus && !refocus.disabled ? refocus : list
    target.focus({ preventScroll: true })
  }
}

function createGitFileRow(file: GitChangedFile, render: GitFileListRender): GitFileRow {
  const row = document.createElement('div')
  row.className = 'git-file-row'
  row.dataset.path = file.path
  row.title = file.path
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  checkbox.className = 'git-file-checkbox'
  checkbox.setAttribute('aria-label', `Select ${file.path} for commit`)
  checkbox.addEventListener('change', () => {
    render.callbacks.onToggleFile(file.path, checkbox.checked)
  })
  const fileButton = document.createElement('button')
  fileButton.type = 'button'
  fileButton.className = 'git-file-button'
  // Shift-click would otherwise extend the page's text selection.
  fileButton.addEventListener('mousedown', (event) => {
    if (event.shiftKey) event.preventDefault()
  })
  fileButton.addEventListener('click', (event) => {
    // Not every engine focuses a clicked button; the list keys need it.
    fileButton.focus()
    render.callbacks.onSelectFile(file.path, {
      toggle: event.ctrlKey || event.metaKey,
      range: event.shiftKey,
    })
  })
  const statusBadge = document.createElement('span')
  statusBadge.className = `git-file-status git-file-status-${normalizeGitStatusLabel(file.status)}`
  statusBadge.textContent = gitStatusGlyph(file.status)
  statusBadge.setAttribute('aria-label', file.status)
  const fileName = document.createElement('span')
  fileName.className = 'git-file-name'
  fileName.textContent = gitFileName(file.path)
  fileButton.append(statusBadge, fileName)
  const dirPath = gitDirectoryPath(file.path)
  if (dirPath) {
    const filePath = document.createElement('span')
    filePath.className = 'git-file-path'
    // The LRM guards keep punctuation from flipping when direction:rtl
    // is used to ellipsize the head of the path instead of the tail.
    filePath.textContent = `‎${dirPath}‎`
    filePath.title = dirPath
    fileButton.append(filePath)
  }
  const stats = document.createElement('span')
  stats.className = 'git-file-stats'
  if (file.additions !== null) {
    const additions = document.createElement('span')
    additions.className = 'git-additions'
    additions.textContent = `+${file.additions}`
    stats.append(additions)
  }
  if (file.deletions !== null) {
    const deletions = document.createElement('span')
    deletions.className = 'git-deletions'
    deletions.textContent = `−${file.deletions}`
    stats.append(deletions)
  }
  fileButton.append(stats)
  row.append(checkbox, fileButton)
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault()
    render.callbacks.onContextMenu(file, event.clientX, event.clientY)
  })
  return { file, row, checkbox, fileButton }
}

/** Update commit controls without rebuilding the file list or diff. */
export function updateGitCommitControls(
  root: HTMLElement,
  model: GitPanelViewModel,
  selectedPaths = new Set(model.git.selectedPaths),
): void {
  const { busy, git } = model
  const selectedFiles = selectedGitFiles(git.files, selectedPaths)
  const selectAll = requiredElement<HTMLInputElement>(root, '#git-select-all-checkbox')
  const allChecked = git.files.length > 0 && selectedFiles.length === git.files.length
  const someChecked = selectedFiles.length > 0 && selectedFiles.length < git.files.length
  const selectionDisabled = busy || git.busy || git.files.length === 0
  if (selectAll.checked !== allChecked) selectAll.checked = allChecked
  if (selectAll.indeterminate !== someChecked) selectAll.indeterminate = someChecked
  if (selectAll.disabled !== selectionDisabled) selectAll.disabled = selectionDisabled
  const input = requiredElement<HTMLInputElement>(root, '#git-commit-message')
  const defaultMessage = defaultGitCommitMessage(selectedFiles)
  input.placeholder = defaultMessage || 'Enter a commit message'
  input.disabled = busy || git.busy || git.files.length === 0
  const commitDisabled = busy || git.busy || git.loading || git.selectedPaths.length === 0
    || (!git.commitMessage.trim() && !defaultMessage)
  requiredElement<HTMLButtonElement>(root, '#git-commit').disabled = commitDisabled
  requiredElement<HTMLButtonElement>(root, '#git-commit-push').disabled = commitDisabled
  requiredElement<HTMLButtonElement>(root, '#git-select-all').disabled = selectionDisabled
  requiredElement<HTMLButtonElement>(root, '#git-select-none').disabled = selectionDisabled || git.selectedPaths.length === 0
}

function requiredElement<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  const element = root.querySelector<T>(selector)
  if (!element) {
    throw new Error(`Missing editor element: ${selector}`)
  }
  return element
}

function renderUnifiedDiff(diff: string): HTMLElement {
  const fragment = document.createDocumentFragment()
  for (const parsedLine of parseUnifiedDiffLines(diff)) {
    const row = document.createElement('div')
    row.className = `git-diff-line is-${parsedLine.kind}`
    const oldNumber = document.createElement('span')
    oldNumber.className = 'git-diff-line-number git-diff-old-line'
    const newNumber = document.createElement('span')
    newNumber.className = 'git-diff-line-number git-diff-new-line'
    const marker = document.createElement('span')
    marker.className = 'git-diff-line-marker'
    marker.textContent = parsedLine.marker
    marker.setAttribute('aria-hidden', 'true')
    const content = document.createElement('code')
    content.className = 'git-diff-line-content'
    // textContent is deliberate: source text must never be interpreted as
    // markup, and an empty code node still reserves the row's line height.
    content.textContent = parsedLine.content
    if (parsedLine.oldLine !== null) {
      oldNumber.textContent = String(parsedLine.oldLine)
    }
    if (parsedLine.newLine !== null) {
      newNumber.textContent = String(parsedLine.newLine)
    }
    row.append(oldNumber, newNumber, marker, content)
    fragment.append(row)
  }
  const wrapper = document.createElement('div')
  wrapper.className = 'git-diff-lines'
  wrapper.append(fragment)
  return wrapper
}
