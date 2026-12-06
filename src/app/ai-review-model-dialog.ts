import type { AiModel, AiModelList, AiModelPricing, AiProviderId, AiReviewMode } from '../backend'
import type {
  AiReviewModelChoice,
  AiReviewModelRequest,
  AiReviewTestRunSelection,
} from './ai-controller'
import { AI_PROVIDERS, AI_PROVIDER_NAMES, modelProvider } from './ai-providers'
import { readReviewLlmModel, saveReviewLlmModel } from './llm-settings-controller'

const RADIO_NAME = 'ai-review-model'

const MODE_COPY: Readonly<Record<AiReviewMode, { title: string; purpose: string; submit: string; fallback: string }>> = {
  review: {
    title: 'Review code',
    purpose: 'a review',
    submit: 'Review',
    fallback: 'No model list is cached yet, so the test generation model reviews the code. Settings can refresh the list.',
  },
  help: {
    title: 'Get help',
    purpose: 'hints',
    submit: 'Get help',
    fallback: 'No model list is cached yet, so the test generation model gives the hints. Settings can refresh the list.',
  },
}

/**
 * The models a review may use, cheapest first by output then input price, with
 * unpriced models last: deprecated ones never, and an older model of a line
 * only while it is the remembered choice, so that choice is not lost.
 */
export function aiReviewModelOptions(list: AiModelList | null, remembered: string | null): AiModel[] {
  return (list?.models ?? [])
    .filter((model) => !model.deprecated && (!model.superseded || model.id === remembered))
    .sort((a, b) => {
      if (!a.pricing || !b.pricing) return Number(!a.pricing) - Number(!b.pricing)
      return a.pricing.outputPerMTok - b.pricing.outputPerMTok || a.pricing.inputPerMTok - b.pricing.inputPerMTok
    })
}

/**
 * The model selected when the picker opens: the remembered one while it is
 * offered, else the top of the list. Null when nothing is offered.
 */
export function aiReviewModelPreselection(options: readonly AiModel[], remembered: string | null): string | null {
  if (remembered !== null && options.some((model) => model.id === remembered)) return remembered
  return options[0]?.id ?? null
}

function formatPerMTok(value: number): string {
  return `$${value.toLocaleString('en-US', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 4,
  })}`
}

/** "$3 / $15 per 1M tokens (in / out)", or "Price unknown". */
export function aiReviewModelPrice(pricing: AiModelPricing | null): string {
  return pricing
    ? `${formatPerMTok(pricing.inputPerMTok)} / ${formatPerMTok(pricing.outputPerMTok)} per 1M tokens (in / out)`
    : 'Price unknown'
}

