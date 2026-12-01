import type { DailyProblem, ProblemFileEntry, ProblemStats } from '../backend'
import { iconFor } from '../icons'
import { sanitizeProblemHtml } from '../sanitize'

export type DailyProblemSelection = 'daily' | 'manual'

/** The small set of state needed to render the daily-problem card. */
export interface DailyProblemViewModel {
  problem: DailyProblem | null
  existingFile: ProblemFileEntry | null
  /** Whether `existingFile` is the file currently shown in the editor. */
  existingFileOpen: boolean
  projectValid: boolean
  busy: boolean
  dailyLoading: boolean
  dailyError: string | null
  problemSelection: DailyProblemSelection
  problemUrlDraft: string
  viewingToday: boolean
}

/** User actions leave state changes and asynchronous work with the app. */
export interface DailyProblemViewCallbacks {
  onLookupInput: (value: string) => void
  onLookupSubmit: (value: string) => void
  onRetry: () => void
  onBackToToday: () => void
  onOpenFile: (file: ProblemFileEntry) => void
  onCreateFile: () => void
}

export interface DailyProblemViewElements {
  header: HTMLElement
  /** The Description tab's content; the tab strip owns its visibility. */
  description: HTMLElement
}

export type DailyProblemViewRenderer = (model: DailyProblemViewModel) => void

interface DailyProblemRenderSnapshot {
  readonly problemId: string
  readonly problemTitle: string
  readonly problemDifficulty: string
  readonly problemUrl: string
  readonly problemSnippet: string
  readonly problemContent: string | null
  readonly problemAccepted: string
  readonly problemSubmission: string
  readonly problemAcRate: string
  readonly existingFilePath: string
  readonly existingFileName: string
  readonly existingFilePackage: ProblemFileEntry['packageSegment'] | ''
  readonly existingFileOpen: boolean
  readonly projectValid: boolean
  readonly busy: boolean
  readonly dailyLoading: boolean
  readonly dailyError: string | null
  readonly problemSelection: DailyProblemSelection
  readonly problemUrlDraft: string
  readonly viewingToday: boolean
}

/**
 * Create a renderer for the daily-problem card.
 *
 * The renderer owns only the description DOM cache. The app owns all state,
 * persistence, and asynchronous work and receives those actions through the
 * callbacks above.
 */
