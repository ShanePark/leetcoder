import { history, redo, undo, undoDepth } from '@codemirror/commands'
import {
  EditorSelection,
  EditorState,
  Transaction,
  type Extension,
  type TransactionSpec,
} from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { java } from '../../../src/java-language'
import { documentLoad } from '../../../src/editor/document-load'
import {
  duplicateLineOrSelection,
  moveJavaStatementDown,
  toggleJavaComment,
} from '../../../src/editor/editing'
import {
  cancelJavaRename,
  finishJavaRename,
  isJavaRenameActive,
  javaRenameExtension,
  leaveJavaRename,
  renameJavaSymbol,
  startLinkedName,
} from '../../../src/editor/rename'
import { javaSymbolHighlights } from '../../../src/editor/symbol-highlighting'

const SOURCE = `class A {
    int f(int value) { return value + value; }
}`

interface Harness {
  view: EditorView
  text: () => string
  cursor: () => number[][]
  type: (text: string) => void
  press: (key: string) => boolean
  errors: string[]
}

/** A view without a DOM that takes every form of `dispatch` and runs the update listeners. */
function editor(doc: string, position: number, extensions: Extension = []): Harness {
  let state = EditorState.create({
    doc,
    selection: { anchor: position },
    extensions: [java(), history(), javaRenameExtension, javaSymbolHighlights, extensions],
  })
  const view = {
    get state() {
      return state
    },
    dispatch: (...input: Array<TransactionSpec | readonly Transaction[]>) => {
      const transactions = Array.isArray(input[0])
        ? input[0] as readonly Transaction[]
        : input[0] instanceof Transaction ? [input[0]] : [state.update(...input as TransactionSpec[])]
      for (const tr of transactions) {
        if (tr.startState !== state) throw new RangeError('The transaction does not start from the current state')
        state = tr.state
      }
      for (const listener of state.facet(EditorView.updateListener)) listener({ view, state } as never)
    },
  } as unknown as EditorView
  const errors: string[] = []
  return {
    view,
    errors,
    text: () => state.doc.toString(),
    cursor: () => state.selection.ranges.map(({ from, to }) => [from, to]),
    type: (text) => {
      for (const character of text) view.dispatch(state.replaceSelection(character), { userEvent: 'input.type' })
    },
    press: (key) => state.facet(keymap).flat().some((binding) => binding.key === key && binding.run?.(view)),
  }
}

function renaming(position = SOURCE.lastIndexOf('value') + 2, extensions?: Extension): Harness {
  const harness = editor(SOURCE, position, extensions)
  expect(renameJavaSymbol(harness.view, (message) => harness.errors.push(message))).toBe(true)
  return harness
}

const named = (name: string): string => SOURCE.replaceAll('value', name)

