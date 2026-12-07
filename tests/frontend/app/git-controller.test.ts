import { describe, expect, it, vi } from 'vitest'

import {
  GitController,
  createGitState,
  type GitControllerHooks,
  type GitRepositoryContext,
} from '../../../src/app/git-controller'
import type { GitBackendClient } from '../../../src/app/types'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function harness(
  backend: GitBackendClient,
  context: GitRepositoryContext = {
    repoPath: '/repo',
    projectValid: true,
    repositoryGeneration: 1,
    appBusy: false,
  },
): {
  controller: GitController
  context: GitRepositoryContext
  hooks: GitControllerHooks
  renders: string[]
  messages: Array<{ message: string; tone: string }>
} {
  const renders: string[] = []
  const messages: Array<{ message: string; tone: string }> = []
  const hooks: GitControllerHooks = {
    getContext: () => context,
    confirmCommit: vi.fn().mockResolvedValue(true),
    flushPendingSave: vi.fn().mockResolvedValue(true),
    setAppBusy: (busy) => {
      context.appBusy = busy
    },
    render: () => {
      renders.push(controller.progressLabel ?? '')
    },
    renderPanel: () => {
      renders.push(controller.progressLabel ?? '')
    },
    isGitPanelVisible: () => true,
    isWindowVisible: () => true,
    isDestroyed: () => false,
    setMessage: (message, tone) => messages.push({ message, tone }),
  }
  const controller = new GitController(backend, hooks, createGitState())
  return { controller, context, hooks, renders, messages }
}