export function createDailyProblemView(
  elements: DailyProblemViewElements,
  callbacks: DailyProblemViewCallbacks,
): DailyProblemViewRenderer {
  let sanitizedDescriptionSource: string | null = null
  let sanitizedDescriptionElement: HTMLElement | null = null
  // Rebuilding the description only when it changes keeps its scroll position.
  let renderedDescriptionKey: string | null = null
  let currentCallbacks = callbacks
  let currentExistingFile: ProblemFileEntry | null = null
  let renderedSnapshot: DailyProblemRenderSnapshot | null = null

  return (model): void => {
    currentCallbacks = callbacks
    currentExistingFile = model.existingFile
    const nextSnapshot = dailyProblemRenderSnapshot(model)
    if (sameDailyProblemSnapshot(renderedSnapshot, nextSnapshot)) {
      return
    }
    renderedSnapshot = nextSnapshot

    const activeElement = document.activeElement
    const focusedLookup = activeElement instanceof HTMLInputElement
      && activeElement.classList.contains('problem-lookup-input')
      && elements.header.contains(activeElement)
    const lookupSelectionStart = focusedLookup ? activeElement.selectionStart : null
    const lookupSelectionEnd = focusedLookup ? activeElement.selectionEnd : null

    elements.header.innerHTML = ''
    const identity = document.createElement('div')
    identity.className = 'daily-problem'
    elements.header.append(identity)
    identity.append(renderProblemLookup(model, {
      onLookupInput: (value) => currentCallbacks.onLookupInput(value),
      onLookupSubmit: (value) => currentCallbacks.onLookupSubmit(value),
    }))
    if (focusedLookup) {
      const input = elements.header.querySelector<HTMLInputElement>('.problem-lookup-input')
      if (input) {
        input.focus()
        if (lookupSelectionStart !== null && lookupSelectionEnd !== null) {
          input.setSelectionRange(lookupSelectionStart, lookupSelectionEnd)
        }
      }
    }

    const problem = model.problem
    if (!problem) {
      renderDescriptionEmpty(
        elements.description,
        model.dailyLoading
          ? 'Loading description…'
          : model.dailyError ? 'Couldn’t load this problem' : 'No problem loaded',
      )
      if (model.dailyLoading) {
        identity.append(renderDailySkeleton())
      } else if (model.dailyError) {
        identity.append(renderDailyError(model, {
          onRetry: () => currentCallbacks.onRetry(),
        }))
      } else {
        const waiting = document.createElement('span')
        waiting.className = 'daily-waiting'
        waiting.textContent = 'Waiting for today’s problem…'
        identity.append(waiting)
      }
      return
    }

    const number = document.createElement('span')
    number.className = 'problem-number'
    number.textContent = `#${problem.frontendId}`

    const title = document.createElement('strong')
    title.className = 'problem-title'
    title.textContent = problem.title
    title.title = problem.title

    const difficulty = renderDifficulty(problem)

    const today = model.viewingToday
      ? document.createElement('span')
      : document.createElement('button')
    today.className = model.viewingToday
      ? 'daily-today-status'
      : 'secondary-button daily-today'
    if (model.viewingToday) {
      today.setAttribute('aria-label', 'Today’s problem')
      today.append(iconFor('calendarDays', 'button-icon'))
      today.append(document.createTextNode('Today’s problem'))
    } else {
      const todayButton = today as HTMLButtonElement
      todayButton.type = 'button'
      todayButton.title = 'Show today’s problem'
      todayButton.setAttribute('aria-label', 'Back to today')
      todayButton.disabled = model.busy || model.dailyLoading
      todayButton.append(iconFor('calendarDays', 'button-icon'))
      todayButton.append(document.createTextNode('Back to today'))
      todayButton.addEventListener('click', () => currentCallbacks.onBackToToday())
    }

    const link = document.createElement('a')
    link.className = 'icon-button daily-link'
    link.href = problem.url
    link.target = '_blank'
    link.rel = 'noreferrer noopener'
    link.setAttribute('aria-label', 'Open on LeetCode')
    link.title = 'Open on LeetCode'
    link.append(iconFor('externalLink', 'button-icon'))

    const actions = document.createElement('div')
    actions.className = 'daily-actions'

    const primary = document.createElement('button')
    primary.type = 'button'
    primary.className = 'primary-button daily-primary'
    const fileOpen = Boolean(model.existingFile) && model.existingFileOpen
    primary.textContent = fileOpen ? 'Opened' : model.existingFile ? 'Open file' : 'Create file'
    if (!model.projectValid) {
      primary.disabled = true
      primary.title = 'Choose a repository first'
    } else if (fileOpen) {
      primary.disabled = true
      primary.dataset.fileOpen = 'true'
      primary.title = 'This file is already open'
    } else {
      primary.disabled = model.busy
    }
    if (model.existingFile) {
      primary.addEventListener('click', () => {
        if (currentExistingFile) {
          currentCallbacks.onOpenFile(currentExistingFile)
        }
      })
    } else {
      primary.addEventListener('click', () => currentCallbacks.onCreateFile())
    }
    actions.append(primary)
    identity.append(number, title, difficulty, today, link)
    elements.header.append(actions)

    // Rendered while the tab is hidden too, so switching tabs only toggles
    // visibility; the sanitized DOM is reused until the content changes.
    renderDailyDescription(elements.description, problem)
  }

  function renderDailyDescription(container: HTMLElement, problem: DailyProblem): void {
    const content = problem.content && problem.content.trim().length > 0 ? problem.content : null
    const stats = problem.stats ?? null
    const key = JSON.stringify([problem.frontendId, problem.title, problem.difficulty, content, stats])
    if (renderedDescriptionKey === key) {
      return
    }
    renderedDescriptionKey = key

    container.innerHTML = ''
    container.append(renderDescriptionHeader(problem))
    container.append(content ? sanitizedDescription(content) : descriptionEmpty('No description available'))
    if (stats) {
      container.append(renderDescriptionStats(stats))
    }
  }

  function sanitizedDescription(content: string): HTMLElement {
    if (sanitizedDescriptionSource !== content || !sanitizedDescriptionElement) {
      const body = document.createElement('div')
      body.className = 'daily-description-body'
      body.append(sanitizeProblemHtml(content))
      sanitizedDescriptionSource = content
      sanitizedDescriptionElement = body
    }
    return sanitizedDescriptionElement
  }

  function renderDescriptionEmpty(container: HTMLElement, message: string): void {
    renderedDescriptionKey = null
    container.innerHTML = ''
    container.append(descriptionEmpty(message))
  }
}

