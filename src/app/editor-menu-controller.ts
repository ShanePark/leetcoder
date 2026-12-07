import type { EditorContextMenuRequest } from '../editor'
import { clampContextMenuPosition } from './layout'

interface EditorMenuControllerOptions {
  root: HTMLElement
  isBusy: () => boolean
  duplicate: () => void
  discardChanges: () => void
  deleteFile: () => void
  focusEditor: () => void
}

/** Own the code editor's right-click menu, which replaces the webview's own. */
export class EditorMenuController {
  private readonly menu: HTMLElement
  private readonly listeners: Array<() => void> = []
  private request: EditorContextMenuRequest | null = null

  constructor(private readonly options: EditorMenuControllerOptions) {
    this.menu = this.element('#editor-context-menu')
  }

  bindEvents(): void {
    this.bindAction('#editor-context-actions-action', (request) => request.showContextActions?.())
    this.bindAction('#editor-cut-action', (request) => request.cut?.())
    this.bindAction('#editor-copy-action', (request) => request.copy?.())
    this.bindAction('#editor-paste-action', (request) => request.paste())
    this.bindAction('#editor-select-all-action', (request) => request.selectAll())
    this.bindAction('#editor-rename-action', (request) => request.rename?.())
    this.bindAction('#editor-run-action', (request) => request.run?.())
    this.bindAction('#editor-duplicate-action', () => this.options.duplicate())
    this.bindAction('#editor-discard-action', () => this.options.discardChanges())
    this.bindAction('#editor-delete-action', () => this.options.deleteFile())
    this.listen(window, 'pointerdown', (event) => {
      if (this.request && !this.menu.contains(event.target as Node | null)) this.close()
    })
    this.listen(window, 'keydown', (event) => {
      if (!this.request || (event as KeyboardEvent).key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      this.close()
      this.options.focusEditor()
    })
  }

  open(request: EditorContextMenuRequest): void {
    this.request = request
    const busy = this.options.isBusy()
    // Deliberately mixed, as Java IDEs do: Rename is greyed out when it does not apply, the rest are hidden.
    this.element('#editor-context-actions-action').hidden = !request.showContextActions
    this.element('#editor-cut-action').hidden = !request.cut
    this.element('#editor-copy-action').hidden = !request.copy
    this.element<HTMLButtonElement>('#editor-rename-action').disabled = !request.rename
    const run = this.element<HTMLButtonElement>('#editor-run-action')
    run.hidden = !request.run
    run.disabled = busy
    run.textContent = request.testMethod ? `Run '${request.testMethod}()'` : 'Run All Tests'
    this.element<HTMLButtonElement>('#editor-duplicate-action').disabled = busy
    this.element<HTMLButtonElement>('#editor-discard-action').disabled = busy
    this.element<HTMLButtonElement>('#editor-delete-action').disabled = busy
    this.menu.hidden = false
    const position = clampContextMenuPosition(
      request.x,
      request.y,
      this.menu.offsetWidth,
      this.menu.offsetHeight,
    )
    this.menu.style.left = `${position.x}px`
    this.menu.style.top = `${position.y}px`
    // Not the first item: a stray Enter or Space would cut code.
    this.menu.focus()
  }

  close(): void {
    this.request = null
    this.menu.hidden = true
  }

  dispose(): void {
    for (const remove of this.listeners.splice(0)) remove()
  }

  private bindAction(selector: string, run: (request: EditorContextMenuRequest) => void): void {
    this.listen(this.element(selector), 'click', () => {
      const request = this.request
      if (!request) return
      this.close()
      this.options.focusEditor()
      run(request)
    })
  }

  private listen(target: EventTarget, type: string, listener: (event: Event) => void): void {
    // Capture, so Escape closes only this menu before the app's own handlers run.
    target.addEventListener(type, listener, true)
    this.listeners.push(() => target.removeEventListener(type, listener, true))
  }

  private element<T extends HTMLElement>(selector: string): T {
    const element = this.options.root.querySelector<T>(selector)
    if (!element) throw new Error(`Missing editor element: ${selector}`)
    return element
  }
}