describe('GitController', () => {
  it('loads and guards a status snapshot and its active diff', async () => {
    const backend: GitBackendClient = {
      listGitChanges: vi.fn().mockResolvedValue(' M Q1.java\n?? Q2.java'),
      getGitDiff: vi.fn().mockResolvedValue(
        'diff --git a/Q1.java b/Q1.java\n@@ -1 +1 @@\n-old\n+new',
      ),
    }
    const { controller } = harness(backend)

    await controller.refreshStatus()

    expect(controller.state.files.map((file) => file.path)).toEqual(['Q1.java', 'Q2.java'])
    expect(controller.state.selectedPaths).toEqual(['Q1.java', 'Q2.java'])
    expect(controller.state.activePath).toBe('Q1.java')
    expect(controller.state.diffByPath['Q1.java']).toContain('+new')
    expect(controller.state.loading).toBe(false)
    expect(controller.state.diffLoading).toBe(false)
  })

  it('selects new files and keeps an explicit uncheck made during refresh', async () => {
    const nextStatus = deferred<unknown>()
    const backend: GitBackendClient = {
      listGitChanges: vi.fn()
        .mockResolvedValueOnce(' M Q1.java\n M Q2.java')
        .mockReturnValueOnce(nextStatus.promise),
      getGitDiff: vi.fn().mockResolvedValue(''),
    }
    const { controller } = harness(backend)

    await controller.refreshStatus()
    const refresh = controller.refreshStatus()
    controller.toggleFile('Q1.java', false)
    nextStatus.resolve(' M Q1.java\n M Q2.java\n?? Q3.java')
    await refresh

    expect(controller.state.selectedPaths).toEqual(['Q2.java', 'Q3.java'])
  })

  it('keeps an in-flight status response from an older repository out of state', async () => {
    const status = deferred<unknown>()
    const backend: GitBackendClient = {
      listGitChanges: vi.fn(() => status.promise),
    }
    const { controller, context } = harness(backend)

    const request = controller.refreshStatus()
    context.repoPath = '/other-repo'
    context.repositoryGeneration = 2
    status.resolve(' M stale.java')
    await request

    expect(controller.state.files).toEqual([])
    expect(controller.state.loading).toBe(true)
  })

  it('commits selected variants with the problem name', async () => {
    const commitGit = vi.fn().mockResolvedValue(null)
    const { controller } = harness({
      commitGit,
      listGitChanges: vi.fn().mockResolvedValue([]),
    })
    controller.state.files = [
      'Q3863MinimumOperationsToSortAString.java',
      'Q3863MinimumOperationsToSortAString2.java',
    ].map((path) => ({ path, status: 'added', staged: false, additions: 1, deletions: 0 }))
    controller.state.selectedPaths = controller.state.files.map((file) => file.path)

    const paths = [...controller.state.selectedPaths]
    await controller.commitSelectedFiles(false)

    expect(commitGit).toHaveBeenCalledWith('/repo', paths,
      'Add Q3863MinimumOperationsToSortAString')
  })

  it('requires a manual message for different problems and honors the supplied message', async () => {
    const commitGit = vi.fn().mockResolvedValue(null)
    const { controller, hooks } = harness({
      commitGit,
      listGitChanges: vi.fn().mockResolvedValue([]),
    })
    controller.state.files = ['Q1First.java', 'Q2Second.java'].map((path) => ({
      path, status: 'added', staged: false, additions: 1, deletions: 0,
    }))
    controller.state.selectedPaths = controller.state.files.map((file) => file.path)
    controller.state.commitMessage = '   '

    await controller.commitSelectedFiles(false)

    expect(controller.state.error).toBe('Enter a commit message')
    expect(commitGit).not.toHaveBeenCalled()
    expect(hooks.flushPendingSave).not.toHaveBeenCalled()
    expect(controller.state.busy).toBe(false)

    controller.state.commitMessage = '  Solve two problems  '
    await controller.commitSelectedFiles(false)

    expect(commitGit).toHaveBeenCalledWith('/repo', ['Q1First.java', 'Q2Second.java'],
      'Solve two problems')
  })

  it('reports commit-and-push phases and restores app controls', async () => {
    const pull = deferred<unknown>()
    const commit = deferred<unknown>()
    const push = deferred<unknown>()
    const backend: GitBackendClient = {
      pullGit: vi.fn(() => pull.promise),
      commitGit: vi.fn(() => commit.promise),
      pushGit: vi.fn(() => push.promise),
      listGitChanges: vi.fn().mockResolvedValue({ branch: 'main', changes: [] }),
    }
    const { controller, hooks, renders, messages } = harness(backend)
    controller.state.files = [{
      path: 'Q1.java',
      status: 'modified',
      staged: false,
      additions: 1,
      deletions: 0,
    }]
    controller.state.selectedPaths = ['Q1.java']
    controller.state.commitMessage = 'Save Q1'

    const operation = controller.commitSelectedFiles(true)
    expect(controller.state.busy).toBe(true)
    expect(controller.progressLabel).toBeNull()
    expect(hooks.flushPendingSave).not.toHaveBeenCalled()
    await Promise.resolve()
    expect(controller.progressLabel).toBe('Preparing commit and push…')
    expect(hooks.flushPendingSave).toHaveBeenCalled()

    await Promise.resolve()
    expect(backend.pullGit).toHaveBeenCalledWith('/repo')
    expect(backend.commitGit).not.toHaveBeenCalled()
    expect(controller.progressLabel).toBe('Pulling latest changes…')

    pull.resolve({ updated: false, output: '' })
    await Promise.resolve()
    await Promise.resolve()
    expect(backend.commitGit).toHaveBeenCalledWith('/repo', ['Q1.java'], 'Save Q1')
    expect(controller.progressLabel).toBe('Committing changes…')

    commit.resolve({ commitHash: 'abc1234', message: 'Save Q1', paths: ['Q1.java'] })
    await Promise.resolve()
    expect(backend.pushGit).toHaveBeenCalledWith('/repo')
    expect(controller.progressLabel).toBe('Pushing changes…')

    push.resolve({ branch: 'main', output: '' })
    await operation

    expect(backend.listGitChanges).toHaveBeenCalledWith('/repo')
    expect(messages).toEqual([{
      message: 'Committed abc1234 · Pushed to origin/main',
      tone: 'success',
    }])
    expect(controller.state.busy).toBe(false)
    expect(controller.progressLabel).toBeNull()
    expect(renders.at(-1)).toBe('')
  })

  it.each([false, true])('cancels commit (push=%s) before saving or changing Git state', async (pushAfterCommit) => {
    const confirmation = deferred<boolean>()
    const backend: GitBackendClient = {
      pullGit: vi.fn(),
      commitGit: vi.fn(),
      pushGit: vi.fn(),
    }
    const { controller, hooks } = harness(backend)
    controller.state.branch = 'feature'
    controller.state.files = [{ path: 'Q1.java', status: 'modified', staged: false, additions: 1, deletions: 0 }]
    controller.state.selectedPaths = ['Q1.java']
    controller.state.commitMessage = '  Save Q1  '
    hooks.confirmCommit = vi.fn(() => confirmation.promise)

    const operation = controller.commitSelectedFiles(pushAfterCommit)
    await controller.commitSelectedFiles(pushAfterCommit)

    expect(hooks.confirmCommit).toHaveBeenCalledExactlyOnceWith({
      branch: 'feature', paths: ['Q1.java'], message: 'Save Q1', pushAfterCommit,
    })
    expect(hooks.flushPendingSave).not.toHaveBeenCalled()
    expect(backend.pullGit).not.toHaveBeenCalled()
    expect(backend.commitGit).not.toHaveBeenCalled()
    expect(backend.pushGit).not.toHaveBeenCalled()
    expect(controller.state.busy).toBe(true)
    expect(controller.progressLabel).toBeNull()

    confirmation.resolve(false)
    await operation

    expect(hooks.flushPendingSave).not.toHaveBeenCalled()
    expect(backend.pullGit).not.toHaveBeenCalled()
    expect(backend.commitGit).not.toHaveBeenCalled()
    expect(backend.pushGit).not.toHaveBeenCalled()
    expect(controller.state.selectedPaths).toEqual(['Q1.java'])
    expect(controller.state.commitMessage).toBe('  Save Q1  ')
    expect(controller.state.busy).toBe(false)
    expect(controller.commitPushInProgress).toBe(false)
  })

  it.each(['repository', 'branch', 'selection', 'message'] as const)(
    'rejects approval after the %s changes while confirmation is open',
    async (changed) => {
      const confirmation = deferred<boolean>()
      const backend: GitBackendClient = { pullGit: vi.fn(), commitGit: vi.fn(), pushGit: vi.fn() }
      const { controller, context, hooks } = harness(backend)
      controller.state.branch = 'main'
      controller.state.files = [{ path: 'Q1.java', status: 'modified', staged: false, additions: 1, deletions: 0 }]
      controller.state.selectedPaths = ['Q1.java']
      controller.state.commitMessage = 'Save Q1'
      hooks.confirmCommit = vi.fn(() => confirmation.promise)
      const operation = controller.commitSelectedFiles(true)

      if (changed === 'repository') {
        context.repoPath = '/other-repo'
        context.repositoryGeneration += 1
      } else if (changed === 'branch') {
        controller.state.branch = 'other'
      } else if (changed === 'selection') {
        controller.state.selectedPaths = ['Q2.java']
      } else {
        controller.state.commitMessage = 'Changed message'
      }
      confirmation.resolve(true)
      await operation

      expect(hooks.flushPendingSave).not.toHaveBeenCalled()
      expect(backend.pullGit).not.toHaveBeenCalled()
      expect(backend.commitGit).not.toHaveBeenCalled()
      expect(backend.pushGit).not.toHaveBeenCalled()
    },
  )

  it('stops before committing when the branch cannot be fast-forwarded', async () => {
    const failure = 'main has diverged from origin/main (1 local and 1 remote commits). '
      + 'Nothing was committed; pull or rebase the branch before pushing.'
    const backend: GitBackendClient = {
      pullGit: vi.fn().mockRejectedValue(new Error(failure)),
      commitGit: vi.fn(),
      pushGit: vi.fn(),
      listGitChanges: vi.fn().mockResolvedValue({ branch: 'main', changes: [] }),
    }
    const { controller, messages } = harness(backend)
    controller.state.files = [{ path: 'Q1.java', status: 'modified', staged: false, additions: 1, deletions: 0 }]
    controller.state.selectedPaths = ['Q1.java']
    controller.state.commitMessage = 'Save Q1'

    await controller.commitSelectedFiles(true)

    expect(backend.pullGit).toHaveBeenCalledWith('/repo')
    expect(backend.commitGit).not.toHaveBeenCalled()
    expect(backend.pushGit).not.toHaveBeenCalled()
    expect(controller.state.error).toBe(failure)
    expect(controller.state.commitMessage).toBe('Save Q1')
    expect(messages).toEqual([{ message: `Could not commit changes: ${failure}`, tone: 'error' }])
    expect(controller.state.busy).toBe(false)
  })

  it('confirms a plain commit and keeps pull and push unused', async () => {
    const backend: GitBackendClient = {
      pullGit: vi.fn(),
      commitGit: vi.fn().mockResolvedValue({ commitHash: 'abc1234', message: 'Save Q1', paths: ['Q1.java'] }),
      pushGit: vi.fn(),
      listGitChanges: vi.fn().mockResolvedValue({ branch: 'main', changes: [] }),
    }
    const { controller, hooks } = harness(backend)
    controller.state.files = [{ path: 'Q1.java', status: 'modified', staged: false, additions: 1, deletions: 0 }]
    controller.state.selectedPaths = ['Q1.java']

    await controller.commitSelectedFiles(false)

    expect(backend.commitGit).toHaveBeenCalled()
    expect(hooks.confirmCommit).toHaveBeenCalledExactlyOnceWith({
      branch: null, paths: ['Q1.java'], message: 'Update Q1', pushAfterCommit: false,
    })
    expect(backend.pullGit).not.toHaveBeenCalled()
    expect(backend.pushGit).not.toHaveBeenCalled()
  })

  it('refreshes after a push failure and preserves the actionable error', async () => {
    const backend: GitBackendClient = {
      pullGit: vi.fn().mockResolvedValue({ updated: false, output: '' }),
      commitGit: vi.fn().mockResolvedValue({ commitHash: 'abc1234', message: 'Save Q1', paths: ['Q1.java'] }),
      pushGit: vi.fn().mockRejectedValue(new Error('remote rejected the update')),
      listGitChanges: vi.fn().mockResolvedValue({ branch: 'main', changes: [] }),
    }
    const { controller, messages } = harness(backend)
    controller.state.files = [{ path: 'Q1.java', status: 'modified', staged: false, additions: 1, deletions: 0 }]
    controller.state.selectedPaths = ['Q1.java']

    await controller.commitSelectedFiles(true)

    expect(controller.state.error).toBe('remote rejected the update')
    expect(messages).toEqual([{
      message: 'Committed, but could not push: remote rejected the update',
      tone: 'error',
    }])
    expect(controller.state.busy).toBe(false)
  })

  it('debounces stale status refreshes while the Git panel is visible', async () => {
    vi.useFakeTimers()
    try {
      const backend: GitBackendClient = {
        listGitChanges: vi.fn().mockResolvedValue([]),
      }
      const { controller } = harness(backend)

      controller.markStale()
      expect(backend.listGitChanges).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(250)

      expect(backend.listGitChanges).toHaveBeenCalledWith('/repo')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes a stale status once while the Git panel is hidden, without a diff or polling', async () => {
    vi.useFakeTimers()
    try {
      const backend: GitBackendClient = {
        listGitChanges: vi.fn().mockResolvedValue(' M Q1.java'),
        getGitDiff: vi.fn().mockResolvedValue(''),
        countUnpushedGitCommits: vi.fn().mockResolvedValue(2),
      }
      const { controller, hooks } = harness(backend)
      hooks.isGitPanelVisible = () => false

      controller.scheduleRefreshIfNeeded()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(backend.listGitChanges).not.toHaveBeenCalled()

      controller.markStale()
      await vi.advanceTimersByTimeAsync(250)

      expect(backend.listGitChanges).toHaveBeenCalledOnce()
      expect(backend.countUnpushedGitCommits).toHaveBeenCalledWith('/repo')
      expect(backend.getGitDiff).not.toHaveBeenCalled()
      expect(controller.state.files.map((file) => file.path)).toEqual(['Q1.java'])
      expect(controller.state.unpushedCommitCount).toBe(2)
      expect(controller.state.stale).toBe(false)

      controller.scheduleRefreshIfNeeded()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(backend.listGitChanges).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the change list when the unpushed commit count fails', async () => {
    const backend: GitBackendClient = {
      listGitChanges: vi.fn().mockResolvedValue(' M Q1.java'),
      getGitDiff: vi.fn().mockResolvedValue(''),
      countUnpushedGitCommits: vi.fn().mockRejectedValue(new Error('no git')),
    }
    const { controller } = harness(backend)

    await controller.refreshStatus()

    expect(controller.state.files.map((file) => file.path)).toEqual(['Q1.java'])
    expect(controller.state.unpushedCommitCount).toBe(0)
    expect(controller.state.error).toBeNull()
  })
})

describe('GitController row selection', () => {
  function rowHarness() {
    const getGitDiff = vi.fn().mockResolvedValue('')
    const result = harness({ listGitChanges: vi.fn(), getGitDiff })
    result.controller.state.files = ['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java'].map((path) => ({
      path, status: 'M', staged: false, additions: null, deletions: null,
    }))
    result.controller.state.selectedPaths = ['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java']
    return { ...result, getGitDiff }
  }
  const plain = { toggle: false, range: false }
  const toggle = { toggle: true, range: false }
  const range = { toggle: false, range: true }

  it('selects one row on a plain click and makes it the active diff', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q2.java', plain)
    controller.selectRow('Q3.java', plain)
    expect(controller.state.rowSelectedPaths).toEqual(['Q3.java'])
    expect(controller.state.activePath).toBe('Q3.java')
    expect(controller.state.selectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java'])
  })

  it('toggles rows with Ctrl/Cmd and keeps the last row selected', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q3.java', plain)
    controller.selectRow('Q1.java', toggle)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q3.java'])
    expect(controller.state.activePath).toBe('Q1.java')
    expect(controller.state.rowSelectionAnchor).toBe('Q1.java')
    controller.selectRow('Q3.java', toggle)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
    expect(controller.state.activePath).toBe('Q1.java')
    controller.selectRow('Q1.java', toggle)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
  })

  it('moves the active diff to a selected row when Ctrl/Cmd removes the active row', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q1.java', plain)
    controller.selectRow('Q3.java', toggle)
    controller.selectRow('Q3.java', toggle)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
    expect(controller.state.activePath).toBe('Q1.java')
  })

  it('selects a range from the anchor with Shift and adds it with Ctrl+Shift', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q3.java', plain)
    controller.selectRow('Q1.java', range)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java'])
    expect(controller.state.activePath).toBe('Q1.java')
    expect(controller.state.rowSelectionAnchor).toBe('Q3.java')
    controller.selectRow('Q4.java', range)
    expect(controller.state.rowSelectedPaths).toEqual(['Q3.java', 'Q4.java'])

    controller.selectRow('Q1.java', plain)
    controller.selectRow('Q3.java', toggle)
    controller.selectRow('Q4.java', { toggle: true, range: true })
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q3.java', 'Q4.java'])
  })

  it('narrows the selection to a right-clicked row outside it', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q1.java', plain)
    controller.selectRow('Q2.java', range)
    controller.selectRowForContextMenu('Q2.java')
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q2.java'])
    controller.selectRowForContextMenu('Q4.java')
    expect(controller.state.rowSelectedPaths).toEqual(['Q4.java'])
    expect(controller.state.activePath).toBe('Q4.java')
  })

  it('selects every row and keeps the diff on the active row', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q2.java', plain)
    controller.selectAllRows()
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java'])
    expect(controller.state.activePath).toBe('Q2.java')
    expect(controller.state.selectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java'])
  })

  it('clears a multi-row selection back to the active row and anchors there', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q1.java', plain)
    controller.selectRow('Q3.java', range)
    controller.clearRowSelection()
    expect(controller.state.rowSelectedPaths).toEqual(['Q3.java'])
    expect(controller.state.activePath).toBe('Q3.java')
    expect(controller.state.rowSelectionAnchor).toBe('Q3.java')
    controller.selectRow('Q4.java', range)
    expect(controller.state.rowSelectedPaths).toEqual(['Q3.java', 'Q4.java'])
  })

  it('leaves the row selection alone while Git is busy', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q1.java', plain)
    controller.state.busy = true
    controller.selectAllRows()
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
    controller.state.busy = false
    controller.selectAllRows()
    controller.state.busy = true
    controller.clearRowSelection()
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java', 'Q2.java', 'Q3.java', 'Q4.java'])
  })

  it('ignores row clicks while Git is busy', () => {
    const { controller } = rowHarness()
    controller.selectRow('Q1.java', plain)
    controller.state.busy = true
    controller.selectRow('Q2.java', toggle)
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
  })

  it('drops rows that are no longer changed after a refresh', async () => {
    const listGitChanges = vi.fn()
      .mockResolvedValueOnce(' M Q1.java\n M Q2.java\n M Q3.java')
      .mockResolvedValueOnce(' M Q1.java\n M Q3.java')
      .mockResolvedValueOnce(' M Q1.java')
    const { controller } = harness({ listGitChanges, getGitDiff: vi.fn().mockResolvedValue('') })

    await controller.refreshStatus()
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
    controller.selectRow('Q2.java', { toggle: false, range: false })
    controller.selectRow('Q3.java', { toggle: true, range: false })
    await controller.refreshStatus()
    expect(controller.state.rowSelectedPaths).toEqual(['Q3.java'])
    expect(controller.state.rowSelectionAnchor).toBe('Q3.java')
    await controller.refreshStatus()
    expect(controller.state.rowSelectedPaths).toEqual(['Q1.java'])
    expect(controller.state.activePath).toBe('Q1.java')
    expect(controller.state.rowSelectionAnchor).toBe('Q1.java')
  })
})

