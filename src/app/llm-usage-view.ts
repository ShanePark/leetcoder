import type { AiModelList, AiProviderId, AiUsageBucket, AiUsageSummary, AiUsageTotals } from '../backend'
import { AI_PROVIDER_NAMES, modelProvider } from './ai-providers'

type UsagePeriod = 'day' | 'week'
type UsageMetric = 'cost' | 'requests' | 'tokens'
type UsageGrouping = 'provider' | 'model'

export interface UsageDashboardModel {
  period: UsagePeriod
  dataPeriod: UsagePeriod
  usage: AiUsageSummary | null
  selectedStartMs: number | null
  modelList: AiModelList | null
  failure: string | null
  onSelectBucket: (startMs: number) => void
}

interface UsageFilters {
  selectedSeries: string | null
  grouping: UsageGrouping
  metric: UsageMetric
  modelColors: Map<string, string>
}

interface UsageSeries {
  id: string
  name: string
  color: string
  totals: AiUsageTotals
}

const filtersByRoot = new WeakMap<HTMLElement, UsageFilters>()
const MODEL_COLORS = ['#aa9afa', '#54c9b2', '#e6b76b', '#87b8ef', '#e595b4', '#b6c879', '#ed8b78', '#74c9de']
const METRIC_NAMES: Record<UsageMetric, string> = { cost: 'Cost', requests: 'Requests', tokens: 'Tokens' }

function emptyTotals(): AiUsageTotals {
  return {
    requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
    costUsd: 0, unpricedRequests: 0, approximateRequests: 0, refusedRequests: 0,
  }
}

function addTotals(target: AiUsageTotals, source: AiUsageTotals): void {
  for (const field of Object.keys(target) as Array<keyof AiUsageTotals>) target[field] += source[field]
}

function count(value: number): string {
  return value.toLocaleString('en-US')
}

function usd(value: number): string {
  return `$${value.toFixed(value > 0 && value < 1 ? 4 : 2)}`
}

/** Unpriced requests remain visible alongside the known portion of the cost. */
export function formatLlmCost(totals: AiUsageTotals): string {
  if (totals.requests > 0 && totals.unpricedRequests >= totals.requests) return 'Price unknown'
  return totals.unpricedRequests > 0
    ? `${usd(totals.costUsd)} + ${count(totals.unpricedRequests)} unpriced`
    : usd(totals.costUsd)
}

function metricValue(totals: AiUsageTotals, metric: UsageMetric): number {
  if (metric === 'cost') return totals.costUsd
  if (metric === 'requests') return totals.requests
  return totals.inputTokens + totals.outputTokens + totals.cacheReadTokens + totals.cacheWriteTokens
}

function metricLabel(totals: AiUsageTotals, metric: UsageMetric): string {
  return metric === 'cost' ? formatLlmCost(totals) : count(metricValue(totals, metric))
}

function requestCount(requests: number): string {
  return `${count(requests)} ${requests === 1 ? 'request' : 'requests'}`
}

function detail(totals: AiUsageTotals): string {
  if (totals.requests === 0) return 'No requests'
  const cacheTokens = totals.cacheReadTokens + totals.cacheWriteTokens
  return [
    requestCount(totals.requests), `${count(totals.inputTokens)} in`, `${count(totals.outputTokens)} out`,
    ...(cacheTokens > 0 ? [`${count(cacheTokens)} cache`] : []),
    ...(totals.refusedRequests > 0 ? [`${count(totals.refusedRequests)} refused`] : []),
  ].join(' · ')
}

