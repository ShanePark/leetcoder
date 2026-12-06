import { describe, expect, it, vi } from 'vitest'
import type { AiUsageSummary, AiUsageTotals } from '../../../src/backend'
import { renderUsageDashboard, type UsageDashboardModel } from '../../../src/app/llm-usage-view'

class FakeElement {
  children: FakeElement[] = []
  attributes = new Map<string, string>()
  listeners = new Map<string, (event: { key?: string; preventDefault: () => void }) => void>()
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  className = ''
  textContent = ''
  value = ''
  title = ''
  type = ''

  constructor(readonly ownerDocument: FakeDocument, readonly tagName = 'div') {}

  append(...nodes: FakeElement[]): void { this.children.push(...nodes) }
  replaceChildren(...nodes: FakeElement[]): void { this.children = nodes }
  setAttribute(key: string, value: string): void { this.attributes.set(key, value) }
  getAttribute(key: string): string | null { return this.attributes.get(key) ?? null }
  contains(node: FakeElement | null): boolean { return node !== null && this.all().includes(node) }
  addEventListener(type: string, listener: (event: { key?: string; preventDefault: () => void }) => void): void { this.listeners.set(type, listener) }
  focus(): void { this.ownerDocument.activeElement = this }
  all(): FakeElement[] { return [this, ...this.children.flatMap((child) => child.all())] }
  text(): string { return this.all().map((node) => node.textContent).join(' ') }
  querySelector(selector: string): FakeElement | null {
    if (selector === '#llm-usage-body') return this.children[0] ?? null
    const label = selector.match(/aria-label="([^"]+)"/)?.[1]
    return this.all().find((node) => node.tagName === 'select' && node.attributes.get('aria-label') === label) ?? null
  }
  click(): void { this.listeners.get('click')?.({ preventDefault: vi.fn() }) }
}

class FakeDocument {
  activeElement: FakeElement | null = null
  createElement(tag: string): FakeElement { return new FakeElement(this, tag) }
}

function totals(requests: number, costUsd: number, inputTokens = 0, outputTokens = 0): AiUsageTotals {
  return {
    requests, costUsd, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0,
    approximateRequests: 0, unpricedRequests: 0, refusedRequests: 0,
  }
}

function usage(): AiUsageSummary {
  return {
    allTime: totals(10, 6, 100, 60), skippedLines: 0,
    buckets: [
      {
        startMs: new Date(2026, 11, 6).getTime(), totals: totals(4, 2, 40, 20),
        perModel: [
          { model: 'claude-haiku-5', totals: totals(2, 0.5, 10, 5) },
          { model: 'gpt-6.2-sol', totals: totals(2, 1.5, 30, 15) },
        ],
      },
      {
        startMs: new Date(2026, 11, 7).getTime(), totals: totals(6, 4, 60, 40),
        perModel: [
          { model: 'claude-haiku-5', totals: totals(3, 1, 20, 10) },
          { model: 'gpt-6.2-sol', totals: totals(2, 2, 30, 20) },
          { model: 'gpt-historical', totals: totals(1, 1, 10, 10) },
        ],
      },
    ],
  }
}

function harness(summary = usage()) {
  const document = new FakeDocument()
  const root = document.createElement('main')
  const body = document.createElement('div')
  root.append(body)
  const model: UsageDashboardModel = {
    period: 'day', dataPeriod: 'day', usage: summary, selectedStartMs: null,
    modelList: null, failure: null, onSelectBucket: vi.fn(),
  }
  const render = () => renderUsageDashboard(root as unknown as HTMLElement, model)
  render()
  const control = (name: string) => body.all().find((node) => node.className === 'llm-usage-segment' && node.textContent === name)!
  const legend = (id: string) => body.all().find((node) => node.dataset.usageSeries === id)!
  const nodes = (className: string) => body.all().filter((node) => node.className.split(' ').includes(className))
  return { root, body, document, model, render, control, legend, nodes }
}