function descriptionEmpty(message: string): HTMLElement {
  const empty = document.createElement('p')
  empty.className = 'muted-copy daily-description-empty'
  empty.textContent = message
  return empty
}

function renderDifficulty(problem: DailyProblem): HTMLElement {
  const difficulty = document.createElement('span')
  difficulty.className = `difficulty difficulty-${problem.difficulty.toLowerCase()}`
  difficulty.textContent = problem.difficulty
  return difficulty
}

function renderDescriptionHeader(problem: DailyProblem): HTMLElement {
  const header = document.createElement('header')
  header.className = 'daily-description-header'
  const title = document.createElement('h2')
  title.className = 'daily-description-title'
  title.textContent = `${problem.frontendId}. ${problem.title}`
  header.append(title, renderDifficulty(problem))
  return header
}

function renderDescriptionStats(stats: ProblemStats): HTMLElement {
  const line = document.createElement('p')
  line.className = 'daily-description-stats'
  const separator = document.createElement('span')
  separator.className = 'daily-stat-separator'
  separator.setAttribute('aria-hidden', 'true')
  separator.textContent = '·'
  line.append(
    renderStat('Accepted', `${stats.totalAccepted} / ${stats.totalSubmission}`),
    separator,
    renderStat('Acceptance Rate', stats.acRate),
  )
  return line
}

function renderStat(label: string, value: string): HTMLElement {
  const stat = document.createElement('span')
  stat.className = 'daily-stat'
  const labelElement = document.createElement('span')
  labelElement.className = 'daily-stat-label'
  labelElement.textContent = label
  const valueElement = document.createElement('span')
  valueElement.className = 'daily-stat-value'
  valueElement.textContent = value
  stat.append(labelElement, valueElement)
  return stat
}

function dailyProblemRenderSnapshot(model: DailyProblemViewModel): DailyProblemRenderSnapshot {
  const problem = model.problem
  const existingFile = model.existingFile
  return {
    problemId: problem?.frontendId ?? '',
    problemTitle: problem?.title ?? '',
    problemDifficulty: problem?.difficulty ?? '',
    problemUrl: problem?.url ?? '',
    problemSnippet: problem?.javaSnippet ?? '',
    problemContent: problem?.content ?? null,
    problemAccepted: problem?.stats?.totalAccepted ?? '',
    problemSubmission: problem?.stats?.totalSubmission ?? '',
    problemAcRate: problem?.stats?.acRate ?? '',
    existingFilePath: existingFile?.path ?? '',
    existingFileName: existingFile?.name ?? '',
    existingFilePackage: existingFile?.packageSegment ?? '',
    existingFileOpen: model.existingFileOpen,
    projectValid: model.projectValid,
    busy: model.busy,
    dailyLoading: model.dailyLoading,
    dailyError: model.dailyError,
    problemSelection: model.problemSelection,
    problemUrlDraft: model.problemUrlDraft,
    viewingToday: model.viewingToday,
  }
}

