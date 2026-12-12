import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BOTTOM_PANEL_HEIGHT_KEY,
  GIT_FILE_LIST_WIDTH_KEY,
  SIDEBAR_COLLAPSED_KEY,
  SIDEBAR_WIDTH_KEY,
  MIN_BOTTOM_PANEL_HEIGHT,
  MIN_GIT_FILE_LIST_WIDTH,
  MIN_SIDEBAR_WIDTH,
} from '../../../src/app/layout'
import { PaneLayoutController } from '../../../src/app/pane-layout'

type Listener = (event: Event) => void

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<Listener>>()

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set<Listener>()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type: string, event: object = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event as Event)
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

class FakeElement extends FakeEventTarget {
  readonly style = {
    values: new Map<string, string>(),
    setProperty: (name: string, value: string): void => {
      this.style.values.set(name, value)
    },
  }
  readonly attributes = new Map<string, string>()
  readonly classList = {
    values: new Set<string>(),
    add: (name: string): void => {
      this.classList.values.add(name)
    },
    remove: (name: string): void => {
      this.classList.values.delete(name)
    },
    contains: (name: string): boolean => this.classList.values.has(name),
    toggle: (name: string, force: boolean): void => {
      if (force) this.classList.values.add(name)
      else this.classList.values.delete(name)
    },
  }
  hidden = false
  clientWidth = 0
  clientHeight = 0
  pointerCaptureId: number | null = null

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  setPointerCapture(pointerId: number): void {
    this.pointerCaptureId = pointerId
  }
}

class FakeRoot extends FakeElement {
  private readonly elements = new Map<string, FakeElement>()

  register(selector: string, element = new FakeElement()): FakeElement {
    this.elements.set(selector, element)
    return element
  }

  querySelector<T extends Element>(selector: string): T | null {
    return (this.elements.get(selector) ?? null) as T | null
  }
}

class MemoryStorage {
  readonly values = new Map<string, string>()

  getItem(key: string): string | null {
    return this.values.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value)
  }
}

class FakeWindow extends FakeEventTarget {
  innerWidth = 1200
  innerHeight = 900
}

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')

function pointerEvent(values: Partial<{ button: number; clientX: number; clientY: number; pointerId: number }> = {}): PointerEvent {
  return {
    button: 0,
    clientX: 0,
    clientY: 0,
    pointerId: 1,
    preventDefault: vi.fn(),
    ...values,
  } as unknown as PointerEvent
}

function keyboardEvent(key: string, shiftKey = false): KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> } {
  return {
    key,
    shiftKey,
    preventDefault: vi.fn(),
  } as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> }
}

function createRoot(): {
  root: FakeRoot
  bottomPanel: FakeElement
  bottomHandle: FakeElement
  gitWorkspace: FakeElement
  gitSplitter: FakeElement
  workspace: FakeElement
  sidebarSplitter: FakeElement
} {
  const root = new FakeRoot()
  const bottomPanel = root.register('#bottom-panel')
  const bottomHandle = root.register('#bottom-panel-resize-handle')
  const gitWorkspace = root.register('.git-workspace')
  const gitSplitter = root.register('#git-splitter')
  const workspace = root.register('.workspace')
  const sidebarSplitter = root.register('#sidebar-splitter')
  gitWorkspace.clientWidth = 900
  workspace.clientWidth = 1000
  return {
    root,
    bottomPanel,
    bottomHandle,
    gitWorkspace,
    gitSplitter,
    workspace,
    sidebarSplitter,
  }
}

let fakeWindow: FakeWindow

beforeEach(() => {
  fakeWindow = new FakeWindow()
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: fakeWindow,
  })
})

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, 'window', originalWindowDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'window')
  }
})

