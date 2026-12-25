import { closeCompletion } from '@codemirror/autocomplete'
import { Prec, StateEffect, StateField, type Extension } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  showTooltip,
  type DecorationSet,
  type TooltipView,
  type ViewUpdate,
} from '@codemirror/view'
import { documentLoad } from '../document-load'

export interface EditorChoice {
  label: string
  /** Secondary text shown after the label. */
  detail?: string
  /** Document ranges marked while this choice is selected. */
  highlights?: readonly { from: number; to: number }[]
  /**
   * Called once the popup has closed, on the document and selection it was
   * opened with. It may open another popup.
   */
  run: (view: EditorView) => void
}

export interface EditorChoiceList {
  /** The popup's accessible name; `showTitle` also puts it above the choices. */
  title: string
  showTitle?: boolean
  /** The document position the popup points at. */
  anchor: number
  choices: readonly EditorChoice[]
}

export interface EditorChoicesState extends EditorChoiceList {
  selectedIndex: number
}

const setEditorChoices = StateEffect.define<EditorChoicesState | null>()

/** The open choice popup, if any. */
export const editorChoicesState = StateField.define<EditorChoicesState | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setEditorChoices)) return effect.value
    }
    // Choices hold positions and edits planned for the text they were opened on.
    if (transaction.docChanged || transaction.selection || transaction.annotation(documentLoad)) return null
    return value
  },
  provide: (field) => [
    // One shared `create` keeps the popup element while the selection moves.
    showTooltip.from(field, (value) => value && {
      pos: value.anchor,
      above: false,
      arrow: true,
      create: createChoicesTooltip,
    }),
    EditorView.decorations.from(field, choiceHighlights),
  ],
})

function choiceHighlights(value: EditorChoicesState | null): DecorationSet {
  const ranges = value?.choices[value.selectedIndex]?.highlights ?? []
  return Decoration.set(ranges
    .filter((range) => range.from < range.to)
    .map((range) => Decoration.mark({ class: 'cm-choice-highlight' }).range(range.from, range.to)), true)
}

function choose(view: EditorView, index: number): boolean {
  const choice = view.state.field(editorChoicesState, false)?.choices[index]
  if (!choice) return false
  closeEditorChoices(view)
  view.focus()
  choice.run(view)
  return true
}

function selectChoice(view: EditorView, index: number): void {
  const value = view.state.field(editorChoicesState, false)
  if (!value || index === value.selectedIndex) return
  view.dispatch({ effects: setEditorChoices.of({ ...value, selectedIndex: index }) })
}

function createChoicesTooltip(view: EditorView): TooltipView {
  const dom = document.createElement('div')
  dom.className = 'cm-choice-popup'
  // Keep the focus, and with it the keyboard, in the editor.
  dom.addEventListener('mousedown', (event) => event.preventDefault())
  const title = document.createElement('div')
  title.className = 'cm-choice-title'
  const list = document.createElement('div')
  list.className = 'cm-choice-list'
  list.setAttribute('role', 'listbox')
  dom.append(title, list)

  let choices: readonly EditorChoice[] | null = null
  let items: HTMLElement[] = []
  let pointer: { x: number; y: number } | null = null

  const render = (value: EditorChoicesState) => {
    choices = value.choices
    title.textContent = value.title
    title.hidden = !value.showTitle
    list.setAttribute('aria-label', value.title)
    items = value.choices.map((choice, index) => {
      const item = document.createElement('div')
      item.className = 'cm-choice-item'
      item.setAttribute('role', 'option')
      const label = document.createElement('span')
      label.className = 'cm-choice-label'
      label.textContent = choice.label
      item.append(label)
      if (choice.detail) {
        const detail = document.createElement('span')
        detail.className = 'cm-choice-detail'
        detail.textContent = choice.detail
        item.append(detail)
      }
      item.title = choice.detail ? `${choice.label}\n${choice.detail}` : choice.label
      item.addEventListener('mousemove', (event) => {
        // Opening or scrolling the list under a resting pointer also reports a move.
        const moved = pointer !== null && (pointer.x !== event.clientX || pointer.y !== event.clientY)
        pointer = { x: event.clientX, y: event.clientY }
        if (moved) selectChoice(view, index)
      })
      item.addEventListener('click', () => choose(view, index))
      return item
    })
    list.replaceChildren(...items)
  }

  const sync = (value: EditorChoicesState | null | undefined) => {
    if (!value) return
    if (value.choices !== choices) render(value)
    for (const [index, item] of items.entries()) {
      item.setAttribute('aria-selected', String(index === value.selectedIndex))
    }
    const selected = items[value.selectedIndex]
    if (!selected) return
    const bottom = selected.offsetTop + selected.offsetHeight
    if (selected.offsetTop < list.scrollTop) list.scrollTop = selected.offsetTop
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight
  }

  sync(view.state.field(editorChoicesState, false))
  return { dom, update: (update: ViewUpdate) => sync(update.state.field(editorChoicesState, false)) }
}

