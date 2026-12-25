/**
 * The single source of truth for leetcoder's keyboard shortcuts.
 *
 * Bindings are written in CodeMirror's notation, where `Mod` is `Cmd` on macOS
 * and `Ctrl` elsewhere. The policy is that a shortcut is the *same physical
 * chord* on both platforms: macOS `Cmd` sits where Linux has `Alt`, so every
 * plain `Mod-` binding also gets an `Alt-` twin, and `Alt-` is the form Linux
 * advertises. The `Mod-` twin also works on Linux, as `Ctrl-`, where Linux
 * software gives that chord the same meaning; it is never the primary label.
 * Entries marked `linuxAltOnly` leave it out, because the chord means something
 * else there or nothing in particular. The explicit Ctrl bindings and
 * `Mod-Alt-*` chords are the platform-independent exceptions.
 *
 * Both forms are listed here so the in-app list matches what is registered.
 * The keymap, the in-app list, and every button, tooltip, and gutter hint read
 * from this file; never hardcode a label elsewhere, call
 * `shortcutLabel(id, macPlatform)`. Save shows as `Alt+S` on Linux and `⌘S` on
 * macOS; JavaDoc as `Alt+Shift+J` and `⇧⌘J`. Non-macOS labels order modifiers
 * `Ctrl`, `Alt`, `Shift`; macOS labels use the glyphs in binding order.
 *
 * macOS turns `Option`+letter into a typed glyph, so CodeMirror's key names do
 * not match `Alt-` bindings there. Every `Alt-` shortcut also needs an
 * `event.code` matcher registered in `altShortcutCommands` in `editor.ts`.
 */

export interface ShortcutEntry {
  /** Stable key for the labels rendered outside the shortcut list. */
  id: string
  /** Equivalent bindings, most idiomatic first. */
  bindings: readonly string[]
  description: string
  /** Leave the Ctrl twin unbound on Linux: its users expect something else from it. */
  linuxAltOnly?: boolean
  /** Show this entry in the compact hint strip on the empty editor. */
  hint?: boolean
}

export interface ShortcutSection {
  title: string
  entries: readonly ShortcutEntry[]
}

/** Keyboard fields used when matching a shortcut outside CodeMirror. */
export interface ShortcutKeyEvent {
  key: string
  /** Physical key code for bindings whose modified form may compose. */
  code?: string
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
}

export type RunShortcutId = 'run-test-at-cursor' | 'run-test'

/** App-level shortcuts that act on tool windows and Git wherever focus is. */
export type WorkspaceShortcutId =
  | 'show-problems-tab'
  | 'show-description-tab'
  | 'show-tests-panel'
  | 'show-git-panel'
  | 'git-commit'
  | 'git-commit-push'

