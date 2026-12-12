import {
  errorMessage,
  type AiModelList,
  type AiProviderId,
  type AiResponseLanguage,
  type AiUsageSummary,
  type BackendClient,
} from '../backend'
import {
  renderLlmClearKeyDialog,
  renderLlmKey,
  renderLlmModels,
  renderLlmModelsStatus,
  renderLlmUsage,
  LLM_USAGE_PERIODS,
  type LlmKeyViewModel,
  type LlmUsagePeriod,
} from './llm-settings-view'
import {
  AI_PROVIDERS, AI_PROVIDER_NAMES, AI_TEST_PROVIDER_STORAGE_KEY, keyControlId, readPreferredTestProvider,
  modelProvider, readTestModelIds, saveTestModelId, migrateTestModelPreferences,
} from './ai-providers'

export { LLM_MODEL_STORAGE_KEY } from './ai-providers'

export type LlmSettingsBackend = Pick<
  BackendClient,
  'aiStatus' | 'aiSaveKey' | 'aiClearKey' | 'aiTestKey' | 'aiListModels' | 'aiUsage'
>

export interface LlmSettingsControllerOptions {
  root: HTMLElement
  backend: LlmSettingsBackend
  storage?: Storage
}

/** Not provider-scoped: it is the user's language, whichever provider answers. */
export const LLM_RESPONSE_LANGUAGE_STORAGE_KEY = 'leetcoder.llm-response-language'

const RESPONSE_LANGUAGES: readonly AiResponseLanguage[] = ['english', 'korean']
const AI_SETTINGS_SECTIONS = ['settings', 'usage'] as const
type AiSettingsSection = (typeof AI_SETTINGS_SECTIONS)[number]
const KEY_EDITOR_CONTROLS = ['api-key', 'toggle-key', 'save-key', 'cancel-replace-key'] as const

/** Row bounds are read once at the start, so the preview transforms cannot move the drop target. */
interface ProviderDrag {
  provider: AiProviderId
  pointerId: number
  startY: number
  own: DOMRect
  other: DOMRect
}

function tabFromKey<T>(tabs: readonly T[], current: T, key: string): T | undefined {
  const index = tabs.indexOf(current)
  switch (key) {
    case 'ArrowLeft': return tabs[(index + tabs.length - 1) % tabs.length]
    case 'ArrowRight': return tabs[(index + 1) % tabs.length]
    case 'Home': return tabs[0]
    case 'End': return tabs[tabs.length - 1]
    default: return undefined
  }
}

/** The language reviews are written in. English unless another supported one is stored. */
export function readLlmResponseLanguage(storage: Storage | undefined): AiResponseLanguage {
  const stored = storage?.getItem(LLM_RESPONSE_LANGUAGE_STORAGE_KEY)
  return RESPONSE_LANGUAGES.find((language) => language === stored) ?? 'english'
}

/** The model last chosen for a review, kept apart from the test generation pin. */
export const LLM_REVIEW_MODEL_STORAGE_KEY = 'leetcoder.llm-review-model.anthropic'

/** The model last chosen for a review, or null when none was chosen yet. */
export function readReviewLlmModel(storage: Storage | undefined): string | null {
  return storage?.getItem(LLM_REVIEW_MODEL_STORAGE_KEY) || null
}

export function saveReviewLlmModel(storage: Storage | undefined, modelId: string): void {
  storage?.setItem(LLM_REVIEW_MODEL_STORAGE_KEY, modelId)
}

/** Ascending local-time starts, ending with the bucket holding `now`. Weeks start on Monday. */
export function llmUsageBucketStarts(period: LlmUsagePeriod, now: Date): number[] {
  const year = now.getFullYear()
  const month = now.getMonth()
  const date = now.getDate()
  const starts = (count: number, startOf: (back: number) => Date): number[] =>
    Array.from({ length: count }, (_, index) => startOf(count - 1 - index).getTime())
  if (period === 'day') {
    return starts(14, (back) => new Date(year, month, date - back))
  }
  const monday = date - (now.getDay() + 6) % 7
  return starts(8, (back) => new Date(year, month, monday - 7 * back))
}