describe('typing a new name in place', () => {
  it('keeps one cursor and every occurrence equal', () => {
    const harness = renaming()
    const start = SOURCE.lastIndexOf('value')
    expect(harness.cursor()).toEqual([[start, start + 'value'.length]])

    harness.type('ab')

    expect(harness.text()).toBe(named('ab'))
    const cursor = named('ab').lastIndexOf('ab') + 2
    expect(harness.cursor()).toEqual([[cursor, cursor]])
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
  })

  it('edits inside the name and lets it become empty', () => {
    const harness = renaming()
    harness.type('abc')
    const head = harness.view.state.selection.main.head
    harness.view.dispatch({ selection: { anchor: head - 1 } })
    harness.view.dispatch({ changes: { from: head - 2, to: head - 1 }, userEvent: 'delete.backward' })
    expect(harness.text()).toBe(named('ac'))

    const from = harness.text().lastIndexOf('ac')
    harness.view.dispatch({ selection: { anchor: from, head: from + 2 } })
    harness.view.dispatch(harness.view.state.replaceSelection(''), { userEvent: 'delete.selection' })
    expect(harness.text()).toBe(named(''))
    harness.type('x')
    expect(harness.text()).toBe(named('x'))
  })

  it('moves the cursor within the name without ending', () => {
    const harness = renaming()
    harness.type('abc')
    const from = harness.text().lastIndexOf('abc')
    for (const position of [from, from + 1, from + 3]) {
      harness.view.dispatch({ selection: { anchor: position } })
      expect(isJavaRenameActive(harness.view.state)).toBe(true)
    }
  })

  it('refuses characters that cannot be part of a name', () => {
    const harness = renaming()
    harness.type('a b-c;(')
    expect(harness.text()).toBe(named('abc'))
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
  })

  it('refuses a deletion across the edge of the name', () => {
    const harness = renaming()
    harness.type('ab')
    const head = harness.view.state.selection.main.head
    harness.view.dispatch({ changes: { from: head, to: head + 1 }, userEvent: 'delete.forward' })
    harness.view.dispatch({ selection: { anchor: head - 2 } })
    harness.view.dispatch({ changes: { from: head - 3, to: head - 2 }, userEvent: 'delete.backward' })
    expect(harness.text()).toBe(named('ab'))
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
  })

  it('takes a pasted name with surrounding whitespace', () => {
    const harness = renaming()
    harness.view.dispatch(harness.view.state.replaceSelection(' total\n'), { userEvent: 'input.paste' })
    expect(harness.text()).toBe(named('total'))
    const cursor = named('total').lastIndexOf('total') + 'total'.length
    expect(harness.cursor()).toEqual([[cursor, cursor]])
  })

  it('takes names in other scripts', () => {
    const harness = renaming()
    harness.type('합계')
    expect(harness.press('Enter')).toBe(true)
    expect(harness.text()).toBe(named('합계'))
    expect(harness.errors).toEqual([])
  })

  it('marks every occurrence while the name is typed', () => {
    const harness = renaming()
    expect(harness.view.state.field(javaSymbolHighlights).ranges).toHaveLength(3)
    harness.type('ab')
    expect(harness.view.state.field(javaSymbolHighlights).ranges).toHaveLength(3)
  })

  it('ignores the rename command until the name is accepted', () => {
    const harness = renaming()
    harness.type('ab')
    expect(renameJavaSymbol(harness.view)).toBe(true)
    harness.type('c')
    expect(harness.text()).toBe(named('abc'))
  })
})

describe('accepting the name', () => {
  it.each(['Enter', 'Tab'])('accepts with %s and leaves one cursor in the name', (key) => {
    const harness = renaming()
    harness.type('total')
    expect(harness.press(key)).toBe(true)
    expect(harness.text()).toBe(named('total'))
    const cursor = named('total').lastIndexOf('total') + 'total'.length
    expect(harness.cursor()).toEqual([[cursor, cursor]])
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    expect(finishJavaRename(harness.view)).toBe(false)
    expect(cancelJavaRename(harness.view)).toBe(false)
  })

  it('undoes the whole rename in one step and returns to the old cursor', () => {
    const position = SOURCE.lastIndexOf('value') + 2
    const harness = renaming(position)
    harness.type('total')
    harness.press('Enter')
    expect(undoDepth(harness.view.state)).toBe(1)

    expect(undo(harness.view)).toBe(true)
    expect(harness.text()).toBe(SOURCE)
    expect(harness.cursor()).toEqual([[position, position]])
    expect(redo(harness.view)).toBe(true)
    expect(harness.text()).toBe(named('total'))
  })

  it('keeps the edits before and after the rename as their own steps', () => {
    const harness = editor(SOURCE, SOURCE.indexOf('{') + 1)
    harness.type('/')
    const edited = harness.text()
    harness.view.dispatch({ selection: { anchor: edited.indexOf('value') } })
    renameJavaSymbol(harness.view)
    harness.type('total')
    harness.press('Enter')
    harness.type('s')
    expect(harness.text()).toContain('int f(int totals) { return total + total; }')

    undo(harness.view)
    expect(harness.text()).toBe(edited.replaceAll('value', 'total'))
    undo(harness.view)
    expect(harness.text()).toBe(edited)
    undo(harness.view)
    expect(harness.text()).toBe(SOURCE)
  })

  it('adds no step when the name stays the same', () => {
    const harness = renaming()
    harness.type('value')
    harness.press('Enter')
    expect(harness.text()).toBe(SOURCE)
    expect(undoDepth(harness.view.state)).toBe(0)
  })

  it.each([
    ['1a', "'1a' is not a valid Java name."],
    ['class', "'class' is a Java keyword."],
    ['true', "'true' is a Java keyword."],
    ['_', "'_' is a Java keyword."],
  ])('stays open on `%s` and says why', (name, reason) => {
    const harness = renaming()
    harness.type(name)
    expect(harness.press('Enter')).toBe(true)
    expect(harness.errors).toEqual([reason])
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
    harness.press('Escape')
    expect(harness.text()).toBe(SOURCE)
  })

  it.each(['record', 'var'])('never gives a class the name `%s`', (name) => {
    const source = 'class A {\n    static class Node {}\n    Node head;\n}'
    const harness = editor(source, source.indexOf('Node'))
    renameJavaSymbol(harness.view, (message) => harness.errors.push(message))
    harness.type(name)
    harness.press('Enter')
    harness.press('Enter')
    expect(harness.errors).toEqual(Array(2).fill(`A type cannot be named '${name}'.`))
    leaveJavaRename(harness.view)
    expect(harness.text()).toBe(source)
  })

  it.each(['record', 'var', '_a', '$1'])('accepts `%s`', (name) => {
    const harness = renaming()
    harness.type(name)
    harness.press('Enter')
    expect(harness.errors).toEqual([])
    expect(harness.text()).toBe(SOURCE.split('value').join(name))
  })
})

