import type { AiModelList, AiProviderId } from '../backend'
import { iconFor } from '../icons'
import { AI_PROVIDERS, AI_PROVIDER_NAMES, keyControlId, modelProvider } from './ai-providers'
import { formatLlmCost, renderUsageDashboard, type UsageDashboardModel } from './llm-usage-view'

export type LlmMessageTone = 'info' | 'success' | 'warning' | 'error'

export interface LlmMessage {
  tone: LlmMessageTone
  text: string
}

export interface LlmKeyViewModel {
  /** Whether the typed key is shown as plain text. A saved key is never readable. */
  revealed: boolean
  editing: boolean
  /** Null until the first status response. */
  configured: boolean | null
  statusLoading: boolean
  operation: 'save' | 'test' | 'remove' | null
  message: LlmMessage | null
}

export interface LlmModelsViewModel {
  configured: boolean | null
  disconnectedProviders?: readonly AiProviderId[]
  list: AiModelList | null
  loading: boolean
  /** The list request itself rejected, as opposed to `list.error`. */
  failure: string | null
  selectedModelId: string | null
}

export type LlmUsagePeriod = 'day' | 'week'

export const LLM_USAGE_PERIODS: readonly LlmUsagePeriod[] = ['day', 'week']

export interface LlmModelOption {
  value: string
  label: string
  provider?: AiProviderId
}

const DEFAULT_MODEL_LABEL = 'Automatic'

function requiredElement<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  const match = root.querySelector<T>(selector)
  if (!match) {
    throw new Error(`Missing editor element: ${selector}`)
  }
  return match
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  element.className = className
  if (text !== undefined) {
    element.textContent = text
  }
  return element
}

function noteElement(message: LlmMessage): HTMLElement {
  return createElement('p', `llm-message is-${message.tone}`, message.text)
}

function modelDisplayName(list: AiModelList | null, id: string): string {
  return list?.models.find((model) => model.id === id)?.displayName ?? id
}

function isPinMissingFromList(model: LlmModelsViewModel): boolean {
  const { list, selectedModelId } = model
  return selectedModelId !== null
    && (isPinDisconnected(model) || (list !== null
      && list.models.length > 0
      && !list.models.some((entry) => entry.id === selectedModelId)))
}

function isPinDisconnected(model: LlmModelsViewModel): boolean {
  return model.selectedModelId !== null
    && model.disconnectedProviders?.includes(modelProvider(model.selectedModelId)) === true
}

export function llmModelOptions(model: LlmModelsViewModel): LlmModelOption[] {
  const { list, selectedModelId } = model
  const defaultId = list?.defaultModelId ?? null
  const defaultLabel = defaultId === null
    ? DEFAULT_MODEL_LABEL
    : `${DEFAULT_MODEL_LABEL}: ${modelDisplayName(list, defaultId)}`
  const options: LlmModelOption[] = [{ value: '', label: defaultLabel }]
  for (const entry of list?.models ?? []) {
    // An older model stays offered only while it is the pin, so the pin is not lost.
    if (entry.superseded && entry.id !== selectedModelId) {
      continue
    }
    options.push({
      value: entry.id,
      provider: modelProvider(entry),
      label: entry.deprecated ? `${entry.displayName} (deprecated)` : entry.displayName,
    })
  }
  // A pin stays selectable while the list is unknown or no longer includes it.
  if (selectedModelId !== null && !list?.models.some((entry) => entry.id === selectedModelId)) {
    options.push({
      value: selectedModelId,
      label: isPinDisconnected(model)
        ? `${selectedModelId} (key removed)`
        : isPinMissingFromList(model) ? `${selectedModelId} (no longer listed)` : selectedModelId,
    })
  }
  return options
}

function llmModelNotes(model: LlmModelsViewModel): LlmMessage[] {
  const { configured, list, failure, selectedModelId } = model
  if (configured !== true) {
    return configured === false ? [{ tone: 'info', text: 'Connect a provider to choose a model.' }] : []
  }
  const notes: LlmMessage[] = []
  if (failure !== null) {
    notes.push({ tone: 'error', text: `Could not load the model list: ${failure}` })
  }
  if (list?.error) {
    notes.push(list.models.length === 0
      ? { tone: 'error', text: `Could not load the model list: ${list.error}` }
      : { tone: 'warning', text: `Could not refresh the model list: ${list.error} Available models are shown below.` })
  }
  if (isPinDisconnected(model) && selectedModelId !== null) {
    notes.push({
      tone: 'warning',
      text: `Reconnect ${AI_PROVIDER_NAMES[modelProvider(selectedModelId)]} or choose a different model for test generation.`,
    })
    return notes
  }
  if (list === null) return notes
  if (list.models.length === 0) {
    if (!list.error && !model.loading) {
      notes.push({ tone: 'warning', text: 'No models are available for this key.' })
    }
    return notes
  }
  if (isPinMissingFromList(model)) {
    notes.push({
      tone: 'warning',
      text: `${selectedModelId} is no longer in the model list. The provider’s default is used when available.`,
    })
  } else if (selectedModelId === null && list.defaultModelId === null) {
    notes.push({ tone: 'warning', text: 'No automatic model is available. Choose a model to generate tests.' })
  }
  return notes
}