interface ProviderState extends LlmKeyViewModel {
  statusRequest: number
}

function initialProviderState(): ProviderState {
  return {
    configured: null, statusLoading: true, statusRequest: 0,
    operation: null, message: null, revealed: false, editing: false,
  }
}

export class LlmSettingsController {
  private readonly root: HTMLElement
  private readonly backend: LlmSettingsBackend
  private readonly storage: Storage | undefined
  private readonly listeners: Array<() => void> = []
  private disposed = false

  private readonly keys: Record<AiProviderId, ProviderState> = {
    anthropic: initialProviderState(),
    openai: initialProviderState(),
  }
  private clearProvider: AiProviderId | null = null
  private providerDrag: ProviderDrag | null = null
  private aiSection: AiSettingsSection = 'settings'

  private modelList: AiModelList | null = null
  private modelsLoading = false
  private modelsFailure: string | null = null
  private modelsRequest = 0

  private usage: AiUsageSummary | null = null
  private usagePeriod: LlmUsagePeriod = 'day'
  private usageDataPeriod: LlmUsagePeriod = 'day'
  private selectedBucketStart: number | null = null
  private usageFailure: string | null = null
  private usageRequest = 0

  constructor(options: LlmSettingsControllerOptions) {
    this.root = options.root
    this.backend = options.backend
    this.storage = options.storage
    migrateTestModelPreferences(this.storage)
    this.bindEvents()
    for (const provider of AI_PROVIDERS) this.renderKey(provider)
    this.renderProviderPriority()
    this.renderAiSection()
    this.languageSelect().value = readLlmResponseLanguage(this.storage)
  }

  async activate(): Promise<void> {
    if (this.disposed) {
      return
    }
    void this.loadUsage()
    await Promise.all(AI_PROVIDERS.map((provider) => this.loadStatus(provider)))
    if (this.disposed) return
    if (this.configured === true) {
      void this.loadModels(true)
    } else if (this.configured === false) {
      this.resetModels()
    }
  }

  /** A generation may have added a usage record. Nothing is shown to update otherwise. */
  refreshUsageIfVisible(): void {
    if (this.disposed || this.element('#settings-dialog').hidden || this.element('#settings-llm-panel').hidden) {
      return
    }
    void this.loadUsage()
  }

  dialogClosed(): void {
    if (this.disposed) {
      return
    }
    this.clearProviderDrag()
    this.resetKeyEditors()
    this.renderAiSection()
  }

  private resetKeyEditor(provider: AiProviderId): void {
    const state = this.keys[provider]
    this.keyInput(provider).value = ''
    state.revealed = false
    state.editing = false
    state.message = null
    this.renderKey(provider)
  }

  private resetKeyEditors(): void {
    for (const provider of AI_PROVIDERS) this.resetKeyEditor(provider)
    this.closeClearDialog(false)
  }

  handleEscape(): boolean {
    if (this.clearProvider !== null) {
      this.closeClearDialog(true)
      return true
    }
    if (this.providerDrag !== null) {
      this.clearProviderDrag()
      return true
    }
    const editing = AI_PROVIDERS.filter((provider) => this.keys[provider].editing)
    if (editing.length === 0) return false
    const active = this.root.ownerDocument.activeElement
    const focused = editing.find((provider) =>
      KEY_EDITOR_CONTROLS.some((control) => this.keyControl(provider, control) === active)) ?? editing[0]
    for (const provider of editing) this.resetKeyEditor(provider)
    this.keyControl(focused, this.keys[focused].configured ? 'replace-key' : 'connect-key').focus()
    return true
  }

  dispose(): void {
    this.disposed = true
    this.clearProviderDrag()
    for (const remove of this.listeners.splice(0)) {
      remove()
    }
  }

