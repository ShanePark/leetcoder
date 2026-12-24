import { SHORTCUT_SECTIONS } from '../shortcuts'
import { iconFor } from '../icons'
import { updateActionPresentation } from '../update-progress'
import type { UpdatePhase } from '../update-controller'
import {
  SETTINGS_SECTIONS,
  type FileContextMenuState,
  type GitChangedFile,
  type GitContextMenuState,
  type ProblemFileEntry,
  type SettingsSection,
  type ShortcutPlatform,
  type ThemeMode,
} from './types'
import { clampContextMenuPosition } from './layout'
import { discardGitChangesWarningMessage } from './file-helpers'
import { sameFilePath } from './path-helpers'
import { matchesShortcutSearch, shortcutListLabels } from './shortcut-search'

const FILE_CONTEXT_MENU_WIDTH = 156
const FILE_CONTEXT_MENU_HEIGHT = 108
const GIT_CONTEXT_MENU_WIDTH = 190
const GIT_CONTEXT_MENU_HEIGHT = 76

export interface AppMenuRenderOptions {
  open: boolean
  updatePhase: UpdatePhase
  settingsShortcutLabel: string
}

export interface SettingsDialogRenderOptions {
  open: boolean
  section: SettingsSection
  platform: ShortcutPlatform
  shortcutQuery: string
  themeMode: ThemeMode
}

export interface DiscardGitDialogRenderOptions {
  files: ReadonlyArray<Pick<GitChangedFile, 'path'>> | null
  busy: boolean
  gitBusy: boolean
}

export interface DeleteFileDialogRenderOptions {
  file: ProblemFileEntry | null
  busy: boolean
}

export interface FileContextMenuRenderOptions {
  context: FileContextMenuState | null
  busy: boolean
}

export interface GitContextMenuRenderOptions {
  context: GitContextMenuState | null
  files: GitChangedFile[]
  /** How many changes Discard acts on. */
  targetCount: number
  busy: boolean
  gitBusy: boolean
  loading: boolean
}

function requiredElement<T extends HTMLElement>(root: HTMLElement, selector: string): T {
  const match = root.querySelector<T>(selector)
  if (!match) {
    throw new Error(`Missing editor element: ${selector}`)
  }
  return match
}

/** Render the app menu state without reaching into the application controller. */
export function renderAppMenu(root: HTMLElement, options: AppMenuRenderOptions): void {
  const menu = root.querySelector<HTMLElement>('#app-menu')
  const button = root.querySelector<HTMLButtonElement>('#app-menu-button')
  const update = root.querySelector<HTMLButtonElement>('#update-menu-action')
  const settings = root.querySelector<HTMLButtonElement>('#settings-menu-action')
  const settingsShortcut = root.querySelector<HTMLElement>('#settings-menu-shortcut')
  if (!menu || !button || !update) {
    return
  }
  menu.hidden = !options.open
  button.setAttribute('aria-expanded', String(options.open))
  renderUpdateMenuItem(root, update, options.updatePhase)
  if (settings && settingsShortcut) {
    settingsShortcut.textContent = options.settingsShortcutLabel
    settings.title = `Open Settings (${options.settingsShortcutLabel})`
    settings.setAttribute('aria-label', `Settings (${options.settingsShortcutLabel})`)
  }
}

/**
 * Mirror the update phase in the menu item. A running build or restart keeps
 * the item enabled-looking but inert through aria-disabled; the controller
 * ignores activation in those phases.
 */