export const SHORTCUT_SECTIONS: readonly ShortcutSection[] = [
  {
    title: 'Editing',
    entries: [
      { id: 'increase-editor-font-size', bindings: ['Shift-Mod-=', 'Shift-Alt-='], description: 'Increase editor font size' },
      { id: 'decrease-editor-font-size', bindings: ['Shift-Mod--', 'Shift-Alt--'], description: 'Decrease editor font size' },
      { id: 'duplicate-line', bindings: ['Mod-d', 'Alt-d'], description: 'Duplicate line', hint: true },
      // Ctrl+Backspace deletes the word before the cursor on Linux.
      { id: 'delete-line', bindings: ['Mod-Backspace', 'Alt-Backspace'], description: 'Delete line', linuxAltOnly: true },
      { id: 'cut-line', bindings: ['Mod-x', 'Alt-x'], description: 'Cut line or selection' },
      { id: 'copy', bindings: ['Mod-c', 'Alt-c'], description: 'Copy line or selection' },
      { id: 'paste', bindings: ['Mod-v', 'Alt-v'], description: 'Paste' },
      { id: 'select-all', bindings: ['Mod-a', 'Alt-a'], description: 'Select all' },
      { id: 'insert-javadoc', bindings: ['Shift-Mod-j', 'Shift-Alt-j'], description: 'Insert JavaDoc', linuxAltOnly: true, hint: true },
      { id: 'complete-statement', bindings: ['Shift-Mod-Enter', 'Shift-Alt-Enter'], description: 'Complete current statement' },
      { id: 'new-line-below', bindings: ['Shift-Enter'], description: 'Start a new line below' },
      { id: 'new-line-above', bindings: ['Mod-Alt-Enter'], description: 'Start a new line above' },
      { id: 'show-intentions', bindings: ['Mod-Enter', 'Alt-Enter'], description: 'Show code actions' },
      { id: 'complete', bindings: ['Ctrl-Space'], description: 'Complete', hint: true },
      { id: 'show-parameter-info', bindings: ['Mod-p', 'Alt-p'], description: 'Show parameter info' },
      { id: 'toggle-comment', bindings: ['Mod-/', 'Alt-/'], description: 'Toggle line comment' },
      { id: 'undo', bindings: ['Mod-z', 'Alt-z'], description: 'Undo' },
      { id: 'redo', bindings: ['Shift-Mod-z', 'Shift-Alt-z'], description: 'Redo' },
      { id: 'move-line-up', bindings: ['Shift-Mod-ArrowUp', 'Shift-Alt-ArrowUp'], description: 'Move line up' },
      { id: 'move-line-down', bindings: ['Shift-Mod-ArrowDown', 'Shift-Alt-ArrowDown'], description: 'Move line down' },
      { id: 'reformat', bindings: ['Mod-Alt-l'], description: 'Reformat code' },
      { id: 'introduce-variable', bindings: ['Mod-Alt-v'], description: 'Introduce variable' },
      { id: 'extract-method', bindings: ['Mod-Alt-m'], description: 'Extract method' },
      { id: 'inline-field', bindings: ['Mod-Alt-n'], description: 'Inline variable, field, or method' },
      { id: 'rename-method', bindings: ['Shift-F6'], description: 'Rename symbol' },
      { id: 'expand-template', bindings: ['Tab'], description: 'Expand live template / next template field' },
      { id: 'finish-template', bindings: ['Enter'], description: 'Finish live template' },
    ],
  },
  {
    title: 'File',
    entries: [
      { id: 'save', bindings: ['Mod-s', 'Alt-s'], description: 'Save', hint: true },
      { id: 'close-tab', bindings: ['Mod-w', 'Alt-w'], description: 'Close tab' },
      { id: 'close-all-tabs', bindings: ['Shift-Mod-w', 'Shift-Alt-w'], description: 'Close all tabs' },
    ],
  },
  {
    title: 'Run',
    entries: [
      // Ctrl is intentional here: these platform-independent run chords are the
      // same on macOS and Linux, so they have no Mod/Alt platform twin.
      { id: 'run-test', bindings: ['Ctrl-r'], description: 'Rerun last run', hint: true },
      { id: 'run-test-at-cursor', bindings: ['Ctrl-Shift-r'], description: 'Run test at cursor', hint: true },
    ],
  },
  {
    title: 'Navigation',
    entries: [
      // Ctrl+ArrowRight moves by word on Linux.
      { id: 'move-to-line-end', bindings: ['Mod-ArrowRight', 'Alt-ArrowRight'], description: 'Move to line end', linuxAltOnly: true },
      { id: 'goto-definition', bindings: ['Mod-Click', 'Alt-Click', 'Mod-b', 'Alt-b'], description: 'Go to definition', hint: true },
      { id: 'go-back', bindings: ['Mod-Alt-ArrowLeft'], description: 'Go back after a jump' },
      { id: 'go-forward', bindings: ['Mod-Alt-ArrowRight'], description: 'Go forward after a jump' },
      { id: 'find', bindings: ['Mod-f', 'Alt-f'], description: 'Find in file' },
      { id: 'search-project', bindings: ['Shift-Mod-f', 'Shift-Alt-f'], description: 'Search project', hint: true },
      { id: 'focus-file-search', bindings: ['Shift-Mod-o', 'Shift-Alt-o'], description: 'Focus file search', linuxAltOnly: true },
      { id: 'next-error', bindings: ['F2'], description: 'Next error' },
      { id: 'open-settings', bindings: ['Mod-,', 'Alt-,'], description: 'Open settings' },
      // Alt+/ is the physical Linux twin of Cmd+/ (toggle comment). Keep the
      // shortcut list on a shifted chord so the two actions remain distinct.
      { id: 'show-shortcuts', bindings: ['Shift-Mod-/', 'Shift-Alt-/'], description: 'Show this shortcut list' },
    ],
  },
  {
    title: 'Tool windows',
    entries: [
      // Ctrl+digit selects a tab by its position in tabbed Linux software.
      { id: 'show-problems-tab', bindings: ['Mod-1', 'Alt-1'], description: 'Show or hide Problems', linuxAltOnly: true },
      { id: 'show-description-tab', bindings: ['Mod-2', 'Alt-2'], description: 'Show or hide Description', linuxAltOnly: true },
      { id: 'show-tests-panel', bindings: ['Mod-4', 'Alt-4'], description: 'Show Tests', linuxAltOnly: true },
      { id: 'show-git-panel', bindings: ['Mod-9', 'Alt-9'], description: 'Show Git', linuxAltOnly: true },
    ],
  },
  {
    title: 'Git',
    entries: [
      { id: 'git-commit', bindings: ['Mod-k', 'Alt-k'], description: 'Commit, or focus the commit message' },
      { id: 'git-commit-push', bindings: ['Mod-Alt-k'], description: 'Commit and push, or focus the commit message' },
      { id: 'git-select-all-rows', bindings: ['Mod-a', 'Alt-a'], description: 'Select every changed file in the list' },
      { id: 'git-clear-row-selection', bindings: ['Escape'], description: 'Select only the file whose diff is shown' },
      { id: 'git-confirm-commit', bindings: ['Enter'], description: 'Confirm the commit dialog' },
      // The native dialog cancels on Escape; this entry only supplies its label.
      { id: 'git-cancel-commit', bindings: ['Escape'], description: 'Cancel the commit dialog' },
    ],
  },
  {
    title: 'AI review',
    entries: [
      { id: 'ai-accept-change', bindings: ['Enter'], description: 'Accept the proposed code change' },
      // The native dialog closes on Escape; this entry only supplies its label.
      { id: 'ai-close-change', bindings: ['Escape'], description: 'Close the proposed change without deciding' },
    ],
  },
]

