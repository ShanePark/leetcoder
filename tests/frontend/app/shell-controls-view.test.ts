import { afterEach, describe, expect, it, vi } from 'vitest'

import { createGitState } from '../../../src/app/git-controller'
import { ShellControlsView } from '../../../src/app/shell-controls-view'
import type { AppState } from '../../../src/app/types'

vi.mock('../../../src/icons', () => ({
  iconFor: (name: string, className: string) => ({ icon: name, className }),
}))

class FakeTabElement {
  hidden = false
  tabIndex = 0
  private readonly classes = new Set<string>()
  private readonly attributes = new Map<string, string>()
  readonly classList = {
    toggle: (name: string, force: boolean): void => {
      if (force) this.classes.add(name)
      else this.classes.delete(name)
    },
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
}

function tabsRoot(): { root: HTMLElement; element: (selector: string) => FakeTabElement } {
  const elements = new Map(
    [
      '#tests-tab', '#review-tab', '#git-tab', '#tests-panel', '#review-panel', '#git-panel', '#run-test', '#run-selected-test', '#git-tab-indicator', '#tests-tab-indicator',
      '#sidebar-problems-tab', '#sidebar-description-tab', '#sidebar-problems-panel', '#sidebar-description-panel',
      '#sidebar-toggle',
    ]
      .map((selector) => [selector, new FakeTabElement()]),
  )
  const root = {
    querySelector: (selector: string) => elements.get(selector) ?? null,
  } as unknown as HTMLElement
  return { root, element: (selector) => elements.get(selector)! }
}

describe('sidebar tabs', () => {
  it('selects one tab, keeps only its panel visible, and leaves the other tab out of the tab order', () => {
    const { root, element } = tabsRoot()
    const controls = new ShellControlsView({
      root,
      state: { bottomPanelTab: 'tests', git: createGitState() } as AppState,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
    })

    controls.renderSidebarTabs('description', false, true)
    expect(element('#sidebar-description-tab').getAttribute('aria-selected')).toBe('true')
    expect(element('#sidebar-description-tab').tabIndex).toBe(0)
    expect(element('#sidebar-problems-tab').getAttribute('aria-selected')).toBe('false')
    expect(element('#sidebar-problems-tab').tabIndex).toBe(-1)
    expect(element('#sidebar-description-panel').hidden).toBe(false)
    expect(element('#sidebar-problems-panel').hidden).toBe(true)

    controls.renderSidebarTabs('problems', false, true)
    expect(element('#sidebar-problems-tab').getAttribute('aria-selected')).toBe('true')
    expect(element('#sidebar-problems-tab').tabIndex).toBe(0)
    expect(element('#sidebar-description-tab').tabIndex).toBe(-1)
    expect(element('#sidebar-problems-panel').hidden).toBe(false)
    expect(element('#sidebar-description-panel').hidden).toBe(true)
    expect(element('#sidebar-description-tab').disabled).toBe(false)

    controls.renderSidebarTabs('problems', false, false)
    expect(element('#sidebar-description-tab').disabled).toBe(true)
    expect(element('#sidebar-description-tab').title).toContain('description')
    expect(element('#sidebar-problems-tab').disabled).toBeFalsy()
  })

  it('presses the header toggle only while the Problems tab is on screen', () => {
    const { root, element } = tabsRoot()
    const controls = new ShellControlsView({
      root,
      state: { bottomPanelTab: 'tests', git: createGitState() } as AppState,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
    })
    const pressed = (): string | null => element('#sidebar-toggle').getAttribute('aria-pressed')

    controls.renderSidebarTabs('problems', false, true)
    expect(pressed()).toBe('true')
    controls.renderSidebarTabs('description', false, true)
    expect(pressed()).toBe('false')
    controls.renderSidebarTabs('problems', true, true)
    expect(pressed()).toBe('false')
  })
})

describe('bottom panel tabs', () => {
  it('shows the Git change indicator on either tab only while work is pending', () => {
    const { root, element } = tabsRoot()
    const state = { bottomPanelTab: 'tests', git: createGitState() } as AppState
    const controls = new ShellControlsView({
      root,
      state,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
    })
    const indicator = element('#git-tab-indicator')

    controls.renderBottomPanelTabs()
    expect(indicator.hidden).toBe(true)

    state.git.loadedRepoPath = '/repo'
    state.git.unpushedCommitCount = 1
    controls.renderBottomPanelTabs()
    expect(element('#git-tab').getAttribute('aria-selected')).toBe('false')
    expect(indicator.hidden).toBe(false)

    state.bottomPanelTab = 'git'
    controls.renderBottomPanelTabs()
    expect(element('#git-tab').getAttribute('aria-selected')).toBe('true')
    expect(indicator.hidden).toBe(false)

    state.git.unpushedCommitCount = 0
    controls.renderBottomPanelTabs()
    expect(indicator.hidden).toBe(true)
  })

  it('shows only the selected panel of the three, and both run buttons only with Tests', () => {
    const { root, element } = tabsRoot()
    const state = { bottomPanelTab: 'review', git: createGitState(), selectedFqcn: 'easy.Q1TwoSum' } as AppState
    const controls = new ShellControlsView({
      root,
      state,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
      testMethodAtCursor: () => 'returnsPair',
      rerunTestMethod: () => null,
    })

    controls.renderBottomPanelTabs()
    expect(element('#review-tab').getAttribute('aria-selected')).toBe('true')
    expect(element('#review-tab').tabIndex).toBe(0)
    expect(element('#tests-tab').tabIndex).toBe(-1)
    expect(element('#git-tab').tabIndex).toBe(-1)
    expect(element('#review-panel').hidden).toBe(false)
    expect(element('#tests-panel').hidden).toBe(true)
    expect(element('#git-panel').hidden).toBe(true)
    expect(element('#run-test').hidden).toBe(true)
    expect(element('#run-selected-test').hidden).toBe(true)

    state.bottomPanelTab = 'tests'
    controls.renderBottomPanelTabs()
    expect(element('#review-panel').hidden).toBe(true)
    expect(element('#tests-panel').hidden).toBe(false)
    expect(element('#run-test').hidden).toBe(false)
    expect(element('#run-selected-test').hidden).toBe(false)

    state.bottomPanelTab = 'git'
    controls.renderBottomPanelTabs()
    expect(element('#git-panel').hidden).toBe(false)
    expect(element('#run-test').hidden).toBe(true)
    expect(element('#run-selected-test').hidden).toBe(true)
    expect(element('#tests-tab-indicator').hidden).toBe(true)

    // A run started from another tab shows its progress on the Tests tab and keeps Stop at hand.
    state.testRun = { status: 'running' } as AppState['testRun']
    controls.renderBottomPanelTabs()
    expect(element('#git-panel').hidden).toBe(false)
    expect(element('#tests-tab-indicator').hidden).toBe(false)
    expect(element('#run-test').hidden).toBe(false)
    expect(element('#run-selected-test').hidden).toBe(true)
  })
})

class FakeRunButton {
  disabled = false
  title = ''
  readonly attributes = new Map<string, string>()
  readonly label = { textContent: '' }
  readonly dataset: Record<string, string> = {}

