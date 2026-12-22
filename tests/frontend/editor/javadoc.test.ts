import { copyLineDown, history } from '@codemirror/commands'
import { EditorSelection, EditorState, Transaction } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import {
  formatJavaDocClipboard,
  isJavaDocAltShortcut,
  isLineDeleteAltShortcut,
  isLineDuplicateAltShortcut,
  planJavaDocInsertion,
} from '../../../src/editor'
import { aiPendingExtension, readAiInsertedLines } from '../../../src/editor/ai-pending'
import { insertClassJavaDoc, javaDocResultLines } from '../../../src/editor/editing'
import { applyDeleteLine, applyUndo, mutableEditorView } from './helpers'

describe('JavaDoc editor helpers', () => {
  it('plans an indented JavaDoc above a class and places the cursor after the body prefix', () => {
    const source = 'package demo;\n\n    public class Solution {\n}'
    const position = source.indexOf('Solution')
    const edit = planJavaDocInsertion(source, position)

    expect(edit).toEqual({
      from: source.indexOf('    public class'),
      insert: '    /**\n     * \n     */\n',
      cursor: source.indexOf('    public class') + '    /**\n     * '.length,
    })
  })

  it('preserves CRLF line endings', () => {
    const source = 'public class Solution {\r\n}'
    const edit = planJavaDocInsertion(source, source.indexOf('Solution'))

    expect(edit?.insert).toBe('/**\r\n * \r\n */\r\n')
  })

  it('uses the class line separator when a source contains mixed line endings', () => {
    const source = 'package demo;\npublic class Solution {\r\n}'
    const edit = planJavaDocInsertion(source, source.indexOf('Solution'))

    expect(edit?.insert).toBe('/**\r\n * \r\n */\r\n')
  })

  it('does nothing when the cursor is not on a class declaration line', () => {
    const source = 'public class Solution {\n    void solve() {}\n}'

    expect(planJavaDocInsertion(source, source.indexOf('solve'))).toBeNull()
    expect(planJavaDocInsertion('// class Ignored {}', 3)).toBeNull()
  })

  it('does not treat a class-looking line inside a block comment as a declaration', () => {
    const source = '/*\nclass Fake {}\n*/\nclass Real {}'

    expect(planJavaDocInsertion(source, source.indexOf('Fake'))).toBeNull()
    expect(planJavaDocInsertion(source, source.indexOf('Real'))?.insert).toBe('/**\n * \n */\n')
  })

  it('does not treat a class-looking line inside a Java text block as a declaration', () => {
    const source = 'String text = """\nThis contains a " quote\nclass Fake {}\n""";\nclass Real {}'

    expect(planJavaDocInsertion(source, source.indexOf('Fake'))).toBeNull()
    expect(planJavaDocInsertion(source, source.indexOf('Real'))?.insert).toBe('/**\n * \n */\n')
  })

  it('keeps escaped triple quotes inside a Java text block', () => {
    const source = 'String text = """\nescaped \\"""\nclass Fake {}\n""";\nclass Real {}'

    expect(source).toContain('escaped \\"""')
    expect(planJavaDocInsertion(source, source.indexOf('Fake'))).toBeNull()
    expect(planJavaDocInsertion(source, source.indexOf('Real'))?.insert).toBe('/**\n * \n */\n')
  })

  it('matches only the exact Shift+Option+J shortcut', () => {
    const shortcut = { code: 'KeyJ', shiftKey: true, altKey: true, metaKey: false, ctrlKey: false }

    expect(isJavaDocAltShortcut(shortcut)).toBe(true)
    expect(isJavaDocAltShortcut({ ...shortcut, code: 'KeyK' })).toBe(false)
    expect(isJavaDocAltShortcut({ ...shortcut, shiftKey: false })).toBe(false)
    expect(isJavaDocAltShortcut({ ...shortcut, metaKey: true })).toBe(false)
    expect(isJavaDocAltShortcut({ ...shortcut, ctrlKey: true })).toBe(false)
  })

  it('matches the Option+D and Option+Backspace line shortcuts without consuming other modifiers', () => {
    const duplicate = { code: 'KeyD', shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }
    const remove = { code: 'Backspace', shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }

    expect(isLineDuplicateAltShortcut(duplicate)).toBe(true)
    expect(isLineDuplicateAltShortcut({ ...duplicate, shiftKey: true })).toBe(false)
    expect(isLineDuplicateAltShortcut({ ...duplicate, metaKey: true })).toBe(false)
    expect(isLineDuplicateAltShortcut({ ...duplicate, code: 'KeyS' })).toBe(false)

    expect(isLineDeleteAltShortcut(remove)).toBe(true)
    expect(isLineDeleteAltShortcut({ ...remove, ctrlKey: true })).toBe(false)
    expect(isLineDeleteAltShortcut({ ...remove, code: 'Delete' })).toBe(false)
  })

  it('duplicates the selected lines as one block and keeps the selection on the copy', () => {
    const source = 'class Solution {\n    int value;\n    return value;\n}'
    const firstSelectedLine = source.indexOf('    int')
    const lastSelectedLineEnd = source.indexOf('\n}', firstSelectedLine)
    const state = EditorState.create({
      doc: source,
      selection: EditorSelection.single(firstSelectedLine, lastSelectedLineEnd),
    })
    let nextState: EditorState | undefined

    expect(copyLineDown({
      state,
      dispatch: (transaction) => {
        nextState = transaction.state
      },
    })).toBe(true)

    expect(nextState?.doc.toString()).toBe(
      'class Solution {\n    int value;\n    return value;\n    int value;\n    return value;\n}',
    )
    const duplicatedSource = nextState?.doc.toString() ?? ''
    expect(nextState?.selection.main.from).toBe(duplicatedSource.indexOf('    int', firstSelectedLine + 1))
    expect(nextState?.selection.main.to).toBe(duplicatedSource.indexOf('\n}'))
  })

  it('duplicates each line independently for multiple cursors', () => {
    const source = 'first\n    second\nthird'
    const state = EditorState.create({
      doc: source,
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create([
        EditorSelection.cursor(1),
        EditorSelection.cursor(source.indexOf('third') + 2),
      ]),
    })
    let nextState: EditorState | undefined

    expect(copyLineDown({
      state,
      dispatch: (transaction) => {
        nextState = transaction.state
      },
    })).toBe(true)

    const duplicatedSource = nextState?.doc.toString() ?? ''
    expect(duplicatedSource).toBe('first\nfirst\n    second\nthird\nthird')
    const finalCopyStart = duplicatedSource.lastIndexOf('third')
    expect(nextState?.selection.ranges.map((range) => range.head)).toEqual([7, finalCopyStart + 2])
  })

  it('deletes the current or selected lines, including the final line without leaving a blank line', () => {
    const source = 'first\n    second\nthird'
    const currentLine = EditorState.create({
      doc: source,
      selection: { anchor: source.indexOf('second') },
    })
    expect(applyDeleteLine(currentLine).doc.toString()).toBe('first\nthird')

    const selectedLines = EditorState.create({
      doc: source,
      selection: EditorSelection.single(source.indexOf('    second'), source.length),
    })
    expect(applyDeleteLine(selectedLines).doc.toString()).toBe('first')

    const finalLine = EditorState.create({
      doc: source,
      selection: { anchor: source.indexOf('third') },
    })
    expect(applyDeleteLine(finalLine).doc.toString()).toBe('first\n    second')
  })

  it('keeps the loaded document when undo reaches the start of user history', () => {
    const source = 'class Solution {}'
    let state = EditorState.create({
      doc: '',
      extensions: [history()],
    })

    // This mirrors JavaEditor.setValue: loading a file must not create an
    // undo step back to the empty bootstrap document.
    state = state.update({
      changes: { from: 0, to: 0, insert: source },
      selection: { anchor: 0 },
      annotations: Transaction.addToHistory.of(false),
    }).state
    state = state.update({
      changes: { from: 0, insert: '// ' },
      annotations: Transaction.time.of(0),
    }).state

    const firstUndo = applyUndo(state)
    expect(firstUndo.handled).toBe(true)
    expect(firstUndo.state.doc.toString()).toBe(source)

    const extraUndo = applyUndo(firstUndo.state)
    expect(extraUndo.handled).toBe(false)
    expect(extraUndo.state.doc.toString()).toBe(source)
  })

  it('does not create a duplicate and targets an existing JavaDoc body', () => {
    const source = '/**\n * Existing description\n */\npublic class Solution {}'
    const edit = planJavaDocInsertion(source, source.indexOf('Solution'))

    expect(edit?.insert).toBe('')
    expect(edit?.cursor).toBe(source.indexOf('Existing description'))
  })

  it('recognizes a compact JavaDoc immediately above the class', () => {
    const source = '/** Existing description */\nclass Solution {}'
    const edit = planJavaDocInsertion(source, source.indexOf('Solution'))

    expect(edit?.insert).toBe('')
    expect(edit?.cursor).toBe(source.indexOf('Existing description'))
  })

  it('formats multiline JavaDoc clipboard input with the current prefix', () => {
    const source = '/**\n * |\n */\npublic class Solution {}'
    const position = source.indexOf('|')
    const document = source.replace('|', '')

    expect(formatJavaDocClipboard('Runtime\r\n0\r\nms\r\nBeats\r\n100.00%\r\n', document, position))
      .toBe('Runtime\n * 0\n * ms\n * Beats\n * 100.00%')
  })

  it('preserves internal blank lines while removing trailing newlines', () => {
    const source = '/**\n * text\n */\nclass Solution {}'
    const position = source.indexOf('text') + 4

    expect(formatJavaDocClipboard('one\n\ntwo\n\n', source, position))
      .toBe('one\n * \n * two')
  })

  it('leaves ordinary code, non-JavaDoc comments, and single-line pastes unchanged', () => {
    const code = 'class Solution {\n    String value;\n}'
    expect(formatJavaDocClipboard('a\nb', code, code.indexOf('value'))).toBe('a\nb')

    const blockComment = '/*\n * text\n */\nclass Solution {}'
    expect(formatJavaDocClipboard('a\nb', blockComment, blockComment.indexOf('text') + 4)).toBe('a\nb')

    const javaDoc = '/**\n * text\n */\nclass Solution {}'
    const position = javaDoc.indexOf('text') + 4
    expect(formatJavaDocClipboard('single line', javaDoc, position)).toBe('single line')
  })

  it('drops the stars of a pasted comment and keeps the comment open', () => {
    const source = '/**\n * text\n */\nclass Solution {}'
    const position = source.indexOf('text')

    expect(formatJavaDocClipboard(' * one\n * two\n', source, position)).toBe('one\n * two')
    expect(formatJavaDocClipboard('/**\n * one\n */', source, position)).toBe('one')
    expect(formatJavaDocClipboard('one */ two', source, position)).toBe('one *&#47; two')
    expect(formatJavaDocClipboard('one\ntwo', '/**\n *\n */', 6)).toBe(' one\n * two')
  })

  it.each([
    'interface Shape {}',
    'public enum Color { RED }',
    'record Point(int x, int y) {}',
    '@interface Marker {}',
    '@Deprecated public class Old {}',
  ])('documents the type declared by %s', (declaration) => {
    expect(planJavaDocInsertion(`package demo;\n\n${declaration}`, 20))
      .toMatchObject({ from: 15, insert: '/**\n * \n */\n' })
  })

  it('goes above the annotations of a type and finds its JavaDoc there', () => {
    const source = 'import java.util.List;\n\n@SuppressWarnings("unchecked")\n@Deprecated\nclass Old {}'
    expect(planJavaDocInsertion(source, source.indexOf('Old'))?.from).toBe(source.indexOf('@Supp'))

    const documented = source.replace('@Supp', '/**\n * Notes\n */\n@Supp')
    expect(planJavaDocInsertion(documented, documented.indexOf('Old')))
      .toMatchObject({ insert: '', cursor: documented.indexOf('Notes') })
  })
})