describe('AI usage comparisons', () => {
  it('compares providers on one cost scale and shows filtered range and selected-day totals', () => {
    const { nodes, body } = harness()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$6.00')
    expect(nodes('llm-usage-bucket-value')[0].textContent).toBe('$4.00')
    expect(nodes('llm-usage-legend')[0].text()).toMatch(/Claude\s+OpenAI/)
    const marks = nodes('llm-usage-bar-mark')
    expect(marks.map((mark) => mark.style.height)).toEqual(['12.5%', '37.5%', '25%', '75%'])
    expect(body.text()).toContain('10 requests')
  })

  it('filters from the legend and restores all series on a second click', () => {
    const { control, legend, nodes, document, model, render, body } = harness()
    expect(body.all().some((node) => node.tagName === 'select')).toBe(false)
    legend('openai').click()
    expect(document.activeElement).toBe(legend('openai'))
    expect(legend('openai').attributes.get('aria-pressed')).toBe('true')
    expect(legend('anthropic').dataset.muted).toBe('true')
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$4.50')
    expect(nodes('llm-usage-bar-mark').every((node) => node.dataset.series === 'openai')).toBe(true)
    legend('openai').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$6.00')
    control('Models').click()
    legend('gpt-historical').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$1.00')
    expect(nodes('llm-usage-bucket-value')[0].textContent).toBe('$1.00')
    expect(nodes('llm-usage-legend-item')).toHaveLength(3)
    model.selectedStartMs = model.usage!.buckets[0].startMs
    render()
    expect(legend('gpt-historical').attributes.get('aria-pressed')).toBe('true')
    expect(nodes('llm-usage-bucket-value')[0].textContent).toBe('$0.00')
    expect(nodes('llm-usage-headline')[0].text()).toContain('No requests')
    control('Providers').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$6.00')
    expect(nodes('llm-usage-legend-item').every((node) => node.attributes.get('aria-pressed') === 'false')).toBe(true)
  })

  it('compares model request counts and input, output, and cache tokens', () => {
    const summary = usage()
    summary.buckets[1].perModel[0].totals.cacheReadTokens = 10
    summary.buckets[1].perModel[0].totals.cacheWriteTokens = 5
    const { control, nodes } = harness(summary)
    control('Models').click()
    const legendColors = nodes('llm-usage-swatch').map((point) => point.style.background)
    expect(new Set(legendColors).size).toBe(legendColors.length)
    control('Requests').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('10')
    expect(nodes('llm-usage-legend')[0].text()).toContain('gpt-historical')
    expect(nodes('llm-usage-bar')[0].attributes.get('aria-label')).toContain('gpt-6.2-sol: 2')
    control('Tokens').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('175')
    expect(nodes('llm-usage-chart-scale')[0].text()).toContain('Input + output + cache tokens')
  })

  it('uses selected buckets for keyboard navigation and returns the selected focus target', () => {
    const { nodes, model, render } = harness()
    const selected = render() as unknown as FakeElement
    expect(selected.attributes.get('aria-pressed')).toBe('true')
    const preventDefault = vi.fn()
    selected.listeners.get('keydown')!({ key: 'ArrowLeft', preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(model.onSelectBucket).toHaveBeenCalledWith(model.usage!.buckets[0].startMs)
    nodes('llm-usage-bar')[0].listeners.get('click')!({ preventDefault })
    expect(model.onSelectBucket).toHaveBeenLastCalledWith(model.usage!.buckets[0].startMs)
  })

  it('keeps unknown prices visible without representing them as known zero cost', () => {
    const summary = usage()
    summary.buckets[1].perModel[1].totals.unpricedRequests = 2
    summary.buckets[1].perModel[1].totals.costUsd = 0
    const { control, legend, nodes } = harness(summary)
    control('Models').click()
    legend('gpt-6.2-sol').click()
    expect(nodes('llm-usage-bucket-value')[0].textContent).toBe('Price unknown')
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$1.50 + 2 unpriced')
    expect(nodes('is-unpriced')).toHaveLength(1)
    expect(nodes('is-unpriced')[0].title).toBe('Price unknown')
  })

  it('keeps historical totals without a model breakdown available in the legend', () => {
    const summary = usage()
    summary.buckets.forEach((bucket) => { bucket.perModel = [] })
    const { legend, nodes, body } = harness(summary)
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$6.00')
    expect(body.text()).toContain('Other models')
    legend('unattributed').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$6.00')
    expect(legend('unattributed').attributes.get('aria-pressed')).toBe('true')
  })

  it('preserves a selected model, its color, and focus in a period with no matches', () => {
    const { model, render, control, legend, nodes, body, document } = harness()
    control('Models').click()
    const swatchColor = legend('gpt-historical').children[0].style.background
    legend('gpt-historical').click()
    legend('gpt-historical').focus()
    model.dataPeriod = 'week'
    model.period = 'week'
    model.usage = { ...usage(), buckets: [usage().buckets[0]] }
    render()
    expect(legend('gpt-historical').attributes.get('aria-pressed')).toBe('true')
    expect(legend('gpt-historical').children[0].style.background).toBe(swatchColor)
    expect(document.activeElement).toBe(legend('gpt-historical'))
    expect(body.text()).toContain('No matching usage in this period.')
    expect(nodes('llm-usage-bar')).toHaveLength(0)
    legend('gpt-historical').click()
    expect(nodes('llm-usage-period-value')[0].textContent).toBe('$2.00')
    expect(nodes('llm-usage-bar')).toHaveLength(1)
  })

  it('restores a selected bar focus after history refresh', () => {
    const { render, document } = harness()
    const oldBar = render() as unknown as FakeElement
    oldBar.focus()
    const newBar = render() as unknown as FakeElement
    expect(document.activeElement).toBe(newBar)
    expect(newBar).not.toBe(oldBar)
  })

  it('shows unreadable history even when no requests can be displayed', () => {
    const { body } = harness({ allTime: totals(0, 0), buckets: [], skippedLines: 2 })
    expect(body.text()).toContain('No usage yet.')
    expect(body.text()).toContain('2 usage records could not be read')
  })

  it('renders loading errors and unreadable history alongside data', () => {
    const summary = usage()
    summary.skippedLines = 1
    const { model, render, body } = harness(summary)
    model.failure = 'Unavailable'
    render()
    expect(body.text()).toContain('Could not load usage: Unavailable')
    expect(body.text()).toContain('1 usage record could not be read and is not counted.')
    expect(body.text()).toContain('10 requests')
  })
})