describe('GitController shortcut commit selection', () => {
  function withFiles(paths: string[]): ReturnType<typeof harness> {
    const result = harness({})
    result.controller.state.files = paths.map((path) => ({
      path, status: 'added', staged: false, additions: 1, deletions: 0,
    }))
    return result
  }

  it('checks a single changed file when nothing is checked', () => {
    const { controller, renders } = withFiles(['Q1Two.java'])

    expect(controller.selectAllForShortcutCommit()).toBe(true)
    expect(controller.state.selectedPaths).toEqual(['Q1Two.java'])
    expect(renders).toHaveLength(1)
  })

  it('checks a problem and its duplicates when nothing is checked', () => {
    const { controller } = withFiles(['src/Q1Two.java', 'src/Q1Two2.java'])

    expect(controller.selectAllForShortcutCommit()).toBe(true)
    expect(controller.state.selectedPaths).toEqual(['src/Q1Two.java', 'src/Q1Two2.java'])
  })

  it('leaves unrelated files unchecked', () => {
    const { controller, renders } = withFiles(['Q1First.java', 'Q2Second.java'])

    expect(controller.selectAllForShortcutCommit()).toBe(false)
    expect(controller.state.selectedPaths).toEqual([])
    expect(renders).toEqual([])
  })

  it('keeps an existing selection', () => {
    const { controller } = withFiles(['Q1Two.java', 'Q1Two2.java'])
    controller.state.selectedPaths = ['Q1Two2.java']

    expect(controller.selectAllForShortcutCommit()).toBe(false)
    expect(controller.state.selectedPaths).toEqual(['Q1Two2.java'])
  })

  it('does nothing while Git or the app is busy or loading', () => {
    const { controller, context } = withFiles(['Q1Two.java'])

    controller.state.busy = true
    expect(controller.selectAllForShortcutCommit()).toBe(false)
    controller.state.busy = false
    controller.state.loading = true
    expect(controller.selectAllForShortcutCommit()).toBe(false)
    controller.state.loading = false
    context.appBusy = true
    expect(controller.selectAllForShortcutCommit()).toBe(false)
    expect(controller.state.selectedPaths).toEqual([])
  })

  it('does nothing without changes', () => {
    const { controller } = withFiles([])

    expect(controller.selectAllForShortcutCommit()).toBe(false)
  })
})