  querySelector(): null {
    return null
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
}

describe('Run selected button', () => {
  function runSelected(state: Partial<AppState>, method: string | null, mac = false): FakeRunButton {
    const button = new FakeRunButton()
    const root = {
      querySelector: (selector: string) => selector === '#run-selected-test'
        ? button
        : selector === '#run-selected-label' ? button.label : null,
    } as unknown as HTMLElement
    const controls = new ShellControlsView({
      root,
      state: { busy: false, testRun: null, selectedFqcn: 'easy.Q1TwoSum', ...state } as AppState,
      pickerOpen: () => false,
      macPlatform: () => mac,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
      aiRequestKind: () => null,
      aiRequestReviewMode: () => null,
      aiTestStub: () => 'filled',
      aiCaseTestAvailable: () => false,
      testMethodAtCursor: () => method,
      rerunTestMethod: () => null,
    })
    controls.updateRunSelectedButton()
    return button
  }

  it('targets the @Test method at the cursor with the shortcut from the registry', () => {
    const button = runSelected({}, 'returnsPair')
    expect(button.disabled).toBe(false)
    expect(button.label.textContent).toBe('Run selected')
    expect(button.dataset.icon).toBe('play')
    expect(button.title).toBe('Run returnsPair() (Ctrl+Shift+R)')
    expect(button.attributes.get('aria-label')).toBe('Run returnsPair() (Ctrl+Shift+R)')
    expect(runSelected({}, 'returnsPair', true).title).toBe('Run returnsPair() (⌃⇧R)')
  })

  it('becomes Run all off a test method, as its shortcut does', () => {
    const offMethod = runSelected({}, null)
    expect(offMethod.disabled).toBe(false)
    expect(offMethod.label.textContent).toBe('Run all')
    expect(offMethod.dataset.icon).toBe('playAll')
    expect(offMethod.title).toBe('Run all tests (Ctrl+Shift+R)')
    expect(offMethod.attributes.get('aria-label')).toBe('Run all tests (Ctrl+Shift+R)')
  })

  it('is disabled with a reason without a problem file or while busy', () => {
    const noFile = runSelected({ selectedFqcn: null }, 'returnsPair')
    expect(noFile.disabled).toBe(true)
    expect(noFile.label.textContent).toBe('Run all')
    expect(noFile.title).toBe('Select a Java problem file to run')

    expect(runSelected({ busy: true }, 'returnsPair').disabled).toBe(true)
  })

  it('stays disabled during a run instead of becoming a second Stop button', () => {
    const button = runSelected({
      busy: true,
      testRun: { status: 'running', stopRequested: false } as AppState['testRun'],
    }, 'returnsPair')
    expect(button.disabled).toBe(true)
    expect(button.title).toBe('Wait for the current test run to finish')
    expect(button.attributes.get('aria-label')).toBe('Run returnsPair() (Ctrl+Shift+R)')
  })
})

class FakeControl extends FakeTabElement {
  disabled = false
  title = ''
  textContent = ''
  focusCalls = 0
  ownerDocument?: { activeElement: unknown }
  readonly dataset: Record<string, string> = {}