describe('PaneLayoutController', () => {
  it('loads dimensions and applies CSS variables and separator ARIA values', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    storage.setItem(BOTTOM_PANEL_HEIGHT_KEY, '320')
    storage.setItem(GIT_FILE_LIST_WIDTH_KEY, '340')
    storage.setItem(SIDEBAR_WIDTH_KEY, '280')

    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    controller.apply()

    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('320px')
    expect(elements.bottomHandle.attributes.get('aria-valuenow')).toBe('320')
    expect(elements.gitWorkspace.style.values.get('--git-file-list-width')).toBe('340px')
    expect(elements.gitSplitter.attributes.get('aria-valuenow')).toBe('340')
    expect(elements.workspace.style.values.get('--sidebar-width')).toBe('280px')
    expect(elements.sidebarSplitter.attributes.get('aria-valuenow')).toBe('280')
  })

  it('collapses the sidebar, keeps its width, and persists the state', () => {
    const elements = createRoot()
    const sidebar = elements.root.register('.sidebar')
    const storage = new MemoryStorage()
    storage.setItem(SIDEBAR_WIDTH_KEY, '300')
    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    controller.apply()

    expect(controller.sidebarCollapsed).toBe(false)
    expect(sidebar.hidden).toBe(false)

    controller.setSidebarCollapsed(true)
    expect(controller.sidebarCollapsed).toBe(true)
    expect(elements.workspace.classList.contains('is-sidebar-collapsed')).toBe(true)
    expect(sidebar.hidden).toBe(true)
    expect(elements.sidebarSplitter.hidden).toBe(true)
    expect(storage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('collapsed')

    const restored = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    expect(restored.sidebarCollapsed).toBe(true)
    restored.setSidebarCollapsed(false)
    expect(elements.workspace.classList.contains('is-sidebar-collapsed')).toBe(false)
    expect(sidebar.hidden).toBe(false)
    expect(elements.sidebarSplitter.hidden).toBe(false)
    expect(elements.workspace.style.values.get('--sidebar-width')).toBe('300px')
    expect(storage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('expanded')
    controller.destroy()
    restored.destroy()
  })

  it('reclamps dimensions to resized workspaces and persists changed values', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    storage.setItem(BOTTOM_PANEL_HEIGHT_KEY, '600')
    storage.setItem(GIT_FILE_LIST_WIDTH_KEY, '600')
    storage.setItem(SIDEBAR_WIDTH_KEY, '500')
    fakeWindow.innerHeight = 300
    elements.gitWorkspace.clientWidth = 500
    elements.workspace.clientWidth = 700

    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    controller.refresh()

    expect(storage.getItem(BOTTOM_PANEL_HEIGHT_KEY)).toBe('600')
    expect(elements.bottomHandle.attributes.get('aria-valuenow')).toBe('180')
    expect(storage.getItem(GIT_FILE_LIST_WIDTH_KEY)).toBe('217')
    expect(storage.getItem(SIDEBAR_WIDTH_KEY)).toBe('332')
    expect(elements.gitSplitter.attributes.get('aria-valuemax')).toBe('217')
    expect(elements.sidebarSplitter.attributes.get('aria-valuemax')).toBe('332')
  })

  it('handles pointer and keyboard resizing, then removes every listener on destroy', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })

    elements.bottomHandle.dispatch('pointerdown', pointerEvent({ clientY: 500 }))
    fakeWindow.dispatch('pointermove', pointerEvent({ clientY: 400 }))
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('380px')
    expect(elements.root.classList.contains('is-resizing-panel')).toBe(true)
    fakeWindow.dispatch('pointerup')
    expect(storage.getItem(BOTTOM_PANEL_HEIGHT_KEY)).toBe('380')
    expect(elements.root.classList.contains('is-resizing-panel')).toBe(false)

    elements.gitSplitter.dispatch('keydown', keyboardEvent('Home'))
    expect(storage.getItem(GIT_FILE_LIST_WIDTH_KEY)).toBe(String(MIN_GIT_FILE_LIST_WIDTH))
    expect(elements.gitSplitter.attributes.get('aria-valuenow')).toBe(String(MIN_GIT_FILE_LIST_WIDTH))

    elements.sidebarSplitter.dispatch('pointerdown', pointerEvent({ clientX: 100 }))
    fakeWindow.dispatch('pointermove', pointerEvent({ clientX: 300 }))
    fakeWindow.dispatch('blur')
    expect(elements.root.classList.contains('is-resizing-sidebar')).toBe(false)
    expect(storage.getItem(SIDEBAR_WIDTH_KEY)).toBe('448')

    expect(fakeWindow.listenerCount('resize')).toBe(1)
    controller.destroy()
    expect(fakeWindow.listenerCount('resize')).toBe(0)
    expect(fakeWindow.listenerCount('pointermove')).toBe(0)
    expect(elements.bottomHandle.listenerCount('pointerdown')).toBe(0)
    elements.bottomHandle.dispatch('pointerdown', pointerEvent({ clientY: 500 }))
    fakeWindow.dispatch('pointermove', pointerEvent({ clientY: 200 }))
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('380px')
  })

  it('keeps the editor workspace height when End maximizes the bottom panel', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    fakeWindow.innerHeight = 640
    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })

    elements.bottomHandle.dispatch('keydown', keyboardEvent('End'))
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('384px')
    expect(elements.bottomHandle.attributes.get('aria-valuenow')).toBe('384')
    expect(elements.bottomHandle.attributes.get('aria-valuemax')).toBe('384')
    expect(storage.getItem(BOTTOM_PANEL_HEIGHT_KEY)).toBe('384')

    fakeWindow.innerHeight = 900
    elements.bottomHandle.dispatch('keydown', keyboardEvent('End'))
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('640px')
    expect(elements.bottomHandle.attributes.get('aria-valuemax')).toBe('640')
    expect(storage.getItem(BOTTOM_PANEL_HEIGHT_KEY)).toBe('640')
    controller.destroy()
  })

  it('reclamps the bottom panel when the window shrinks to the smallest height', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    storage.setItem(BOTTOM_PANEL_HEIGHT_KEY, '640')
    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    controller.apply()
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('640px')
    expect(elements.bottomHandle.attributes.get('aria-valuemax')).toBe('640')

    fakeWindow.innerHeight = 640
    fakeWindow.dispatch('resize')
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('384px')
    expect(elements.bottomHandle.attributes.get('aria-valuenow')).toBe('384')
    expect(elements.bottomHandle.attributes.get('aria-valuemax')).toBe('384')
    expect(storage.getItem(BOTTOM_PANEL_HEIGHT_KEY)).toBe('384')

    fakeWindow.innerHeight = 900
    fakeWindow.dispatch('resize')
    expect(elements.bottomPanel.style.values.get('--bottom-panel-height')).toBe('384px')
    expect(elements.bottomHandle.attributes.get('aria-valuemax')).toBe('640')
    controller.destroy()
  })

  it('uses minimum values when a workspace cannot fit the preferred pane', () => {
    const elements = createRoot()
    const storage = new MemoryStorage()
    storage.setItem(BOTTOM_PANEL_HEIGHT_KEY, '1')
    storage.setItem(GIT_FILE_LIST_WIDTH_KEY, '1')
    storage.setItem(SIDEBAR_WIDTH_KEY, '1')
    elements.gitWorkspace.clientWidth = 200
    elements.workspace.clientWidth = 400

    const controller = new PaneLayoutController(elements.root as unknown as HTMLElement, { storage: storage as unknown as Storage })
    controller.refresh()

    expect(elements.bottomHandle.attributes.get('aria-valuenow')).toBe(String(MIN_BOTTOM_PANEL_HEIGHT))
    expect(elements.gitSplitter.attributes.get('aria-valuenow')).toBe(String(MIN_GIT_FILE_LIST_WIDTH))
    expect(elements.sidebarSplitter.attributes.get('aria-valuenow')).toBe(String(MIN_SIDEBAR_WIDTH))
  })
})