function renderUpdateMenuItem(root: HTMLElement, update: HTMLButtonElement, phase: UpdatePhase): void {
  const presentation = updateActionPresentation(phase)
  update.hidden = presentation === null
  if (!presentation) return
  update.setAttribute('aria-disabled', String(presentation.busy))
  update.setAttribute('aria-busy', String(presentation.busy))
  const label = root.querySelector<HTMLElement>('#update-menu-label')
  const detail = root.querySelector<HTMLElement>('#update-menu-detail')
  const icon = root.querySelector<HTMLElement>('#update-menu-icon')
  if (label) label.textContent = presentation.menuLabel
  if (detail) detail.textContent = presentation.menuDetail
  if (icon && icon.dataset.icon !== presentation.icon) {
    icon.dataset.icon = presentation.icon
    icon.replaceChildren(iconFor(presentation.icon, 'app-menu-action-icon'))
    icon.classList.toggle('is-spinning', presentation.busy)
  }
}

/** Render the about dialog visibility. */
export function renderAboutDialog(root: HTMLElement, open: boolean): void {
  const dialog = root.querySelector<HTMLElement>('#about-dialog')
  if (dialog) {
    dialog.hidden = !open
  }
}

/** Render appearance settings and the platform-specific shortcut reference. */
export function renderSettingsDialog(root: HTMLElement, options: SettingsDialogRenderOptions): void {
  const dialog = root.querySelector<HTMLElement>('#settings-dialog')
  if (!dialog) {
    return
  }
  dialog.hidden = !options.open
  for (const section of SETTINGS_SECTIONS) {
    const selected = section === options.section
    const tab = requiredElement<HTMLButtonElement>(root, `#settings-${section}-nav`)
    tab.classList.toggle('is-active', selected)
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
    requiredElement<HTMLElement>(root, `#settings-${section}-panel`).hidden = !selected
  }
  const keymapPanel = requiredElement<HTMLElement>(root, '#settings-keymap-panel')
  const linuxTab = requiredElement<HTMLButtonElement>(root, '#shortcuts-linux-tab')
  const macosTab = requiredElement<HTMLButtonElement>(root, '#shortcuts-macos-tab')
  const mac = options.platform === 'macos'
  for (const [tab, selected] of [[linuxTab, !mac], [macosTab, mac]] as const) {
    tab.classList.toggle('is-active', selected)
    tab.setAttribute('aria-selected', String(selected))
    tab.tabIndex = selected ? 0 : -1
  }
  const body = requiredElement<HTMLElement>(root, '#shortcuts-body')
  body.setAttribute('aria-labelledby', mac ? 'shortcuts-macos-tab' : 'shortcuts-linux-tab')
  body.innerHTML = ''
  keymapPanel.classList.toggle('is-macos', mac)
  root.querySelectorAll<HTMLInputElement>('#settings-form input[name="theme-mode"]').forEach((input) => {
    input.checked = input.value === options.themeMode
  })
  const search = requiredElement<HTMLInputElement>(root, '#shortcuts-search')
  if (search.value !== options.shortcutQuery) search.value = options.shortcutQuery
  for (const section of SHORTCUT_SECTIONS) {
    const entries = section.entries
      .filter((entry) => matchesShortcutSearch(entry, section.title, options.shortcutQuery, mac))
    if (entries.length === 0) continue
    const group = document.createElement('section')
    group.className = 'shortcuts-group'
    const heading = document.createElement('h3')
    heading.className = 'shortcuts-group-title'
    heading.textContent = section.title
    group.append(heading)
    const list = document.createElement('dl')
    list.className = 'shortcuts-list'
    for (const entry of entries) {
      const keys = document.createElement('dt')
      keys.className = 'shortcuts-keys'
      for (const [index, label] of shortcutListLabels(entry, mac).entries()) {
        if (index > 0) {
          keys.append(document.createTextNode(' / '))
        }
        const key = document.createElement('kbd')
        key.textContent = label
        key.setAttribute('aria-label', label)
        key.title = label
        keys.append(key)
      }
      const description = document.createElement('dd')
      description.className = 'shortcuts-description'
      description.textContent = entry.description
      list.append(keys, description)
    }
    group.append(list)
    body.append(group)
  }
  if (body.childElementCount === 0) {
    const empty = document.createElement('p')
    empty.className = 'shortcuts-empty'
    empty.setAttribute('role', 'status')
    empty.textContent = 'No matching shortcuts'
    body.append(empty)
  }
}