/** Update key controls in place; the input's typed value is never written here. */
export function renderLlmKey(root: HTMLElement, provider: AiProviderId, model: LlmKeyViewModel): void {
  const { revealed, editing, configured, statusLoading, operation, message } = model
  const saved = configured === true
  const busy = operation !== null
  const control = <T extends HTMLElement>(name: string): T => requiredElement(root, keyControlId(provider, name))
  const card = root.querySelector<HTMLElement>(`.llm-provider-card[data-provider="${provider}"]`)
  if (card) card.dataset.configured = String(saved)
  control('key-entry').hidden = !editing
  control('key-note').hidden = !editing
  const input = control<HTMLInputElement>('api-key')
  input.type = revealed ? 'text' : 'password'
  input.readOnly = busy
  input.placeholder = saved ? 'Enter a replacement key' : 'Paste your API key'
  const toggle = control<HTMLButtonElement>('toggle-key')
  const toggleLabel = revealed ? 'Hide API key' : 'Show API key'
  toggle.title = toggleLabel
  toggle.setAttribute('aria-label', toggleLabel)
  toggle.setAttribute('aria-pressed', String(revealed))
  toggle.replaceChildren(iconFor(revealed ? 'eyeOff' : 'eye', 'button-icon'))
  toggle.disabled = busy
  control('key-status').textContent = saved
    ? 'Key saved'
    : statusLoading ? 'Checking connection…' : configured === false ? 'No key saved' : 'Key status unavailable'
  const save = control<HTMLButtonElement>('save-key')
  save.disabled = busy
  save.textContent = operation === 'save' ? 'Saving…' : 'Save key'
  const cancel = control<HTMLButtonElement>('cancel-replace-key')
  cancel.hidden = !editing
  cancel.disabled = busy
  const connect = control<HTMLButtonElement>('connect-key')
  connect.hidden = saved || editing || statusLoading
  connect.disabled = busy
  for (const name of ['replace-key', 'clear-key', 'test-key']) {
    const button = control<HTMLButtonElement>(name)
    button.hidden = !saved || editing
    button.disabled = busy
  }
  const messageElement = control('key-message')
  messageElement.hidden = message === null
  messageElement.className = message === null ? 'llm-message' : `llm-message is-${message.tone}`
  messageElement.textContent = message?.text ?? ''
}

export function renderLlmClearKeyDialog(root: HTMLElement, open: boolean): void {
  requiredElement<HTMLElement>(root, '#clear-llm-key-dialog').hidden = !open
}

export function renderLlmModels(root: HTMLElement, provider: AiProviderId, model: LlmModelsViewModel): void {
  const select = requiredElement<HTMLSelectElement>(root, keyControlId(provider, 'model-select'))
  const options = llmModelOptions(model)
  // Replacing options closes an open dropdown, so skip it when nothing changed.
  const signature = JSON.stringify(options)
  if (select.dataset.options !== signature) {
    const optionElement = (option: LlmModelOption): HTMLOptionElement => {
      const element = document.createElement('option')
      element.value = option.value
      element.textContent = option.label
      return element
    }
    const entries: HTMLElement[] = [optionElement(options[0])]
    for (const provider of AI_PROVIDERS) {
      const models = options.filter((option) => option.provider === provider)
      if (models.length === 0) continue
      const group = document.createElement('optgroup')
      group.label = AI_PROVIDER_NAMES[provider]
      group.append(...models.map(optionElement))
      entries.push(group)
    }
    entries.push(...options.slice(1).filter((option) => !option.provider).map(optionElement))
    select.replaceChildren(...entries)
    select.dataset.options = signature
  }
  select.value = model.selectedModelId ?? ''
  select.disabled = model.configured !== true
  requiredElement(root, keyControlId(provider, 'model-notes')).replaceChildren(
    ...llmModelNotes(model).map(noteElement),
  )
}

export function renderLlmModelsStatus(root: HTMLElement, model: LlmModelsViewModel): void {
  const refresh = requiredElement<HTMLButtonElement>(root, '#llm-refresh-models')
  refresh.disabled = model.configured !== true || model.loading
  refresh.textContent = model.loading ? 'Refreshing…' : model.failure !== null || model.list?.error ? 'Retry' : 'Refresh'
  requiredElement(root, '#llm-model-status').replaceChildren(
    ...(model.configured === false ? [noteElement({ tone: 'info', text: 'Connect a provider to choose a model.' })] : []),
  )
}

export function renderLlmUsage(root: HTMLElement, model: UsageDashboardModel): void {
  const { period, usage } = model
  const hasUsage = usage !== null && usage.allTime.requests > 0
  requiredElement<HTMLElement>(root, '#llm-usage-controls').hidden = !hasUsage
  const allTime = requiredElement(root, '#llm-usage-all-time')
  allTime.textContent = hasUsage ? `All time ${formatLlmCost(usage.allTime)}` : ''
  allTime.title = 'All providers and models across the local usage history'
  requiredElement(root, '#llm-usage-body').setAttribute('aria-labelledby', `llm-usage-${period}-tab`)
  for (const entry of LLM_USAGE_PERIODS) {
    const tab = requiredElement<HTMLButtonElement>(root, `#llm-usage-${entry}-tab`)
    const active = entry === period
    tab.classList.toggle('is-active', active)
    tab.setAttribute('aria-selected', String(active))
    tab.tabIndex = active ? 0 : -1
  }
  renderUsageDashboard(root, model)
}