describe('a name that is in use', () => {
  const FIELDS = `class A {
    int y;
    int f(int x, int z) { return x * y + z; }
}`
  const qualified = FIELDS.replace('x,', 'y,').replace('x * y', 'y * this.y')

  function typing(name: string): Harness {
    const harness = editor(FIELDS, FIELDS.indexOf('x *'))
    renameJavaSymbol(harness.view, (message) => harness.errors.push(message))
    harness.type(name)
    return harness
  }

  it('qualifies a hidden field in the same undo step', () => {
    const harness = typing('y')
    harness.press('Enter')
    expect(harness.errors).toEqual([])
    expect(harness.text()).toBe(qualified)
    const cursor = qualified.indexOf('y * this') + 1
    expect(harness.cursor()).toEqual([[cursor, cursor]])
    expect(undoDepth(harness.view.state)).toBe(1)
    undo(harness.view)
    expect(harness.text()).toBe(FIELDS)
    redo(harness.view)
    expect(harness.text()).toBe(qualified)
  })

  it('makes an edit elsewhere after the qualified fields', () => {
    const harness = typing('y')
    harness.view.dispatch({ changes: { from: harness.text().indexOf(' + z;') + 4, insert: ' + 1' } })
    expect(harness.text()).toBe(qualified.replace('+ z;', '+ z + 1;'))
    undo(harness.view)
    expect(harness.text()).toBe(qualified)
    undo(harness.view)
    expect(harness.text()).toBe(FIELDS)
  })

  it.each([
    ['deletes', ''],
    ['moves', 'int copy = x * y;'],
  ])('drops an edit that %s a field it qualifies', (_what, insert) => {
    const harness = typing('y')
    const from = harness.text().indexOf('return')
    harness.view.dispatch({ changes: { from, to: harness.text().indexOf(';', from) + 1, insert } })
    expect(harness.text()).toBe(qualified)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    undo(harness.view)
    expect(harness.text()).toBe(FIELDS)
  })

  it('makes an edit that ends where a field gets its qualifier', () => {
    const harness = typing('y')
    const field = harness.text().indexOf('* y') + 2
    harness.view.dispatch({ changes: { from: field - 1, to: field, insert: '  ' } })
    expect(harness.text()).toBe(qualified.replace('* this.y', '*  this.y'))
  })

  it('says what is wrong and renames when asked again', () => {
    const harness = typing('z')
    harness.press('Enter')
    expect(harness.errors).toEqual(["'z' is already declared in line 3. Press Enter again to rename anyway."])
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
    harness.press('Enter')
    expect(harness.errors).toHaveLength(1)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    expect(harness.text()).toBe(FIELDS.replace('int x', 'int z').replace('x *', 'z *'))
    undo(harness.view)
    expect(harness.text()).toBe(FIELDS)
  })

  it('checks a name that was changed after the warning', () => {
    const harness = typing('z')
    harness.press('Enter')
    harness.type('1')
    harness.press('Enter')
    expect(harness.errors).toHaveLength(1)
    expect(harness.text()).toBe(FIELDS.replace('int x', 'int z1').replace('x *', 'z1 *'))
  })

  it('restores the old name when the cursor leaves it without a second Enter', () => {
    const harness = typing('z')
    harness.view.dispatch({ selection: { anchor: 0 } })
    expect(harness.errors).toEqual(["'z' is already declared in line 3. The old name was restored."])
    expect(harness.text()).toBe(FIELDS)
    expect(harness.cursor()).toEqual([[0, 0]])
  })
})