/** Render the destructive Git confirmation dialog. */
export function renderDiscardGitDialog(root: HTMLElement, options: DiscardGitDialogRenderOptions): void {
  const dialog = requiredElement<HTMLElement>(root, '#discard-git-dialog')
  const files = options.files
  dialog.hidden = !files
  if (!files) {
    requiredElement<HTMLElement>(root, '#discard-git-path').textContent = ''
    requiredElement<HTMLElement>(root, '#discard-git-message').textContent = ''
    return
  }
  requiredElement<HTMLElement>(root, '#discard-git-path').textContent = files.map((file) => file.path).join('\n')
  requiredElement<HTMLElement>(root, '#discard-git-message').textContent = discardGitChangesWarningMessage()
  requiredElement<HTMLButtonElement>(root, '#confirm-discard-git').disabled = options.busy || options.gitBusy
}

/** Render the file-delete confirmation dialog. */
export function renderDeleteFileDialog(root: HTMLElement, options: DeleteFileDialogRenderOptions): void {
  const dialog = requiredElement<HTMLElement>(root, '#delete-file-dialog')
  const file = options.file
  dialog.hidden = !file
  requiredElement<HTMLElement>(root, '#delete-file-name').textContent = file?.name ?? ''
  requiredElement<HTMLButtonElement>(root, '#confirm-delete-file').disabled = options.busy
}

/** Render the file context menu at a safe viewport position. */
export function renderFileContextMenu(root: HTMLElement, options: FileContextMenuRenderOptions): void {
  const menu = requiredElement<HTMLElement>(root, '#file-context-menu')
  const context = options.context
  if (!context) {
    menu.hidden = true
    return
  }
  const position = clampContextMenuPosition(
    context.x,
    context.y,
    FILE_CONTEXT_MENU_WIDTH,
    FILE_CONTEXT_MENU_HEIGHT,
  )
  menu.style.left = `${position.x}px`
  menu.style.top = `${position.y}px`
  menu.hidden = false
  // Keep action labels compact; the confirmation dialog names the target.
  requiredElement<HTMLElement>(root, '#duplicate-file-label').textContent = 'Duplicate'
  requiredElement<HTMLElement>(root, '#rename-file-label').textContent = 'Rename'
  requiredElement<HTMLElement>(root, '#delete-file-label').textContent = 'Delete'
  requiredElement<HTMLButtonElement>(root, '#duplicate-file-action').disabled = options.busy
  requiredElement<HTMLButtonElement>(root, '#rename-file-action').disabled = options.busy
  requiredElement<HTMLButtonElement>(root, '#delete-file-action').disabled = options.busy
}

/** Render the Git context menu only while its target remains in the status list. */
export function renderGitContextMenu(root: HTMLElement, options: GitContextMenuRenderOptions): void {
  const menu = requiredElement<HTMLElement>(root, '#git-context-menu')
  const context = options.context
  const fileStillChanged = context
    && options.files.some((file) => sameFilePath(file.path, context.file.path))
  if (!context || !fileStillChanged) {
    menu.hidden = true
    return
  }
  const position = clampContextMenuPosition(
    context.x,
    context.y,
    GIT_CONTEXT_MENU_WIDTH,
    GIT_CONTEXT_MENU_HEIGHT,
  )
  menu.style.left = `${position.x}px`
  menu.style.top = `${position.y}px`
  menu.hidden = false
  const disabled = options.busy || options.gitBusy || options.loading
  const discard = requiredElement<HTMLButtonElement>(root, '#git-discard-action')
  discard.textContent = options.targetCount > 1
    ? `Discard ${options.targetCount} Selected Changes`
    : 'Discard Changes'
  discard.disabled = disabled
  requiredElement<HTMLButtonElement>(root, '#git-show-file-action').disabled = disabled
}