const MAC_SYMBOLS: Readonly<Record<string, string>> = {
  Shift: '⇧',
  Mod: '⌘',
  Cmd: '⌘',
  Alt: '⌥',
  Ctrl: '⌃',
}

const OTHER_NAMES: Readonly<Record<string, string>> = {
  Shift: 'Shift',
  Mod: 'Ctrl',
  Cmd: 'Ctrl',
  Alt: 'Alt',
  Ctrl: 'Ctrl',
}

/** How non-macOS platforms conventionally order modifier names. */
const OTHER_ORDER: readonly string[] = ['Ctrl', 'Alt', 'Shift']

/** Shorter display names for CodeMirror key names. */
const KEY_LABELS: Readonly<Record<string, string>> = { Escape: 'Esc' }

/**
 * Render one CodeMirror binding for display. macOS uses the stacked modifier
 * glyphs; every other platform uses `+`-joined names.
 */
export function formatShortcut(binding: string, macPlatform: boolean): string {
  const parts = binding.split(/-(?!$)/)
  const key = parts[parts.length - 1]
  const modifiers = parts.slice(0, -1)
  const label = key.length === 1 ? key.toUpperCase() : KEY_LABELS[key] ?? key
  if (macPlatform) {
    // The bindings are already authored in Apple's reading order.
    return `${modifiers.map((modifier) => MAC_SYMBOLS[modifier] ?? modifier).join('')}${label}`
  }
  const names = modifiers.map((modifier) => OTHER_NAMES[modifier] ?? modifier)
  names.sort((left, right) => OTHER_ORDER.indexOf(left) - OTHER_ORDER.indexOf(right))
  return [...names, label].join('+')
}

/**
 * An entry's bindings with the one this platform advertises first: the `Cmd`
 * form on macOS; its `Alt` twin everywhere else, then the `Ctrl` form unless the
 * entry is `linuxAltOnly`. Shortcuts with only one binding, or with no twin to
 * choose between, are returned unchanged.
 */