function sameDailyProblemSnapshot(
  previous: DailyProblemRenderSnapshot | null,
  next: DailyProblemRenderSnapshot,
): boolean {
  if (!previous) {
    return false
  }
  return previous.problemId === next.problemId
    && previous.problemTitle === next.problemTitle
    && previous.problemDifficulty === next.problemDifficulty
    && previous.problemUrl === next.problemUrl
    && previous.problemSnippet === next.problemSnippet
    && previous.problemContent === next.problemContent
    && previous.problemAccepted === next.problemAccepted
    && previous.problemSubmission === next.problemSubmission
    && previous.problemAcRate === next.problemAcRate
    && previous.existingFilePath === next.existingFilePath
    && previous.existingFileName === next.existingFileName
    && previous.existingFilePackage === next.existingFilePackage
    && previous.existingFileOpen === next.existingFileOpen
    && previous.projectValid === next.projectValid
    && previous.busy === next.busy
    && previous.dailyLoading === next.dailyLoading
    && previous.dailyError === next.dailyError
    && previous.problemSelection === next.problemSelection
    && previous.problemUrlDraft === next.problemUrlDraft
    && previous.viewingToday === next.viewingToday
}

function renderProblemLookup(
  model: DailyProblemViewModel,
  callbacks: Pick<DailyProblemViewCallbacks, 'onLookupInput' | 'onLookupSubmit'>,
): HTMLElement {
  const form = document.createElement('form')
  form.className = 'problem-lookup'
  form.setAttribute('aria-label', 'Load a LeetCode problem from its URL')

  const field = document.createElement('label')
  field.className = 'problem-lookup-field'
  field.title = 'Load a LeetCode problem from its URL'

  const input = document.createElement('input')
  input.className = 'problem-lookup-input'
  input.type = 'text'
  input.placeholder = 'Paste problem URL'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.value = model.problemUrlDraft
  input.setAttribute('aria-label', 'LeetCode problem URL')
  input.addEventListener('input', () => callbacks.onLookupInput(input.value))
  input.addEventListener('focus', () => input.select())
  field.append(input)

  const submit = document.createElement('button')
  submit.type = 'submit'
  submit.className = 'icon-button problem-lookup-submit'
  submit.setAttribute('aria-label', 'Load problem')
  submit.title = 'Load problem'
  submit.append(iconFor('arrowRight', 'button-icon'))
  submit.disabled = model.busy || model.dailyLoading
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    callbacks.onLookupSubmit(input.value)
  })

  form.append(field, submit)
  return form
}

function renderDailySkeleton(): HTMLElement {
  const skeleton = document.createElement('div')
  skeleton.className = 'daily-skeleton'
  skeleton.setAttribute('aria-label', 'Loading today’s problem')
  skeleton.setAttribute('role', 'progressbar')
  skeleton.setAttribute('aria-busy', 'true')
  for (const width of ['48px', '220px', '52px']) {
    const bar = document.createElement('span')
    bar.className = 'skeleton-bar'
    bar.style.width = width
    skeleton.append(bar)
  }
  return skeleton
}

function renderDailyError(
  model: DailyProblemViewModel,
  callbacks: Pick<DailyProblemViewCallbacks, 'onRetry'>,
): HTMLElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'daily-error'

  const message = document.createElement('span')
  message.className = 'daily-error-copy'
  message.textContent = 'Couldn’t load this problem'
  if (model.dailyError) {
    message.title = model.dailyError
  }

  const retry = document.createElement('button')
  retry.type = 'button'
  retry.className = 'text-button'
  retry.textContent = 'Retry'
  retry.disabled = model.dailyLoading
  retry.addEventListener('click', callbacks.onRetry)
  wrapper.append(message, retry)
  return wrapper
}