describe('leaving the name', () => {
  it('restores the old name and cursor with Escape', () => {
    const position = SOURCE.lastIndexOf('value') + 2
    const harness = renaming(position)
    harness.type('total')
    expect(harness.press('Escape')).toBe(true)
    expect(harness.text()).toBe(SOURCE)
    expect(harness.cursor()).toEqual([[position, position]])
    expect(undoDepth(harness.view.state)).toBe(0)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
  })

  it('accepts the name when the cursor moves elsewhere', () => {
    const harness = renaming()
    harness.type('total')
    harness.view.dispatch({ selection: { anchor: 0 } })
    expect(harness.text()).toBe(named('total'))
    expect(harness.cursor()).toEqual([[0, 0]])
    undo(harness.view)
    expect(harness.text()).toBe(SOURCE)
  })

  it('restores the old name when the cursor leaves an invalid one', () => {
    const harness = renaming()
    harness.type('1')
    harness.view.dispatch({ selection: { anchor: harness.text().length } })
    expect(harness.text()).toBe(SOURCE)
    expect(harness.cursor()).toEqual([[SOURCE.length, SOURCE.length]])
    expect(harness.errors).toEqual(["'1' is not a valid Java name. The old name was restored."])
  })

  it('takes a good name when it is asked to end, and keeps the cursor', () => {
    const harness = renaming()
    harness.type('total')
    const cursor = harness.cursor()
    leaveJavaRename(harness.view)
    expect(harness.text()).toBe(named('total'))
    expect(harness.cursor()).toEqual(cursor)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    undo(harness.view)
    expect(harness.text()).toBe(SOURCE)
  })

  it('restores the old name when it is asked to end without a good one', () => {
    const harness = renaming()
    harness.view.dispatch(harness.view.state.replaceSelection(''), { userEvent: 'delete.selection' })
    leaveJavaRename(harness.view)
    expect(harness.text()).toBe(SOURCE)
    expect(harness.errors).toEqual(['Enter a name. The old name was restored.'])
    leaveJavaRename(harness.view)
    expect(harness.errors).toHaveLength(1)
  })

  it('makes an edit elsewhere after the rename, as its own step', () => {
    const harness = renaming()
    harness.type('total')
    harness.view.dispatch({ changes: { from: 0, insert: '// note\n' }, userEvent: 'input' })
    expect(harness.text()).toBe(`// note\n${named('total')}`)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    undo(harness.view)
    expect(harness.text()).toBe(named('total'))
    undo(harness.view)
    expect(harness.text()).toBe(SOURCE)
  })

  it('keeps an edit elsewhere when the typed name is invalid', () => {
    const harness = renaming()
    harness.type('1')
    harness.view.dispatch({ changes: { from: harness.text().length, insert: '\n// end' }, userEvent: 'input' })
    expect(harness.text()).toBe(`${SOURCE}\n// end`)
  })

  it('goes on while an unused import is removed', () => {
    const source = `import java.util.List;\n${SOURCE}`
    const harness = editor(source, source.lastIndexOf('value'))
    renameJavaSymbol(harness.view)
    harness.type('to')
    harness.view.dispatch({ changes: { from: 0, to: source.indexOf('\n') + 1 }, userEvent: 'delete.import' })
    harness.type('tal')
    expect(harness.text()).toBe(named('total'))
  })

  it('ends when another document is loaded', () => {
    const harness = renaming()
    harness.type('total')
    harness.view.dispatch({
      changes: { from: 0, to: harness.text().length, insert: 'class B { }' },
      annotations: documentLoad.of(true),
    })
    expect(harness.text()).toBe('class B { }')
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
  })

  it('undoes what was typed first, then what came before the rename', () => {
    const harness = editor(SOURCE, SOURCE.indexOf('{') + 1)
    harness.type('/')
    const edited = harness.text()
    harness.view.dispatch({ selection: { anchor: edited.indexOf('value') } })
    renameJavaSymbol(harness.view)
    harness.type('total')
    while (harness.text() !== edited) expect(undo(harness.view)).toBe(true)
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
    undo(harness.view)
    expect(harness.text()).toBe(SOURCE)
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
  })
})