export function platformBindings(
  entry: ShortcutEntry,
  macPlatform: boolean,
): readonly string[] {
  const platformIndependent = entry.bindings.filter((binding) => (
    binding.includes('Mod-Alt-')
    || (!binding.includes('Mod-') && !binding.includes('Alt-'))
  ))
  const withModifier = (modifier: string) => entry.bindings.filter((binding) => (
    binding.includes(modifier) && !binding.includes('Mod-Alt-')
  ))
  const platformSpecific = macPlatform
    ? withModifier('Mod-')
    : [...withModifier('Alt-'), ...(entry.linuxAltOnly ? [] : withModifier('Mod-'))]
  const bindings = [...platformSpecific, ...platformIndependent]
  if (bindings.length === 0) {
    return entry.bindings
  }
  return bindings
}

/** The single binding this platform advertises for an entry. */
export function primaryShortcut(entry: ShortcutEntry, macPlatform: boolean): string {
  return formatShortcut(platformBindings(entry, macPlatform)[0], macPlatform)
}

const ENTRIES_BY_ID: ReadonlyMap<string, ShortcutEntry> = new Map(
  SHORTCUT_SECTIONS.flatMap((section) => section.entries).map((entry) => [entry.id, entry]),
)

/** Return the bindings registered for a shortcut, for keymaps and matchers. */
export function shortcutBindings(id: string): readonly string[] {
  const entry = ENTRIES_BY_ID.get(id)
  if (!entry) {
    throw new Error(`Unknown shortcut id: ${id}`)
  }
  return entry.bindings
}

/** Bind only the shortcut forms intended for the current operating system. */
export function platformShortcutBindings(id: string, macPlatform: boolean): readonly string[] {
  const entry = ENTRIES_BY_ID.get(id)
  if (!entry) {
    throw new Error(`Unknown shortcut id: ${id}`)
  }
  return platformBindings(entry, macPlatform)
}

/**
 * The physical key code for a letter or digit binding. Alt/Option can compose
 * these keys into another character, so Alt chords also match on `event.code`.
 */