function dateLabel(startMs: number): string {
  return new Date(startMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

function bucketLabel(period: UsagePeriod, startMs: number, latest: boolean): string {
  if (latest) return period === 'day' ? 'Today' : 'This week'
  return period === 'week' ? `Week of ${dateLabel(startMs)}` : dateLabel(startMs)
}

function modelName(model: string, list: AiModelList | null): string {
  return list?.models.find((entry) => entry.id === model)?.displayName ?? model
}

function providerFor(model: string, list: AiModelList | null): AiProviderId {
  return modelProvider(list?.models.find((entry) => entry.id === model) ?? model)
}

function seriesColor(id: string, grouping: UsageGrouping, modelColors: Map<string, string>): string {
  if (id === 'unattributed') return 'var(--text-faint)'
  if (grouping === 'provider') return id === 'anthropic' ? MODEL_COLORS[0] : MODEL_COLORS[1]
  const assigned = modelColors.get(id)
  if (assigned !== undefined) return assigned
  const color = MODEL_COLORS[modelColors.size % MODEL_COLORS.length]
  modelColors.set(id, color)
  return color
}

function seriesName(id: string, grouping: UsageGrouping, list: AiModelList | null): string {
  if (id === 'unattributed') return 'Other models'
  return grouping === 'provider' ? AI_PROVIDER_NAMES[id as AiProviderId] : modelName(id, list)
}

function seriesFor(
  bucket: AiUsageBucket,
  grouping: UsageGrouping,
  list: AiModelList | null,
  modelColors: Map<string, string>,
): UsageSeries[] {
  const grouped = new Map<string, UsageSeries>()
  const attributed = emptyTotals()
  for (const entry of bucket.perModel) {
    addTotals(attributed, entry.totals)
    const provider = providerFor(entry.model, list)
    const id = grouping === 'provider' ? provider : entry.model
    let series = grouped.get(id)
    if (!series) {
      series = { id, name: seriesName(id, grouping, list), color: seriesColor(id, grouping, modelColors), totals: emptyTotals() }
      grouped.set(id, series)
    }
    addTotals(series.totals, entry.totals)
  }
  // Older summaries may contain totals without a model breakdown.
  if (bucket.totals.requests > attributed.requests) {
    const totals = emptyTotals()
    for (const field of Object.keys(totals) as Array<keyof AiUsageTotals>) {
      totals[field] = Math.max(0, bucket.totals[field] - attributed[field])
    }
    grouped.set('unattributed', { id: 'unattributed', name: 'Other models', color: 'var(--text-faint)', totals })
  }
  return [...grouped.values()].sort((left, right) => left.id.localeCompare(right.id))
}

function totalOf(series: readonly UsageSeries[]): AiUsageTotals {
  const totals = emptyTotals()
  for (const entry of series) addTotals(totals, entry.totals)
  return totals
}

function element<K extends keyof HTMLElementTagNameMap>(document: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

/** Filters remain local to Settings and use the already loaded usage history. */
export function renderUsageDashboard(root: HTMLElement, model: UsageDashboardModel, controlToFocus?: string): HTMLButtonElement | null {
  const body = root.querySelector<HTMLElement>('#llm-usage-body')
  if (!body) throw new Error('Missing editor element: #llm-usage-body')
  const document = root.ownerDocument
  const focused = body.contains(document.activeElement) ? document.activeElement as HTMLElement : null
  const focusedControl = controlToFocus ?? focused?.dataset.usageControl
  const focusedBar = focused?.className.split(' ').includes('llm-usage-bar') ?? false
  const filters: UsageFilters = filtersByRoot.get(root)
    ?? { selectedSeries: null, grouping: 'provider', metric: 'cost', modelColors: new Map() }
  const { grouping } = filters
  filtersByRoot.set(root, filters)
  const parts: HTMLElement[] = []
  const note = (text: string, tone = 'info') => element(document, 'p', `llm-message is-${tone}`, text)
  if (model.failure !== null) parts.push(note(`Could not load usage: ${model.failure}`, 'error'))
  const usage = model.usage
  const skippedWarning = () => {
    if (usage !== null && usage.skippedLines > 0) {
      parts.push(note(`${count(usage.skippedLines)} usage ${usage.skippedLines === 1 ? 'record' : 'records'} could not be read and ${usage.skippedLines === 1 ? 'is' : 'are'} not counted.`, 'warning'))
    }
  }
  if (usage === null || usage.allTime.requests === 0) {
    if (usage !== null) parts.push(note('No usage yet.'))
    skippedWarning()
    body.replaceChildren(...parts)
    return null
  }
  const focusTargets = new Map<string, HTMLButtonElement>()
  const button = (name: string, key: string, pressed: boolean, className: string, onClick: () => void): HTMLButtonElement => {
    const control = element(document, 'button', className, name)
    control.type = 'button'
    control.dataset.usageControl = key
    control.setAttribute('aria-pressed', String(pressed))
    control.addEventListener('click', onClick)
    focusTargets.set(key, control)
    return control
  }
  const rerender = (key: string) => renderUsageDashboard(root, model, key)
  const controls = element(document, 'div', 'llm-usage-filters')
  const modes = element(document, 'div', 'llm-usage-segments')
  modes.setAttribute('role', 'group')
  modes.setAttribute('aria-label', 'Compare usage')
  for (const [id, name] of [['provider', 'Providers'], ['model', 'Models']] as const) {
    const key = `grouping-${id}`
    modes.append(button(name, key, grouping === id, 'llm-usage-segment', () => {
      filters.grouping = id
      filters.selectedSeries = null
      rerender(key)
    }))
  }
  const measures = element(document, 'div', 'llm-usage-segments')
  measures.setAttribute('role', 'group')
  measures.setAttribute('aria-label', 'Usage measure')
  for (const id of ['cost', 'requests', 'tokens'] as const) {
    const key = `metric-${id}`
    measures.append(button(METRIC_NAMES[id], key, filters.metric === id, 'llm-usage-segment', () => {
      filters.metric = id
      rerender(key)
    }))
  }
  controls.append(modes, measures)
  parts.push(controls)
  const allBuckets = usage.buckets.map((bucket) => ({ bucket, series: seriesFor(bucket, grouping, model.modelList, filters.modelColors) }))
  const legendSeries = new Map<string, UsageSeries>()
  for (const { series } of allBuckets) {
    for (const entry of series) legendSeries.set(entry.id, entry)
  }
  if (filters.selectedSeries && !legendSeries.has(filters.selectedSeries)) {
    const id = filters.selectedSeries
    legendSeries.set(id, {
      id, name: seriesName(id, grouping, model.modelList), color: seriesColor(id, grouping, filters.modelColors), totals: emptyTotals(),
    })
  }
  const legend = element(document, 'div', 'llm-usage-legend')
  legend.setAttribute('role', 'group')
  legend.setAttribute('aria-label', 'Chart legend')
  for (const entry of [...legendSeries.values()].sort((left, right) => left.id.localeCompare(right.id))) {
    const key = `series-${entry.id}`
    const item = button('', key, filters.selectedSeries === entry.id, 'llm-usage-legend-item', () => {
      filters.selectedSeries = filters.selectedSeries === entry.id ? null : entry.id
      rerender(key)
    })
    item.dataset.usageSeries = entry.id
    item.dataset.muted = String(filters.selectedSeries !== null && filters.selectedSeries !== entry.id)
    const swatch = element(document, 'span', 'llm-usage-swatch')
    swatch.style.background = entry.color
    item.append(swatch, element(document, 'span', '', entry.name))
    legend.append(item)
  }
  const buckets = allBuckets.map(({ bucket, series }) => ({
    bucket, series: filters.selectedSeries === null ? series : series.filter((entry) => entry.id === filters.selectedSeries),
  }))
  const periodTotals = totalOf(buckets.flatMap((bucket) => bucket.series))
  const summary = element(document, 'div', 'llm-usage-period-summary')
  const range = buckets.length > 0 ? `${dateLabel(buckets[0].bucket.startMs)} – ${dateLabel(buckets[buckets.length - 1].bucket.startMs)}` : 'Selected period'
  summary.append(
    element(document, 'p', 'llm-usage-label', range),
    element(document, 'p', 'llm-usage-period-value', metricLabel(periodTotals, filters.metric)),
    element(document, 'p', 'llm-usage-detail', `${METRIC_NAMES[filters.metric]} · ${detail(periodTotals)}`),
  )
  parts.push(summary)
  let selectedBar: HTMLButtonElement | null = null
  if (periodTotals.requests === 0 || buckets.length === 0) {
    parts.push(note('No matching usage in this period.'), legend)
  } else {
    const newest = buckets[buckets.length - 1]
    const selected = buckets.find(({ bucket }) => bucket.startMs === model.selectedStartMs) ?? newest
    const maxValue = Math.max(...buckets.map(({ series }) => metricValue(totalOf(series), filters.metric)))
    const chart = element(document, 'div', 'llm-usage-chart llm-usage-comparison-chart')
    chart.setAttribute('role', 'group')
    chart.setAttribute('aria-label', `${METRIC_NAMES[filters.metric]} per ${model.dataPeriod}`)
    for (const { bucket, series } of buckets) {
      const totals = totalOf(series)
      const label = bucketLabel(model.dataPeriod, bucket.startMs, bucket === newest.bucket)
      const description = [
        `${label}: ${metricLabel(totals, filters.metric)}, ${requestCount(totals.requests)}`,
        ...series.map((entry) => `${entry.name}: ${metricLabel(entry.totals, filters.metric)}`),
      ].join('\n')
      const bar = element(document, 'button', 'llm-usage-bar')
      bar.type = 'button'
      bar.title = description
      bar.setAttribute('aria-label', description)
      bar.setAttribute('aria-pressed', String(bucket === selected.bucket))
      bar.addEventListener('click', () => model.onSelectBucket(bucket.startMs))
      bar.addEventListener('keydown', (event) => {
        const current = buckets.findIndex((entry) => entry.bucket === bucket)
        const index = event.key === 'ArrowLeft' ? Math.max(0, current - 1)
          : event.key === 'ArrowRight' ? Math.min(buckets.length - 1, current + 1)
            : event.key === 'Home' ? 0 : event.key === 'End' ? buckets.length - 1 : null
        if (index === null) return
        event.preventDefault()
        model.onSelectBucket(buckets[index].bucket.startMs)
      })
      const stack = element(document, 'span', 'llm-usage-stack')
      for (const entry of series) {
        const mark = element(document, 'span', 'llm-usage-bar-mark')
        const value = metricValue(entry.totals, filters.metric)
        mark.style.height = `${maxValue > 0 ? value / maxValue * 100 : 0}%`
        mark.style.backgroundColor = entry.color
        mark.dataset.series = entry.id
        if (filters.metric === 'cost' && entry.totals.unpricedRequests > 0) {
          mark.className += ' is-unpriced'
          mark.title = formatLlmCost(entry.totals)
        }
        stack.append(mark)
      }
      if (totals.requests === 0) stack.append(element(document, 'span', 'llm-usage-bar-mark is-empty'))
      bar.append(stack)
      chart.append(bar)
      if (bucket === selected.bucket) selectedBar = bar
    }
    const chartTop = element(document, 'div', 'llm-usage-chart-scale')
    chartTop.append(
      element(document, 'span', '', filters.metric === 'tokens' ? 'Input + output + cache tokens' : METRIC_NAMES[filters.metric]),
      element(document, 'span', '', filters.metric === 'cost' ? usd(maxValue) : count(maxValue)),
    )
    const axis = element(document, 'div', 'llm-usage-axis')
    axis.append(element(document, 'span', '', dateLabel(buckets[0].bucket.startMs)), element(document, 'span', '', model.dataPeriod === 'day' ? 'Today' : 'This week'))
    const selectedTotals = totalOf(selected.series)
    const selectedValue = filters.metric === 'tokens' ? `${metricLabel(selectedTotals, 'tokens')} tokens`
      : filters.metric === 'requests' ? requestCount(selectedTotals.requests) : formatLlmCost(selectedTotals)
    const selectedDetail = filters.metric === 'cost' ? detail(selectedTotals)
      : `${formatLlmCost(selectedTotals)} · ${detail(selectedTotals)}`
    const headline = element(document, 'div', 'llm-usage-headline')
    headline.append(
      element(document, 'p', 'llm-usage-label', bucketLabel(model.dataPeriod, selected.bucket.startMs, selected === newest)),
      element(document, 'p', 'llm-usage-bucket-value', selectedValue),
      element(document, 'p', 'llm-usage-detail', selectedDetail),
    )
    const rows = element(document, 'ul', 'llm-usage-models llm-usage-breakdown')
    rows.setAttribute('aria-label', grouping === 'provider' ? 'By provider' : 'By model')
    for (const entry of [...selected.series].sort((left, right) => metricValue(right.totals, filters.metric) - metricValue(left.totals, filters.metric))) {
      const row = element(document, 'li', 'llm-usage-model')
      const name = element(document, 'span', 'llm-usage-model-name', entry.name)
      name.title = entry.name
      const share = element(document, 'span', 'llm-usage-share')
      const fill = element(document, 'span', 'llm-usage-share-fill')
      fill.style.background = entry.color
      const total = metricValue(selectedTotals, filters.metric)
      fill.style.width = `${total > 0 ? metricValue(entry.totals, filters.metric) / total * 100 : 0}%`
      share.append(fill)
      row.append(name, share, element(document, 'span', 'llm-usage-model-requests', requestCount(entry.totals.requests)), element(document, 'span', 'llm-usage-model-cost', metricLabel(entry.totals, filters.metric)))
      rows.append(row)
    }
    parts.push(chartTop, chart, axis, legend, headline, rows)
  }
  skippedWarning()
  body.replaceChildren(...parts)
  if (focusedControl) focusTargets.get(focusedControl)?.focus()
  else if (focusedBar) selectedBar?.focus()
  return selectedBar
}
