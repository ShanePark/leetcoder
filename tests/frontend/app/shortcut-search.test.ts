import { describe, expect, it } from 'vitest'
import { matchesShortcutSearch } from '../../../src/app/shortcut-search'
import { SHORTCUT_SECTIONS } from '../../../src/shortcuts'

const search = (query: string, mac = false): string[] => SHORTCUT_SECTIONS.flatMap((section) => (
  section.entries.filter((entry) => matchesShortcutSearch(entry, section.title, query, mac)).map((entry) => entry.id)
))
const all = SHORTCUT_SECTIONS.flatMap((section) => section.entries).length

describe('shortcut search', () => {
  it('shows everything until something is typed', () => {
    expect(search('')).toHaveLength(all)
    expect(search('  ')).toHaveLength(all)
  })

  it('finds a shortcut by what it does, ignoring case and word order', () => {
    expect(search('COMMENT')).toEqual(['toggle-comment'])
    expect(search('line duplicate')).toEqual(['duplicate-line'])
    expect(search('no such action')).toEqual([])
  })

  it('finds a whole section by its title', () => {
    expect(search('tool windows')).toEqual([
      'show-problems-tab', 'show-description-tab', 'show-tests-panel', 'show-git-panel',
    ])
  })

  it('finds a shortcut by its keys, however they are joined', () => {
    for (const query of ['ctrl+d', 'Ctrl + D', 'ctrl d', 'control d']) {
      expect(search(query), query).toEqual(['duplicate-line'])
    }
    expect(search('f2')).toEqual(['next-error'])
    expect(search('ctrl+,')).toEqual(['open-settings'])
    expect(search('alt+shift+f')).toEqual(['search-project'])
  })

  it('reads a single character as a key, not as part of a description', () => {
    expect(search('d')).toEqual(['duplicate-line'])
  })

  it('requires the keys to belong to one binding', () => {
    // Alt+S and Ctrl+S both save, but there is no Ctrl+Alt+S.
    expect(search('ctrl alt s')).toEqual([])
  })

  it('combines keys with a description', () => {
    expect(search('ctrl line')).toEqual([
      'duplicate-line', 'cut-line', 'copy', 'new-line-above', 'toggle-comment', 'move-line-up', 'move-line-down',
      'inline-field',
    ])
  })

  it('searches the keys of the platform being shown', () => {
    expect(search('cmd+d')).toEqual([])
    expect(search('cmd+d', true)).toEqual(['duplicate-line'])
    expect(search('command option l', true)).toEqual(['reformat'])
    expect(search('ctrl+d', true)).toEqual([])
  })
})