  private bindEvents(): void {
    for (const provider of AI_PROVIDERS) {
      const listen = (control: string, callback: () => void) => {
        this.listen(this.keyControl(provider, control), 'click', callback)
      }
      this.listen(this.keyInput(provider), 'keydown', (event) => {
        if ((event as KeyboardEvent).key === 'Enter') {
          event.preventDefault()
          void this.saveKey(provider)
        }
      })
      listen('toggle-key', () => {
        const state = this.keys[provider]
        state.revealed = !state.revealed
        this.renderKey(provider)
      })
      listen('connect-key', () => this.editKey(provider))
      listen('replace-key', () => this.editKey(provider))
      listen('save-key', () => { void this.saveKey(provider) })
      listen('test-key', () => { void this.testKey(provider) })
      listen('cancel-replace-key', () => this.cancelKeyEdit(provider))
      listen('clear-key', () => this.openClearDialog(provider))
    }
    this.listen(this.element('#clear-llm-key-form'), 'submit', (event) => {
      event.preventDefault()
      void this.confirmClearKey()
    })
    this.listen(this.element('#cancel-clear-llm-key'), 'click', () => {
      this.closeClearDialog(true)
    })
    this.listen(this.element('#clear-llm-key-dialog'), 'pointerdown', (event) => {
      if (event.target === event.currentTarget) {
        this.closeClearDialog(true)
      }
    })
    for (const provider of AI_PROVIDERS) {
      const select = this.element<HTMLSelectElement>(keyControlId(provider, 'model-select'))
      this.listen(select, 'change', () => this.selectModel(provider, select.value))
    }
    this.listen(this.languageSelect(), 'change', () => {
      this.selectResponseLanguage(this.languageSelect().value)
    })
    this.listen(this.element('#llm-refresh-models'), 'click', () => {
      if (this.configured === true) {
        void this.loadModels(true)
      }
    })
    for (const section of AI_SETTINGS_SECTIONS) {
      const tab = this.element<HTMLButtonElement>(`#llm-${section}-tab`)
      this.listen(tab, 'click', () => this.selectAiSection(section))
      this.listen(tab, 'keydown', (input) => {
        const event = input as KeyboardEvent
        const target = tabFromKey(AI_SETTINGS_SECTIONS, section, event.key)
        if (!target) return
        event.preventDefault()
        this.selectAiSection(target)
        this.element(`#llm-${target}-tab`).focus()
      })
    }
    this.bindProviderPriority()
    for (const period of LLM_USAGE_PERIODS) {
      const tab = this.usageTab(period)
      this.listen(tab, 'click', () => {
        this.selectUsagePeriod(period)
      })
      this.listen(tab, 'keydown', (event) => {
        this.handleUsageTabKey(event as KeyboardEvent, period)
      })
    }
  }

  private selectAiSection(section: AiSettingsSection): void {
    if (section === this.aiSection) return
    this.clearProviderDrag()
    this.resetKeyEditors()
    this.aiSection = section
    this.renderAiSection()
  }

  private renderAiSection(): void {
    for (const section of AI_SETTINGS_SECTIONS) {
      const active = this.aiSection === section
      const tab = this.element<HTMLButtonElement>(`#llm-${section}-tab`)
      tab.classList.toggle('is-active', active)
      tab.setAttribute('aria-selected', String(active))
      tab.tabIndex = active ? 0 : -1
      this.element(`#llm-${section}-content`).hidden = !active
    }
  }