/** Whether the review will carry the last test run, in the picker's words. */
export function aiReviewTestRunStatus(selection: AiReviewTestRunSelection): { included: boolean; text: string } {
  const { testRun } = selection
  if (!testRun) {
    return {
      included: false,
      text: selection.omitted === 'changed'
        ? 'Code changed since the last test run — results won’t be included'
        : 'No test run yet',
    }
  }
  const { passed, failed, errors, skipped, total } = testRun.summary
  const counts = [
    [passed, 'passed'],
    [failed, 'failed'],
    [errors, errors === 1 ? 'error' : 'errors'],
    [skipped, 'skipped'],
  ] as const
  const parts = counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`)
  const outcome = parts.length > 0
    ? parts.join(', ')
    : total === 0 && !testRun.success && testRun.phase === 'compile' ? 'compilation failed' : 'no tests ran'
  return { included: true, text: `Includes the last test run (${outcome})` }
}

export interface AiReviewModelDialogOptions {
  root: HTMLElement
  storage?: Storage
}

interface OpenPicker {
  request: AiReviewModelRequest
  options: AiModel[]
  provider: AiProviderId | null
  providerSelections: Partial<Record<AiProviderId, string>>
  /** Null when the catalog offers no model; the test generation model is sent. */
  selected: string | null
  resolve: (choice: AiReviewModelChoice | null) => void
}

/**
 * The picker shown before a review or a help request. Opening it sends
 * nothing; only its submit button does, after the dialog has closed and returned focus. The chosen model is
 * remembered apart from the test generation model.
 */
export class AiReviewModelDialog {
  private readonly root: HTMLElement
  private readonly storage: Storage | undefined
  private readonly listeners: Array<() => void> = []
  private focusTarget: HTMLElement | null = null
  private picker: OpenPicker | null = null

  constructor(options: AiReviewModelDialogOptions) {
    this.root = options.root
    this.storage = options.storage
  }

  get isOpen(): boolean {
    return this.picker !== null
  }

  bindEvents(): void {
    const form = this.element('#ai-review-model-form')
    this.listen(form, 'submit', (event) => {
      event.preventDefault()
      this.submit()
    })
    // Enter on a model submits, as it does in a text field; buttons keep their own Enter.
    this.listen(form, 'keydown', (event) => {
      const key = event as KeyboardEvent
      if (key.key !== 'Enter' || key.isComposing || !this.isRadio(key.target)) return
      event.preventDefault()
      this.submit()
    })
    this.listen(this.element('#ai-review-model-list'), 'change', (event) => {
      if (!this.picker || !this.isRadio(event.target)) return
      const id = event.target.value
      this.picker.selected = id
      this.showProvider(this.picker.request.models?.models.find((model) => model.id === id), this.picker.request)
    })
    this.listen(this.element('#cancel-ai-review-model'), 'click', () => {
      this.close()
    })
    this.listen(this.element('#ai-review-model-dialog'), 'pointerdown', (event) => {
      if (event.target === event.currentTarget) this.close()
    })
  }

  /** Resolves with the chosen model, or null when cancelled or already open. */
  show(request: AiReviewModelRequest): Promise<AiReviewModelChoice | null> {
    if (this.picker) return Promise.resolve(null)
    const remembered = readReviewLlmModel(this.storage)
    const options = aiReviewModelOptions(request.models, remembered)
    const selected = aiReviewModelPreselection(options, remembered)
    this.focusTarget = this.root.ownerDocument.activeElement as HTMLElement | null
    const choice = new Promise<AiReviewModelChoice | null>((resolve) => {
      const selectedOption = options.find((model) => model.id === selected)
      const provider = selectedOption ? modelProvider(selectedOption) : null
      this.picker = {
        request, options, selected, provider, resolve,
        providerSelections: provider !== null && selected !== null ? { [provider]: selected } : {},
      }
    })

    const copy = MODE_COPY[request.mode]
    this.element('#ai-review-model-title').textContent = copy.title
    this.element('#ai-review-model-file').textContent = request.fileName
    this.showProvider(options.find((model) => model.id === selected), request)
    this.element('#ai-review-model-purpose').textContent = copy.purpose
    this.element('#confirm-ai-review-model').textContent = copy.submit
    // Help sends no test run, so there is nothing to say about one.
    const status = aiReviewTestRunStatus(request.testRun)
    const statusLine = this.element('#ai-review-model-test-run')
    statusLine.hidden = request.mode === 'help'
    statusLine.textContent = status.text
    statusLine.dataset.state = status.included ? 'included' : 'omitted'
    const focus = this.renderPicker()
    this.element('#ai-review-model-dialog').hidden = false
    queueMicrotask(() => {
      if (this.picker?.request === request) focus.focus()
    })
    return choice
  }

  close(): void {
    this.finish(null)
  }

  handleEscape(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape' || !this.picker) return false
    event.preventDefault()
    this.close()
    return true
  }

  dispose(): void {
    this.finish(null)
    for (const remove of this.listeners.splice(0)) remove()
  }

  private submit(): void {
    const picker = this.picker
    if (!picker) return
    if (picker.selected !== null) saveReviewLlmModel(this.storage, picker.selected)
    this.finish({ modelId: picker.selected ?? picker.request.testModelId })
  }

  private renderPicker(): HTMLElement {
    const picker = this.picker!
    const providers = AI_PROVIDERS.filter((provider) => picker.options.some((model) => modelProvider(model) === provider))
    const tabs = this.element('#ai-review-model-provider-tabs')
    tabs.hidden = providers.length < 2
    tabs.replaceChildren(...providers.map((provider, index) => {
      const tab = this.root.ownerDocument.createElement('button')
      tab.type = 'button'
      tab.id = `ai-review-model-${provider}-tab`
      tab.className = 'ai-review-provider-tab'
      tab.textContent = AI_PROVIDER_NAMES[provider]
      tab.setAttribute('role', 'tab')
      tab.setAttribute('aria-controls', 'ai-review-model-list')
      tab.setAttribute('aria-selected', String(picker.provider === provider))
      tab.tabIndex = picker.provider === provider ? 0 : -1
      tab.addEventListener('click', () => this.selectProvider(provider))
      tab.addEventListener('keydown', (event) => {
        const target = event.key === 'ArrowLeft' ? (index + providers.length - 1) % providers.length
          : event.key === 'ArrowRight' ? (index + 1) % providers.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? providers.length - 1 : null
        if (target === null) return
        event.preventDefault()
        this.selectProvider(providers[target])
      })
      return tab
    }))
    const list = this.element('#ai-review-model-list')
    list.setAttribute('role', 'tabpanel')
    list.setAttribute('aria-label', picker.provider === null ? 'Models' : `${AI_PROVIDER_NAMES[picker.provider]} models`)
    if (providers.length > 1) list.setAttribute('aria-labelledby', `ai-review-model-${picker.provider}-tab`)
    else list.removeAttribute('aria-labelledby')
    const options = picker.options.filter((model) => modelProvider(model) === picker.provider)
    return this.renderOptions(options, picker.selected, MODE_COPY[picker.request.mode].fallback)
  }

  private selectProvider(provider: AiProviderId): void {
    const picker = this.picker
    if (!picker || picker.provider === provider) return
    if (picker.provider !== null && picker.selected !== null) picker.providerSelections[picker.provider] = picker.selected
    picker.provider = provider
    const options = picker.options.filter((model) => modelProvider(model) === provider)
    picker.selected = aiReviewModelPreselection(options, picker.providerSelections[provider] ?? null)
    this.showProvider(options.find((model) => model.id === picker.selected), picker.request)
    this.renderPicker()
    this.element('#ai-review-model-provider-tabs').querySelector<HTMLButtonElement>(`#ai-review-model-${provider}-tab`)?.focus()
  }

  /** Close, return focus, then settle, so a request starts with focus back on the button. */
  private finish(choice: AiReviewModelChoice | null): void {
    const picker = this.picker
    if (!picker) return
    this.picker = null
    this.element('#ai-review-model-dialog').hidden = true
    const target = this.focusTarget
    this.focusTarget = null
    if (target?.isConnected && !target.closest?.('[hidden]')) target.focus?.()
    picker.resolve(choice)
  }

  /** Build the radio rows and return what takes focus first: the selected model, or the submit button. */
  private renderOptions(options: readonly AiModel[], selected: string | null, fallback: string): HTMLElement {
    const documentRef = this.root.ownerDocument
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] => {
      const element = documentRef.createElement(tag)
      element.className = className
      if (text !== undefined) element.textContent = text
      return element
    }
    const list = this.element('#ai-review-model-list')
    if (options.length === 0) {
      list.replaceChildren(make('p', 'ai-review-model-empty', fallback))
      return this.element('#confirm-ai-review-model')
    }
    const radios: HTMLInputElement[] = []
    list.replaceChildren(...options.map((model) => {
      const row = make('label', 'ai-review-model-option')
      const radio = make('input', 'ai-review-model-radio')
      radio.type = 'radio'
      radio.name = RADIO_NAME
      radio.value = model.id
      radio.checked = model.id === selected
      radios.push(radio)
      const copy = make('span', 'ai-review-model-copy')
      copy.append(
        make('span', 'ai-review-model-name', model.displayName),
        make('span', model.pricing ? 'ai-review-model-price' : 'ai-review-model-price is-unknown', aiReviewModelPrice(model.pricing)),
      )
      row.append(radio, copy)
      return row
    }))
    return radios.find((radio) => radio.checked) ?? this.element('#confirm-ai-review-model')
  }

  private showProvider(model: AiModel | undefined, request: AiReviewModelRequest): void {
    this.element('#ai-review-model-provider').textContent = model
      ? AI_PROVIDER_NAMES[modelProvider(model)]
      : request.testModelId ? AI_PROVIDER_NAMES[modelProvider(request.testModelId)] : request.provider?.displayName ?? 'the model'
  }

  private isRadio(target: EventTarget | null): target is HTMLInputElement {
    return (target as HTMLInputElement | null)?.name === RADIO_NAME
  }

  private element<T extends HTMLElement = HTMLElement>(selector: string): T {
    const element = this.root.querySelector<T>(selector)
    if (!element) throw new Error(`Missing editor element: ${selector}`)
    return element
  }

  private listen(target: EventTarget, type: string, listener: (event: Event) => void): void {
    target.addEventListener(type, listener)
    this.listeners.push(() => target.removeEventListener(type, listener))
  }
}