const choicesTheme = EditorView.baseTheme({
  '.cm-choice-popup': {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 'min(280px, calc(100vw - 24px))',
    maxWidth: 'min(640px, calc(100vw - 24px))',
    padding: '4px',
  },
  '.cm-choice-title': {
    padding: '4px 8px 6px',
    color: 'var(--text-dim)',
    fontSize: '12px',
  },
  '.cm-choice-list': {
    position: 'relative',
    maxHeight: 'min(320px, 45vh)',
    overflowX: 'hidden',
    overflowY: 'auto',
  },
  '.cm-choice-item': {
    display: 'flex',
    alignItems: 'baseline',
    gap: '16px',
    padding: '6px 8px',
    borderRadius: '4px',
    cursor: 'pointer',
    fontSize: '13px',
  },
  '.cm-choice-item[aria-selected=true]': {
    backgroundColor: 'var(--accent-soft)',
  },
  '.cm-choice-label': {
    flex: '0 1 auto',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: '600',
  },
  // The detail gives way first when both do not fit.
  '.cm-choice-detail': {
    flex: '0 1000 auto',
    minWidth: '0',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--text-dim)',
    fontSize: '12px',
  },
  '.cm-choice-highlight': {
    backgroundColor: 'var(--accent-soft)',
    outline: '1px solid var(--accent)',
    borderRadius: '2px',
  },
})

/** Open a popup that lets the user pick one of the choices. The first one is preselected. */
export function showEditorChoices(view: EditorView, list: EditorChoiceList): boolean {
  if (list.choices.length === 0) return false
  // Both popups answer to the arrow keys and Enter.
  closeCompletion(view)
  view.dispatch({ effects: setEditorChoices.of({ ...list, selectedIndex: 0 }) })
  view.focus()
  return true
}

/** Close the popup without choosing. */
export function closeEditorChoices(view: EditorView): boolean {
  if (!view.state.field(editorChoicesState, false)) return false
  view.dispatch({ effects: setEditorChoices.of(null) })
  return true
}

/** Run the selected choice of the open popup. */
export function runSelectedEditorChoice(view: EditorView): boolean {
  const value = view.state.field(editorChoicesState, false)
  return value ? choose(view, value.selectedIndex) : false
}

function moveSelection(step: number): (view: EditorView) => boolean {
  return (view) => {
    const value = view.state.field(editorChoicesState, false)
    if (!value) return false
    const count = value.choices.length
    selectChoice(view, (value.selectedIndex + step + count) % count)
    return true
  }
}

/** Tab neither chooses nor edits the text behind an open popup. */
function ignoreWhileOpen(view: EditorView): boolean {
  return Boolean(view.state.field(editorChoicesState, false))
}

/** The popup and its keys. Listing it more than once in a configuration is harmless. */
export const editorChoicesExtension: Extension = [
  editorChoicesState,
  choicesTheme,
  EditorView.focusChangeEffect.of((state, focusing) => (
    !focusing && state.field(editorChoicesState, false) ? setEditorChoices.of(null) : null
  )),
  Prec.highest(keymap.of([
    { key: 'ArrowDown', run: moveSelection(1) },
    { key: 'ArrowUp', run: moveSelection(-1) },
    { key: 'Enter', run: runSelectedEditorChoice },
    { key: 'Tab', run: ignoreWhileOpen, shift: ignoreWhileOpen },
    { key: 'Escape', run: closeEditorChoices },
  ])),
]