  private bindProviderPriority(): void {
    this.listen(this.element('#llm-settings-content'), 'scroll', () => this.clearProviderDrag())
    for (const provider of AI_PROVIDERS) {
      const row = this.priorityRow(provider)
      const otherProvider = provider === 'anthropic' ? 'openai' : 'anthropic'
      const otherRow = this.priorityRow(otherProvider)
      const handle = this.priorityHandle(provider)
      const move = this.priorityMove(provider)
      this.listen(move, 'click', () => {
        if (!this.canReorderProviders) return
        this.clearProviderDrag()
        this.swapPriority(provider, otherProvider)
        move.focus()
      })
      const ownDrag = (event: Event) => {
        const drag = this.providerDrag
        return drag?.provider === provider && drag.pointerId === (event as PointerEvent).pointerId ? drag : null
      }
      const isTarget = ({ other }: ProviderDrag, { clientX, clientY }: PointerEvent) =>
        clientX >= other.left && clientX <= other.right && clientY >= other.top && clientY <= other.bottom
      this.listen(handle, 'pointerdown', (input) => {
        const event = input as PointerEvent
        if (event.button !== 0 || !this.canReorderProviders || this.providerDrag !== null) return
        event.preventDefault()
        handle.setPointerCapture(event.pointerId)
        this.providerDrag = {
          provider,
          pointerId: event.pointerId,
          startY: event.clientY,
          own: row.getBoundingClientRect(),
          other: otherRow.getBoundingClientRect(),
        }
        row.dataset.dragging = 'true'
      })
      this.listen(handle, 'pointermove', (input) => {
        const event = input as PointerEvent
        const drag = ownDrag(event)
        if (!drag) return
        const { own, other } = drag
        const offset = Math.min(
          Math.max(event.clientY - drag.startY, Math.min(0, other.top - own.top)),
          Math.max(0, other.bottom - own.bottom),
        )
        row.style.transform = `translateY(${offset}px)`
        if (isTarget(drag, event)) {
          otherRow.dataset.dropTarget = 'true'
          otherRow.style.transform = `translateY(${other.top > own.top ? own.top - other.top : own.bottom - other.bottom}px)`
        } else {
          delete otherRow.dataset.dropTarget
          otherRow.style.transform = ''
        }
      })
      this.listen(handle, 'pointerup', (input) => {
        const event = input as PointerEvent
        const drag = ownDrag(event)
        if (!drag) return
        const reorder = isTarget(drag, event)
        this.clearProviderDrag()
        if (reorder) this.swapPriority(provider, otherProvider)
      })
      const cancel = (event: Event) => {
        if (ownDrag(event)) this.clearProviderDrag()
      }
      this.listen(handle, 'pointercancel', cancel)
      this.listen(handle, 'lostpointercapture', cancel)
    }
  }

  private clearProviderDrag(): void {
    const drag = this.providerDrag
    if (drag === null) return
    this.providerDrag = null
    const handle = this.priorityHandle(drag.provider)
    if (handle.hasPointerCapture(drag.pointerId)) handle.releasePointerCapture(drag.pointerId)
    for (const provider of AI_PROVIDERS) {
      const row = this.priorityRow(provider)
      delete row.dataset.dragging
      delete row.dataset.dropTarget
      row.style.transform = ''
    }
  }

  private swapPriority(provider: AiProviderId, otherProvider: AiProviderId): void {
    if (!this.storage || !this.canReorderProviders) return
    const current = readPreferredTestProvider(this.storage) ?? AI_PROVIDERS[0]
    const first = current === provider ? otherProvider : provider
    this.storage.setItem(AI_TEST_PROVIDER_STORAGE_KEY, first)
    this.renderProviderPriority()
    this.element('#llm-provider-priority-status').textContent = `${AI_PROVIDER_NAMES[first]} is first.`
  }

  private get canReorderProviders(): boolean {
    return this.storage !== undefined && AI_PROVIDERS.every((provider) => this.keys[provider].configured === true)
  }

  private renderProviderPriority(): void {
    const section = this.element('#llm-provider-priority')
    section.hidden = this.configured !== true
    const sortable = this.canReorderProviders
    if (!sortable) this.clearProviderDrag()
    const order = readPreferredTestProvider(this.storage) === 'openai'
      ? ['openai', 'anthropic'] as const : AI_PROVIDERS
    for (const provider of AI_PROVIDERS) {
      const row = this.priorityRow(provider)
      row.hidden = this.keys[provider].configured !== true
      row.dataset.sortable = String(sortable)
      this.priorityHandle(provider).title = sortable ? 'Drag to reorder' : ''
      this.element(`[data-llm-priority-grip="${provider}"]`).hidden = !sortable
      const move = this.priorityMove(provider)
      const direction = provider === order[0] ? 'down' : 'up'
      const label = `Move ${AI_PROVIDER_NAMES[provider]} ${direction}`
      move.hidden = !sortable
      move.dataset.direction = direction
      move.title = label
      move.setAttribute('aria-label', label)
    }
    const list = this.element('#llm-provider-priority-list')
    if (list.dataset.firstProvider === order[0]) return
    list.replaceChildren(...order.map((provider) => this.priorityRow(provider)))
    list.dataset.firstProvider = order[0]
  }