describe('JavaDoc submission results', () => {
  const source = 'package demo;\n\npublic class Q1992FindAllGroupsOfFarmland2 {\n}'
  const classPosition = source.indexOf('Q1992')
  const resultJavaDoc = '/**\n * Runtime\n * 5ms\n * Beats68.50%\n */\n'

  function harness(position = classPosition, doc = source): ReturnType<typeof mutableEditorView> {
    return mutableEditorView(EditorState.create({ doc, selection: { anchor: position }, extensions: aiPendingExtension }))
  }

  it('reads copied runtime lines and ignores other clipboard text', () => {
    expect(javaDocResultLines('Runtime\n5ms\nBeats68.50%')).toEqual(['Runtime', '5ms', 'Beats68.50%'])
    expect(javaDocResultLines('  Runtime\r\n\r\n\t5ms\r\nBeats68.50%\n')).toEqual(['Runtime', '5ms', 'Beats68.50%'])
    expect(javaDocResultLines('Runtime')).toBeNull()
    expect(javaDocResultLines('int answer = 5;\nRuntime')).toBeNull()
    expect(javaDocResultLines('Runtime\n5ms */')).toBeNull()
  })

  it('plans a filled JavaDoc and keeps the cursor on the class line', () => {
    const source = '    class Solution {\r\n}'
    const edit = planJavaDocInsertion(source, source.indexOf('Solution'), ['Runtime', '5ms'])

    expect(edit).toEqual({
      from: 0,
      insert: '    /**\r\n     * Runtime\r\n     * 5ms\r\n     */\r\n',
      cursor: source.indexOf('Solution') + edit!.insert.length,
    })
  })

  it('inserts a copied runtime result above the class', async () => {
    const editor = harness()

    expect(insertClassJavaDoc(editor.view, { readText: async () => 'Runtime\n5ms\nBeats68.50%' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve))

    expect(editor.state().doc.toString()).toBe(source.replace('public class', `${resultJavaDoc}public class`))
    expect(editor.state().selection.main.head).toBe(classPosition + resultJavaDoc.length)
    expect(readAiInsertedLines(editor.state())).toEqual([3, 4, 5, 6, 7])
  })

  it('inserts an empty JavaDoc when the clipboard has no result or cannot be read', async () => {
    for (const readText of [async () => 'something else', async () => { throw new Error('denied') }]) {
      const editor = harness()

      insertClassJavaDoc(editor.view, { readText })
      await new Promise((resolve) => setTimeout(resolve))

      expect(editor.state().doc.toString()).toBe(source.replace('public class', '/**\n * \n */\npublic class'))
      expect(readAiInsertedLines(editor.state())).toEqual([])
    }
  })

  it('enters an existing JavaDoc without reading the clipboard', () => {
    const doc = '/**\n * Notes\n */\nclass Solution {\n}'
    const editor = harness(doc.indexOf('Solution'), doc)
    let reads = 0

    insertClassJavaDoc(editor.view, { readText: async () => { reads += 1; return 'Runtime\n5ms' } })

    expect(reads).toBe(0)
    expect(editor.state().doc.toString()).toBe(doc)
    expect(editor.state().selection.main.head).toBe(doc.indexOf('Notes'))
  })

  it('drops the insertion when the editor changed while the clipboard was read', async () => {
    const editor = harness()

    insertClassJavaDoc(editor.view, { readText: async () => 'Runtime\n5ms' })
    editor.view.dispatch({ selection: { anchor: 0 } })
    await new Promise((resolve) => setTimeout(resolve))

    expect(editor.state().doc.toString()).toBe(source)
  })

  it('leaves the key alone off a class declaration line', () => {
    const editor = harness(0)

    expect(insertClassJavaDoc(editor.view, { readText: async () => 'Runtime\n5ms' })).toBe(false)
  })
})