function physicalKeyCode(key: string | undefined): string | null {
  if (key && /^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`
  if (key && /^[0-9]$/.test(key)) return `Digit${key}`
  return null
}

function matchesShortcutBinding(event: ShortcutKeyEvent, binding: string): boolean {
  const parts = binding.split('-')
  const key = parts.pop()
  const keyMatches = key && (
    event.key.toLowerCase() === key.toLowerCase()
    || (event.altKey && event.code === physicalKeyCode(key))
  )
  if (!keyMatches) {
    return false
  }
  const modifiers = new Set(parts)
  return event.shiftKey === modifiers.has('Shift')
    && event.altKey === modifiers.has('Alt')
    && event.metaKey === (modifiers.has('Mod') || modifiers.has('Cmd'))
    && event.ctrlKey === modifiers.has('Ctrl')
}

/** Match the platform-specific settings shortcut for app-level key handlers. */
export function isSettingsShortcut(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return platformShortcutBindings('open-settings', macPlatform)
    .some((binding) => matchesPlatformBinding(event, binding, macPlatform))
}

/** Match the platform-specific shortcut that focuses the file explorer search. */
export function isFileSearchShortcut(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return platformShortcutBindings('focus-file-search', macPlatform)
    .some((binding) => matchesPlatformBinding(event, binding, macPlatform))
}

/** Match Ctrl+Shift+/ off macOS, where Shift turns the slash into another key. */
export function isShortcutHelpCtrlShortcut(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return !macPlatform
    && event.code === 'Slash'
    && event.ctrlKey
    && event.shiftKey
    && !event.altKey
    && !event.metaKey
}

/** Match the key that confirms the open commit dialog. */
export function isCommitConfirmShortcut(event: ShortcutKeyEvent): boolean {
  return shortcutBindings('git-confirm-commit')
    .some((binding) => matchesShortcutBinding(event, binding))
}

/** Match the key that accepts the change in the open proposed-change dialog. */
export function isProposalAcceptShortcut(event: ShortcutKeyEvent): boolean {
  return shortcutBindings('ai-accept-change')
    .some((binding) => matchesShortcutBinding(event, binding))
}

/** Match the shortcut that selects every row while the changed-file list has focus. */
export function isGitSelectAllRowsShortcut(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return shortcutBindings('git-select-all-rows')
    .some((binding) => matchesPlatformBinding(event, binding, macPlatform))
}

/** Match the key that drops the changed-file list's multi-row selection. */
export function isGitClearRowSelectionShortcut(event: ShortcutKeyEvent): boolean {
  return shortcutBindings('git-clear-row-selection')
    .some((binding) => matchesShortcutBinding(event, binding))
}

/** Match the platform-specific shortcut that searches the open project. */
export function isProjectSearchShortcut(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return shortcutBindings('search-project')
    .some((binding) => matchesPlatformBinding(event, binding, macPlatform))
}

/** Match a binding with `Mod` resolved to Cmd on macOS and Ctrl elsewhere. */
function matchesPlatformBinding(
  event: ShortcutKeyEvent,
  binding: string,
  macPlatform: boolean,
): boolean {
  const parts = binding.split('-')
  const key = parts.pop()
  const keyMatches = key && (
    event.key.toLowerCase() === key.toLowerCase()
    || (key === ',' && event.code === 'Comma')
    || (event.altKey && event.code === physicalKeyCode(key))
  )
  if (!keyMatches) {
    return false
  }
  const modifiers = new Set(parts)
  const hasMod = modifiers.has('Mod') || modifiers.has('Cmd')
  return event.shiftKey === modifiers.has('Shift')
    && event.altKey === modifiers.has('Alt')
    && event.metaKey === (modifiers.has('Cmd') || (hasMod && macPlatform))
    && event.ctrlKey === (modifiers.has('Ctrl') || (hasMod && !macPlatform))
}

const WORKSPACE_SHORTCUTS: readonly WorkspaceShortcutId[] = [
  'show-problems-tab',
  'show-description-tab',
  'show-tests-panel',
  'show-git-panel',
  'git-commit',
  'git-commit-push',
]

/**
 * Identify a tool-window or Git shortcut from a keyboard event, using the
 * chords bound on this platform: Cmd on macOS, Alt and the Ctrl twins elsewhere,
 * and the platform-independent `Mod-Alt-` commit-and-push chord on both.
 */
export function workspaceShortcutAction(
  event: ShortcutKeyEvent,
  macPlatform: boolean,
): WorkspaceShortcutId | null {
  return WORKSPACE_SHORTCUTS.find((id) => (
    platformShortcutBindings(id, macPlatform)
      .some((binding) => matchesPlatformBinding(event, binding, macPlatform))
  )) ?? null
}

/** The modifier this platform's labels advertise: Cmd on macOS, Alt elsewhere. */
export function advertisedModifierKey(macPlatform: boolean): 'Meta' | 'Alt' {
  return macPlatform ? 'Meta' : 'Alt'
}

/** A press of the advertised modifier with no other modifier held. */
export function isAdvertisedModifierPress(event: ShortcutKeyEvent, macPlatform: boolean): boolean {
  return event.key === advertisedModifierKey(macPlatform)
    && !event.shiftKey
    && !event.ctrlKey
    && (macPlatform ? !event.altKey : !event.metaKey)
}

/** Identify one of the fixed Ctrl run chords from a keyboard event. */
export function runShortcutAction(event: ShortcutKeyEvent): RunShortcutId | null {
  const runShortcuts: readonly RunShortcutId[] = ['run-test-at-cursor', 'run-test']
  return runShortcuts.find((id) => (
    shortcutBindings(id).some((binding) => matchesShortcutBinding(event, binding))
  )) ?? null
}

/**
 * The label to print for a shortcut mentioned outside the shortcut list, so
 * buttons, tooltips, and gutter hints never drift from what is bound.
 */
export function shortcutLabel(id: string, macPlatform: boolean): string {
  const entry = ENTRIES_BY_ID.get(id)
  if (!entry) {
    throw new Error(`Unknown shortcut id: ${id}`)
  }
  return primaryShortcut(entry, macPlatform)
}

/** The compact `keys → label` pairs shown on the empty editor. */
export function shortcutHints(macPlatform: boolean): Array<[string, string]> {
  return SHORTCUT_SECTIONS.flatMap((section) => section.entries)
    .filter((entry) => entry.hint)
    .map((entry) => [primaryShortcut(entry, macPlatform), entry.description])
}