  private priorityRow(provider: AiProviderId): HTMLElement {
    return this.element(`[data-llm-priority-provider="${provider}"]`)
  }

  private priorityHandle(provider: AiProviderId): HTMLElement {
    return this.element(`[data-llm-priority-handle="${provider}"]`)
  }

  private priorityMove(provider: AiProviderId): HTMLElement {
    return this.element(`[data-llm-priority-move="${provider}"]`)
  }

  private get configured(): boolean | null {
    const states = Object.values(this.keys)
    if (states.some((state) => state.configured === true)) return true
    return states.some((state) => state.statusLoading) ? null : false
  }

  private async loadStatus(provider: AiProviderId): Promise<void> {
    const state = this.keys[provider]
    const request = ++state.statusRequest
    state.statusLoading = true
    this.renderKey(provider)
    try {
      const { configured } = await this.backend.aiStatus(provider)
      if (this.disposed || request !== state.statusRequest) return
      state.configured = configured
    } catch (error) {
      if (this.disposed || request !== state.statusRequest) return
      state.message = { tone: 'error', text: `Could not read the key status: ${errorMessage(error)}` }
    }
    state.statusLoading = false
    this.renderKey(provider)
    this.renderModels()
  }

  private async loadModels(refresh: boolean): Promise<void> {
    const request = ++this.modelsRequest
    this.modelsLoading = true
    this.modelsFailure = null
    this.renderModels()
    try {
      const preferred = readPreferredTestProvider(this.storage)
      const list = await (preferred
        ? this.backend.aiListModels(refresh, preferred)
        : this.backend.aiListModels(refresh))
      if (this.disposed || request !== this.modelsRequest) {
        return
      }
      this.modelList = list
    } catch (error) {
      if (this.disposed || request !== this.modelsRequest) {
        return
      }
      this.modelsFailure = errorMessage(error)
    }
    this.modelsLoading = false
    this.renderModels()
    // Usage names its models from this list.
    this.renderUsage()
  }

  /** The current data stays up until the response, so a tab switch does not flash. */
  private async loadUsage(): Promise<void> {
    const request = ++this.usageRequest
    const period = this.usagePeriod
    try {
      const usage = await this.backend.aiUsage(llmUsageBucketStarts(period, new Date()))
      if (this.disposed || request !== this.usageRequest) {
        return
      }
      if (period !== this.usageDataPeriod) {
        this.selectedBucketStart = null
      }
      this.usage = usage
      this.usageDataPeriod = period
      this.usageFailure = null
    } catch (error) {
      if (this.disposed || request !== this.usageRequest) {
        return
      }
      this.usageFailure = errorMessage(error)
    }
    this.renderUsage()
  }

  private selectUsagePeriod(period: LlmUsagePeriod, focus = false): void {
    if (focus) {
      this.usageTab(period).focus()
    }
    if (period === this.usagePeriod) {
      return
    }
    this.usagePeriod = period
    this.renderUsage()
    void this.loadUsage()
  }

  private handleUsageTabKey(event: KeyboardEvent, period: LlmUsagePeriod): void {
    const target = tabFromKey(LLM_USAGE_PERIODS, period, event.key)
    if (!target) return
    event.preventDefault()
    this.selectUsagePeriod(target, true)
  }

  private selectBucket(startMs: number): void {
    this.selectedBucketStart = startMs
    this.renderUsage()
  }

