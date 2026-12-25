import { formatShortcut, platformBindings, type ShortcutEntry } from '../shortcuts'
import { macShortcutDialogLabel } from './layout'

/** Full key names, as people type them, for the short ones the list prints. */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  control: 'ctrl',
  command: 'cmd',
  option: 'opt',
  escape: 'esc',
}

/** The key labels the shortcut list prints for an entry, the advertised one first. */
export function shortcutListLabels(entry: ShortcutEntry, macPlatform: boolean): string[] {
  return platformBindings(entry, macPlatform).map((binding) => {
    const label = formatShortcut(binding, macPlatform)
    return macPlatform ? macShortcutDialogLabel(binding, label) : label
  })
}

function searchWords(text: string): string[] {
  return text.toLowerCase().split(/[\s+]+/).filter(Boolean)
}

/**
 * Whether an entry answers a search for what it does, for its keys, or for both,
 * such as `comment`, `ctrl+d`, or `ctrl line`. Every word has to match, and the
 * words that name keys have to match within one binding. A single character only
 * names a key, because nearly every description contains it.
 */
export function matchesShortcutSearch(
  entry: ShortcutEntry,
  sectionTitle: string,
  query: string,
  macPlatform: boolean,
): boolean {
  const words = searchWords(query)
  const text = `${sectionTitle} ${entry.description}`.toLowerCase()
  return shortcutListLabels(entry, macPlatform).some((label) => {
    const keys = searchWords(label)
    return words.every((word) => {
      if (word.length === 1) return keys.includes(word)
      const keyName = KEY_ALIASES[word] ?? word
      return text.includes(word) || keys.some((key) => key.includes(keyName))
    })
  })
}