  querySelector(): null {
    return null
  }

  focus(): void {
    this.focusCalls += 1
  }
}

// Each refresh renders the tabs and then the run buttons, as the app's full render does.
describe('Run selected beside Run', () => {
  function runControls(selectedFqcn: string | null = 'easy.Q1TwoSum') {
    const elements = new Map<string, FakeControl>()
    const element = (selector: string): FakeControl =>
      elements.get(selector) ?? elements.set(selector, new FakeControl()).get(selector)!
    const state = { bottomPanelTab: 'tests', git: createGitState(), busy: false, testRun: null, selectedFqcn } as AppState
    const cursor = { method: null as string | null, rerun: null as string | null }
    const lookup = vi.fn(() => cursor.method)
    const controls = new ShellControlsView({
      root: { querySelector: element } as unknown as HTMLElement,
      state,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
      testMethodAtCursor: lookup,
      rerunTestMethod: () => cursor.rerun,
    })
    const refresh = (): void => {
      controls.renderBottomPanelTabs()
      controls.updateRunButtonState()
    }
    return { controls, state, cursor, lookup, element, refresh, selected: element('#run-selected-test') }
  }

  it('shows the cursor button only while it offers something Run does not', () => {
    const { controls, cursor, lookup, element, refresh, selected } = runControls()
    refresh()
    expect(element('#run-label').textContent).toBe('Run all')
    expect(selected.hidden).toBe(true)
    expect(selected.disabled).toBe(false)
    expect(lookup).toHaveBeenCalledTimes(1)

    // A cursor move alone refreshes the button; no app render is needed.
    cursor.method = 'returnsPair'
    controls.updateRunSelectedButton()
    expect(selected.hidden).toBe(false)
    expect(element('#run-selected-label').textContent).toBe('Run selected')

    cursor.method = null
    cursor.rerun = 'returnsPair'
    refresh()
    expect(element('#run-label').textContent).toBe('Rerun returnsPair()')
    expect(selected.hidden).toBe(false)
    expect(element('#run-selected-label').textContent).toBe('Run all')

    // Hidden while focused, it hands keyboard focus to Run.
    selected.ownerDocument = { activeElement: selected }
    cursor.rerun = null
    refresh()
    expect(selected.hidden).toBe(true)
    expect(element('#run-test').focusCalls).toBe(1)

    const noFile = runControls(null)
    noFile.cursor.method = 'returnsPair'
    noFile.refresh()
    expect(noFile.selected.hidden).toBe(true)
    expect(noFile.element('#run-test').title).toBe('Select a Java problem file to run')
  })

  it('keeps its visibility through a run while Run becomes Stop on any tab', () => {
    const { controls, state, cursor, lookup, element, refresh, selected } = runControls()
    cursor.method = 'returnsPair'
    refresh()
    expect(selected.hidden).toBe(false)

    state.bottomPanelTab = 'git'
    lookup.mockClear()
    controls.renderBottomPanelTabs()
    expect(selected.hidden).toBe(true)
    expect(element('#run-test').hidden).toBe(true)
    expect(lookup).not.toHaveBeenCalled()

    state.busy = true
    state.testRun = { status: 'running', stopRequested: false } as AppState['testRun']
    refresh()
    expect(element('#run-test').hidden).toBe(false)
    expect(element('#run-test').disabled).toBe(false)
    expect(element('#run-label').textContent).toBe('Stop')
    expect(selected.hidden).toBe(true)

    state.bottomPanelTab = 'tests'
    controls.renderBottomPanelTabs()
    expect(selected.hidden).toBe(false)
    expect(selected.disabled).toBe(true)

    // Off a test it stays hidden through the run instead of joining Stop.
    cursor.method = null
    controls.updateRunSelectedButton()
    expect(selected.hidden).toBe(true)

    state.busy = false
    state.testRun = null
    refresh()
    expect(element('#run-label').textContent).toBe('Run all')
    expect(selected.hidden).toBe(true)
  })

  it('leaves the label alone while the cursor moves between tests', () => {
    const { controls, cursor, element, selected } = runControls()
    cursor.method = 'returnsPair'
    controls.updateRunSelectedButton()
    const write = vi.fn()
    Object.defineProperty(element('#run-selected-label'), 'textContent', { get: () => 'Run selected', set: write })
    cursor.method = 'handlesEmpty'
    controls.updateRunSelectedButton()
    expect(write).not.toHaveBeenCalled()
    expect(selected.title).toBe('Run handlesEmpty() (Ctrl+Shift+R)')
  })
})

class FakeAiButton {
  hidden = false
  disabled = false
  title = ''
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  children: unknown[] = []
  renders = 0

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  replaceChildren(...nodes: unknown[]): void {
    this.children = nodes
    this.renders += 1
  }
}

describe('AI action buttons', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function aiRoot(): { root: HTMLElement; review: FakeAiButton; generate: FakeAiButton } {
    const review = new FakeAiButton()
    const generate = new FakeAiButton()
    const elements = new Map<string, unknown>([['#ai-review-code', review], ['#ai-generate-tests', generate]])
    const root = { querySelector: (selector: string) => elements.get(selector) ?? null } as unknown as HTMLElement
    return { root, review, generate }
  }

  it('shows an icon and a caption that follows the mode, rebuilt only when either changes', () => {
    vi.stubGlobal('document', { createElement: () => ({ className: '', textContent: '' }) })
    const { root, review, generate } = aiRoot()
    const problem = {
      frontendId: '1',
      content: '<p>Example</p>',
    } as AppState['dailyProblem']
    const state = {
      selectedPath: 'src/Q1TwoSum.java',
      selectedSource: 'class Q1TwoSum {\n    int solve() {\n        return 0;\n    }\n}',
      busy: false,
      dailyProblem: problem,
    } as AppState
    let stub: 'bare' | 'filled' = 'bare'
    const controls = new ShellControlsView({
      root,
      state,
      pickerOpen: () => false,
      macPlatform: () => false,
      invalidatePendingNavigation: () => {},
      aiRequestPath: () => null,
      aiRequestKind: () => null,
      aiRequestReviewMode: () => null,
      aiTestStub: () => stub,
      aiCaseTestAvailable: () => true,
    })

    controls.updateAiButton()
    expect(review.children).toEqual([
      { icon: 'review', className: 'button-icon' },
      { className: 'ai-action-label', textContent: 'AI review' },
    ])
    expect(review.attributes.get('aria-label')).toBe('Review code with AI')
    expect(generate.children).toEqual([
      { icon: 'sparkles', className: 'button-icon' },
      { className: 'ai-action-label', textContent: 'Fill test' },
    ])

    controls.updateAiButton()
    expect(generate.renders).toBe(1)

    stub = 'filled'
    controls.updateAiButton()
    expect(generate.renders).toBe(2)
    expect(generate.children).toEqual([
      { icon: 'circlePlus', className: 'button-icon' },
      { className: 'ai-action-label', textContent: 'Add case' },
    ])
    expect(generate.attributes.get('aria-label')).toBe('Add a failing case with AI')

    state.selectedSource = 'class Q1TwoSum {\n    int solve() {\n        // later\n    }\n}'
    controls.updateAiButton()
    expect(review.children).toEqual([
      { icon: 'lightbulb', className: 'button-icon' },
      { className: 'ai-action-label', textContent: 'AI help' },
    ])
    expect(review.attributes.get('aria-label')).toBe('Get hints from AI')
  })
})