  private isVisible(): boolean {
    return this.aiSection === 'settings' && !this.element('#settings-dialog').hidden && !this.element('#settings-llm-panel').hidden
  }

  private async saveKey(provider: AiProviderId): Promise<void> {
    const state = this.keys[provider]
    if (state.operation || !state.editing) return
    const input = this.keyInput(provider)
    const apiKey = input.value.trim()
    if (!apiKey) {
      state.message = { tone: 'error', text: 'Enter an API key.' }
      this.renderKey(provider)
      input.focus()
      return
    }
    state.operation = 'save'
    state.message = null
    state.revealed = false
    this.renderKey(provider)
    try {
      const { verified } = await this.backend.aiSaveKey(apiKey, provider)
      if (this.disposed) return
      input.value = ''
      state.editing = false
      state.statusRequest += 1
      state.statusLoading = false
      state.configured = true
      state.message = verified ? null : { tone: 'warning', text: 'Key saved, but it could not be verified.' }
      void this.loadModels(false)
    } catch (error) {
      if (this.disposed) return
      state.message = { tone: 'error', text: `Could not save the key: ${errorMessage(error)}` }
    }
    state.operation = null
    this.renderKey(provider)
    if (this.isVisible() && [input, this.keyControl(provider, 'save-key'), this.root.ownerDocument.body, null]
      .some((element) => element === this.root.ownerDocument.activeElement)) {
      if (state.editing) input.focus()
      else this.keyControl(provider, 'test-key').focus()
    }
  }

  private editKey(provider: AiProviderId): void {
    const state = this.keys[provider]
    if (state.operation) return
    state.editing = true
    state.message = null
    this.renderKey(provider)
    this.keyInput(provider).focus()
  }

  private cancelKeyEdit(provider: AiProviderId): void {
    const state = this.keys[provider]
    if (state.operation) return
    this.resetKeyEditor(provider)
    this.keyControl(provider, state.configured ? 'replace-key' : 'connect-key').focus()
  }

  private async testKey(provider: AiProviderId): Promise<void> {
    const state = this.keys[provider]
    if (state.operation || !state.configured) return
    state.operation = 'test'
    state.message = { tone: 'info', text: 'Checking connection…' }
    this.renderKey(provider)
    try {
      await this.backend.aiTestKey(provider)
      if (this.disposed) return
      state.message = { tone: 'success', text: 'Connection verified. Models are available.' }
      void this.loadModels(false)
    } catch (error) {
      if (this.disposed) return
      state.message = { tone: 'error', text: `Connection test failed: ${errorMessage(error)}` }
    }
    state.operation = null
    this.renderKey(provider)
  }

  private openClearDialog(provider: AiProviderId): void {
    const state = this.keys[provider]
    if (!state.configured || state.operation || this.clearProvider !== null) return
    this.clearProvider = provider
    this.element('#clear-llm-key-title').textContent = `Remove ${AI_PROVIDER_NAMES[provider]} API key?`
    renderLlmClearKeyDialog(this.root, true)
    queueMicrotask(() => {
      if (!this.disposed && this.clearProvider === provider) this.element('#cancel-clear-llm-key').focus()
    })
  }

  private closeClearDialog(restoreFocus: boolean): void {
    const provider = this.clearProvider
    if (provider === null) return
    this.clearProvider = null
    renderLlmClearKeyDialog(this.root, false)
    if (restoreFocus) this.keyControl(provider, 'clear-key').focus()
  }

  private async confirmClearKey(): Promise<void> {
    const provider = this.clearProvider
    if (provider === null) return
    const state = this.keys[provider]
    this.closeClearDialog(false)
    state.operation = 'remove'
    state.message = null
    this.renderKey(provider)
    try {
      await this.backend.aiClearKey(provider)
      if (this.disposed) return
      state.statusRequest += 1
      state.statusLoading = false
      state.configured = false
      state.message = { tone: 'info', text: 'Key removed. Your model choice and usage history are kept.' }
      this.resetModels()
      if (this.configured) void this.loadModels(false)
    } catch (error) {
      if (this.disposed) return
      state.message = { tone: 'error', text: `Could not remove the key: ${errorMessage(error)}` }
    }
    state.operation = null
    this.renderKey(provider)
    if (this.isVisible() && [this.element('#confirm-clear-llm-key'), this.element('#cancel-clear-llm-key'), this.root.ownerDocument.body, null]
      .some((element) => element === this.root.ownerDocument.activeElement)) {
      this.keyControl(provider, state.configured ? 'clear-key' : 'connect-key').focus()
    }
  }