describe('line commands while the name is typed', () => {
  const statement = 'class A {\n    void f(int value) {\n        value++;\n        if (true) {\n            f(1);\n        }\n    }\n}'
  const duplicated = statement.replace('        value++;\n', '        value++;\n        value++;\n')
  const commented = statement.replace('        value++;', '        // value++;')
  const moved = statement
    .replace('        value++;\n', '')
    .replace('            f(1);', '            value++;\n            f(1);')

  it.each([
    ['duplicates', duplicateLineOrSelection, duplicated],
    ['comments out', toggleJavaComment, commented],
    ['moves', moveJavaStatementDown, moved],
  ])('%s the line of the renamed name', (_what, command, expected) => {
    const harness = editor(statement, statement.indexOf('value++'))
    renameJavaSymbol(harness.view)
    harness.type('total')
    expect(command(harness.view)).toBe(true)
    expect(harness.text()).toBe(expected.replaceAll('value', 'total'))
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    undo(harness.view)
    expect(harness.text()).toBe(statement.replaceAll('value', 'total'))
    undo(harness.view)
    expect(harness.text()).toBe(statement)
  })

  it('duplicates the selected name inside the name', () => {
    const harness = renaming()
    duplicateLineOrSelection(harness.view)
    expect(harness.text()).toBe(named('valuevalue'))
    expect(isJavaRenameActive(harness.view.state)).toBe(true)
  })
})

describe('starting next to locked lines', () => {
  it('refuses when an occurrence cannot be changed', () => {
    const locked = SOURCE.indexOf('return')
    const harness = renaming(
      undefined,
      EditorState.changeFilter.of((tr) => !tr.changes.touchesRange(locked, SOURCE.length)),
    )
    expect(isJavaRenameActive(harness.view.state)).toBe(false)
    expect(harness.errors).toEqual(['A use of this name is locked while tests are generated.'])
  })
})

describe('naming what an edit introduced', () => {
  const source = `class A {
    int f(int a) { return a + 1; }
}`

  function introduced(end?: number): Harness {
    const harness = editor(source, 0)
    const at = source.indexOf('return')
    const expression = source.indexOf('a + 1')
    harness.view.dispatch({
      changes: [
        { from: at, insert: 'int sum = a + 1; ' },
        { from: expression, to: expression + 'a + 1'.length, insert: 'sum' },
      ],
      userEvent: 'refactor',
    })
    const text = harness.text()
    const ranges = [text.indexOf('sum ='), text.lastIndexOf('sum')].map((from) => ({ from, to: from + 'sum'.length }))
    startLinkedName(harness.view, ranges, 0, (message) => harness.errors.push(message), end)
    return harness
  }

  it('selects the suggested name at the primary occurrence', () => {
    const harness = introduced()
    const from = harness.text().indexOf('sum =')
    expect(harness.cursor()).toEqual([[from, from + 'sum'.length]])
  })

  it('makes the edit and its name one undo step', () => {
    const harness = introduced()
    harness.type('next')
    harness.press('Enter')
    expect(harness.text()).toContain('{ int next = a + 1; return next; }')
    expect(harness.cursor()).toHaveLength(1)
    expect(undoDepth(harness.view.state)).toBe(1)
    undo(harness.view)
    expect(harness.text()).toBe(source)
  })

  it.each(['Enter', 'Tab'])('goes with %s to the end that was asked for, wherever the name moved it', (key) => {
    const harness = introduced(source.indexOf('return') + 'int sum = a + 1;'.length)
    harness.type('total')
    harness.press(key)
    const end = harness.text().indexOf('int total = a + 1;') + 'int total = a + 1;'.length
    expect(harness.cursor()).toEqual([[end, end]])
  })

  it.each(['Enter', 'Tab', 'Escape'])('keeps the suggested name with %s', (key) => {
    const harness = introduced()
    const text = harness.text()
    if (key === 'Escape') harness.type('ne')
    expect(harness.press(key)).toBe(true)
    expect(harness.text()).toBe(text)
    const cursor = text.indexOf('sum =') + 'sum'.length
    expect(harness.view.state.selection.eq(EditorSelection.single(cursor))).toBe(true)
    undo(harness.view)
    expect(harness.text()).toBe(source)
  })
})
