import { describe, expect, it, vi } from 'vitest'

import { LiveDiagnosticsController } from '../../src/app/live-diagnostics-controller'
import type { AppState } from '../../src/app/types'
import { LiveDiagnosticsScheduler, type LiveDiagnosticsSnapshot } from '../../src/live-diagnostics'

const firstSnapshot: LiveDiagnosticsSnapshot = {
  repoPath: '/repo',
  relativePath: 'src/main/java/shane/Q1.java',
  fullyQualifiedClassName: 'shane.Q1',
  source: 'class Q1 {}',
}

function snapshot(source: string): LiveDiagnosticsSnapshot {
  return { ...firstSnapshot, source }
}

describe('LiveDiagnosticsScheduler', () => {
  it('debounces edits and checks only the newest snapshot', async () => {
    vi.useFakeTimers()
    try {
      const check = vi.fn().mockResolvedValue([])
      const onResult = vi.fn()
      const scheduler = new LiveDiagnosticsScheduler({ check, onResult, delayMs: 700 })

      scheduler.schedule(snapshot('first'))
      scheduler.schedule(snapshot('latest'))
      await vi.advanceTimersByTimeAsync(699)
      expect(check).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      expect(check).toHaveBeenCalledTimes(1)
      expect(check).toHaveBeenCalledWith(snapshot('latest'))
      await vi.runOnlyPendingTimersAsync()
      expect(onResult).toHaveBeenCalledWith(snapshot('latest'), [])
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps one native request in flight and follows it with the latest pending snapshot', async () => {
    vi.useFakeTimers()
    try {
      let resolveFirst: ((diagnostics: never[]) => void) | null = null
      const check = vi.fn((request: LiveDiagnosticsSnapshot) => {
        if (request.source === 'first') {
          return new Promise<never[]>((resolve) => {
            resolveFirst = resolve
          })
        }
        return Promise.resolve([])
      })
      const scheduler = new LiveDiagnosticsScheduler({ check, onResult: vi.fn(), delayMs: 700 })

      scheduler.schedule(snapshot('first'))
      await vi.advanceTimersByTimeAsync(700)
      expect(check).toHaveBeenCalledTimes(1)

      scheduler.schedule(snapshot('latest'))
      await vi.advanceTimersByTimeAsync(700)
      expect(check).toHaveBeenCalledTimes(1)

      resolveFirst?.([])
      await vi.runOnlyPendingTimersAsync()
      expect(check).toHaveBeenCalledTimes(2)
      expect(check).toHaveBeenLastCalledWith(snapshot('latest'))
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops an in-flight response after the source, file, or repository changes', async () => {
    vi.useFakeTimers()
    try {
      let resolveFirst: ((diagnostics: never[]) => void) | null = null
      const onResult = vi.fn()
      const check = vi.fn(() => new Promise<never[]>((resolve) => {
        resolveFirst = resolve
      }))
      const scheduler = new LiveDiagnosticsScheduler({ check, onResult, delayMs: 0 })

      scheduler.schedule(snapshot('first'))
      await vi.advanceTimersByTimeAsync(0)
      scheduler.schedule({
        ...snapshot('latest'),
        repoPath: '/other-repo',
        relativePath: 'src/main/java/shane/Q2.java',
        fullyQualifiedClassName: 'shane.Q2',
      })
      resolveFirst?.([])
      await vi.runOnlyPendingTimersAsync()

      expect(onResult).not.toHaveBeenCalled()
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('defers checks while blocked by a running test and resumes the latest snapshot', async () => {
    vi.useFakeTimers()
    try {
      const check = vi.fn().mockResolvedValue([])
      const scheduler = new LiveDiagnosticsScheduler({ check, onResult: vi.fn(), delayMs: 700 })

      scheduler.setBlocked(true)
      scheduler.schedule(snapshot('while running'))
      await vi.advanceTimersByTimeAsync(2000)
      expect(check).not.toHaveBeenCalled()

      scheduler.setBlocked(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(check).toHaveBeenCalledWith(snapshot('while running'))
      scheduler.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

type ControllerOptions = ConstructorParameters<typeof LiveDiagnosticsController>[0]

function controllerHarness(check: (...args: unknown[]) => Promise<readonly never[]>) {
  const state = {
    repoPath: firstSnapshot.repoPath,
    projectValid: true,
    selectedPath: firstSnapshot.relativePath,
    selectedFqcn: firstSnapshot.fullyQualifiedClassName,
    selectedSource: firstSnapshot.source,
    liveDiagnosticsError: null,
    testResult: null,
  } as unknown as AppState
  const setEditorIssues = vi.fn()
  const renderResult = vi.fn()
  const controller = new LiveDiagnosticsController({
    state,
    backend: { checkProblemDiagnostics: check },
    testRun: () => ({ resultSource: null, isResultSourceCurrent: () => false }),
    setEditorIssues,
    renderResult,
    isActive: () => true,
  } as unknown as ControllerOptions)
  const edit = (source: string): void => {
    state.selectedSource = source
    controller.scheduleLiveDiagnostics()
  }
  const settle = async (): Promise<void> => {
    await vi.advanceTimersByTimeAsync(700)
    await vi.runOnlyPendingTimersAsync()
  }
  return { controller, state, setEditorIssues, renderResult, edit, settle }
}

describe('LiveDiagnosticsController result rendering', () => {
  it('updates editor issues without rebuilding results after clean checks', async () => {
    vi.useFakeTimers()
    try {
      const check = vi.fn().mockResolvedValue([])
      const h = controllerHarness(check)

      h.edit('class Q1 { }')
      await h.settle()
      h.edit('class Q1 { int x; }')
      await h.settle()

      expect(check).toHaveBeenCalledTimes(2)
      expect(h.setEditorIssues).toHaveBeenCalledTimes(2)
      expect(h.setEditorIssues).toHaveBeenLastCalledWith([], { reveal: false })
      expect(h.renderResult).not.toHaveBeenCalled()
      h.controller.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders a check failure and its recovery once each', async () => {
    vi.useFakeTimers()
    try {
      const check = vi.fn()
        .mockRejectedValueOnce(new Error('compiler offline'))
        .mockResolvedValue([])
      const h = controllerHarness(check)

      h.edit('class Q1 { }')
      await h.settle()
      expect(h.state.liveDiagnosticsError).toBe('compiler offline')
      expect(h.renderResult).toHaveBeenCalledTimes(1)
      expect(h.setEditorIssues).not.toHaveBeenCalled()

      h.edit('class Q1 { int x; }')
      expect(h.state.liveDiagnosticsError).toBeNull()
      expect(h.renderResult).toHaveBeenCalledTimes(2)

      await h.settle()
      expect(h.setEditorIssues).toHaveBeenCalledTimes(1)
      expect(h.renderResult).toHaveBeenCalledTimes(2)
      h.controller.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears an error that is still shown when a check succeeds', async () => {
    vi.useFakeTimers()
    try {
      const h = controllerHarness(vi.fn().mockResolvedValue([]))

      h.edit('class Q1 { }')
      h.state.liveDiagnosticsError = 'compiler offline'
      await h.settle()

      expect(h.state.liveDiagnosticsError).toBeNull()
      expect(h.setEditorIssues).toHaveBeenCalledTimes(1)
      expect(h.renderResult).toHaveBeenCalledTimes(1)
      h.controller.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