  private selectModel(provider: AiProviderId, value: string): void {
    saveTestModelId(this.storage, provider, value || null)
    this.renderModels()
  }

  private selectResponseLanguage(value: string): void {
    if (value === 'english') {
      this.storage?.removeItem(LLM_RESPONSE_LANGUAGE_STORAGE_KEY)
    } else if (RESPONSE_LANGUAGES.includes(value as AiResponseLanguage)) {
      this.storage?.setItem(LLM_RESPONSE_LANGUAGE_STORAGE_KEY, value)
    }
    this.languageSelect().value = readLlmResponseLanguage(this.storage)
  }

  /** Forget the list without a request, and invalidate any request in flight. */
  private resetModels(): void {
    this.modelsRequest += 1
    this.modelList = null
    this.modelsLoading = false
    this.modelsFailure = null
    this.renderModels()
  }

  private renderKey(provider: AiProviderId): void {
    renderLlmKey(this.root, provider, this.keys[provider])
  }

  private renderModels(): void {
    this.renderProviderPriority()
    const selectedModels = readTestModelIds(this.storage)
    const shared = {
      configured: this.configured,
      list: this.modelList,
      loading: this.modelsLoading,
      failure: this.modelsFailure,
      selectedModelId: null,
    }
    renderLlmModelsStatus(this.root, shared)
    for (const provider of AI_PROVIDERS) {
      const list = this.modelList
      const legacyDefault = list?.defaultModelId
      const defaultModelId = list?.providerDefaultModelIds?.[provider]
        ?? (legacyDefault && modelProvider(legacyDefault) === provider ? legacyDefault : null)
      renderLlmModels(this.root, provider, {
        ...shared,
        configured: this.keys[provider].configured,
        disconnectedProviders: AI_PROVIDERS.filter((id) => this.keys[id].configured === false),
        list: list ? { ...list, defaultModelId, models: list.models.filter((model) => modelProvider(model) === provider) } : null,
        selectedModelId: selectedModels[provider] ?? null,
      })
    }
  }

  private renderUsage(): void {
    renderLlmUsage(this.root, {
      period: this.usagePeriod,
      usage: this.usage,
      dataPeriod: this.usageDataPeriod,
      selectedStartMs: this.selectedBucketStart,
      modelList: this.modelList,
      failure: this.usageFailure,
      onSelectBucket: (startMs) => {
        this.selectBucket(startMs)
      },
    })
  }

  private usageTab(period: LlmUsagePeriod): HTMLButtonElement {
    return this.element<HTMLButtonElement>(`#llm-usage-${period}-tab`)
  }

  private languageSelect(): HTMLSelectElement {
    return this.element<HTMLSelectElement>('#llm-language-select')
  }

  private keyInput(provider: AiProviderId): HTMLInputElement {
    return this.element<HTMLInputElement>(keyControlId(provider, 'api-key'))
  }

  private keyControl(provider: AiProviderId, control: string): HTMLElement {
    return this.element(keyControlId(provider, control))
  }

  private element<T extends HTMLElement>(selector: string): T {
    const element = this.root.querySelector<T>(selector)
    if (!element) {
      throw new Error(`Missing editor element: ${selector}`)
    }
    return element
  }

  private listen(target: EventTarget, type: string, listener: (event: Event) => void): void {
    const bound = listener as EventListener
    target.addEventListener(type, bound)
    this.listeners.push(() => target.removeEventListener(type, bound))
  }
}
