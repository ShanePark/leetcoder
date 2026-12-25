import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { ensureSyntaxTree, indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { smartBackspaceInIndentation } from '../../../src/editor/editing'
import { javaIndentation } from '../../../src/editor/java-indent'
import { mutableEditorView, runEditorCommand } from './helpers'

const loop = [
  'class Solution {',
  '    void solve() {',
  '        for (int i = 0; i < 3; i++) {',
  '            i++;',
  '        }',
]

function editorState(lines: string[], line: number, column: number, extraCursor?: [number, number]): EditorState {
  const doc = lines.join('\n')
  const offset = (l: number, c: number) => lines.slice(0, l - 1).reduce((sum, text) => sum + text.length + 1, 0) + c
  const ranges = [EditorSelection.cursor(offset(line, column))]
  if (extraCursor) ranges.push(EditorSelection.cursor(offset(...extraCursor)))
  const state = EditorState.create({
    doc,
    selection: EditorSelection.create(ranges),
    extensions: [
      java(),
      javaIndentation,
      history(),
      indentUnit.of('    '),
      EditorState.tabSize.of(4),
      EditorState.allowMultipleSelections.of(true),
    ],
  })
  expect(ensureSyntaxTree(state, state.doc.length, 1000)).not.toBeNull()
  return state.update({}).state
}

function cursorLineAndColumn(state: EditorState): [number, number] {
  const head = state.selection.main.head
  const line = state.doc.lineAt(head)
  return [line.number, head - line.from]
}

describe('smart backspace in the indentation', () => {
  it('joins a blank line at its proper indentation with the previous line end', () => {
    const state = editorState([...loop, '        ', '    }', '}'], 6, 8)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '    }', '}'].join('\n'))
    expect(cursorLineAndColumn(next)).toEqual([5, 9])
  })

  it('joins when the cursor is before the proper indentation and drops trailing whitespace', () => {
    const state = editorState([...loop, '            ', '    }', '}'], 6, 4)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '    }', '}'].join('\n'))
    expect(cursorLineAndColumn(next)).toEqual([5, 9])
  })

  it('trims back to the proper indentation when the cursor is beyond it', () => {
    const state = editorState([...loop, '              ', '    }', '}'], 6, 12)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '        ', '    }', '}'].join('\n'))
    expect(cursorLineAndColumn(next)).toEqual([6, 8])
  })

  it('goes back to the proper indentation of a line with text', () => {
    const state = editorState([...loop, '            int x;', '    }', '}'], 6, 12)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.line(6).text).toBe('        int x;')
    expect(cursorLineAndColumn(next)).toEqual([6, 8])
  })

  it('removes the blank line above a line with text', () => {
    const state = editorState([...loop, '', '        int x;', '    }', '}'], 7, 8)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '        int x;', '    }', '}'].join('\n'))
    expect(cursorLineAndColumn(next)).toEqual([6, 8])
  })

  it.each([
    ['', '        '],
    ['        ', '        '],
    ['', '    '],
  ])('leaves one blank line ready to be typed on, from %j and %j', (above, current) => {
    const state = editorState([...loop, above, current, '        int x;', '    }', '}'], 7, current.length)
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '        ', '        int x;', '    }', '}'].join('\n'))
    expect(cursorLineAndColumn(next)).toEqual([6, 8])
  })

  it.each([
    ['foo(', 'bar);', 'foo(bar);'],
    ['int x =', '1;', 'int x = 1;'],
    ['list', '.clear();', 'list.clear();'],
    ['foo', '(bar);', 'foo(bar);'],
    ['xs', '[0] = 1;', 'xs[0] = 1;'],
    ['if (!', 'a) return;', 'if (!a) return;'],
    ['i', '++;', 'i++;'],
    ['int y = x', '- 1;', 'int y = x - 1;'],
    ['foo();', 'bar();', 'foo(); bar();'],
    ['return', 'x;', 'return x;'],
  ])('joins %j and %j', (before, after, joined) => {
    const lines = ['class A {', '    void f() {', `        ${before}`, `        ${after}`, '    }', '}']
    const next = runEditorCommand(editorState(lines, 4, 8), smartBackspaceInIndentation)
    expect(next.doc.line(3).text).toBe(`        ${joined}`)
    expect(next.sliceDoc(next.selection.main.head)).toMatch(new RegExp(`^${after.replace(/[.()[\]+]/g, '\\$&')}`))
  })

  it('falls through after text', () => {
    const state = editorState([...loop, '        int x;', '    }', '}'], 6, 9)
    const { view, state: current } = mutableEditorView(state)
    expect(smartBackspaceInIndentation(view)).toBe(false)
    expect(current()).toBe(state)
  })

  it('falls through for a selection and on the first line', () => {
    const selected = editorState([...loop, '        ', '    }', '}'], 6, 8)
      .update({ selection: EditorSelection.single(1, 4) }).state
    expect(smartBackspaceInIndentation(mutableEditorView(selected).view)).toBe(false)
    const first = editorState(['    ', 'class A {}'], 1, 4)
    expect(smartBackspaceInIndentation(mutableEditorView(first).view)).toBe(false)
  })

  it('handles one cursor per blank line', () => {
    const lines = [...loop, '        ', '    }', '', '    ', '}']
    const state = editorState(lines, 6, 8, [9, 4])
    const next = runEditorCommand(state, smartBackspaceInIndentation)
    expect(next.doc.toString()).toBe([...loop, '    }', '    ', '}'].join('\n'))
    expect(next.selection.ranges.map((range) => range.head)).toEqual([
      next.doc.line(5).to,
      next.doc.line(7).to,
    ])
  })

  it('undoes in one step', () => {
    const lines = [...loop, '            ', '    }', '}']
    const state = editorState(lines, 6, 4)
    const { view, state: current } = mutableEditorView(state)
    expect(smartBackspaceInIndentation(view)).toBe(true)
    expect(current().doc.toString()).toBe([...loop, '    }', '}'].join('\n'))
    expect(undo(view)).toBe(true)
    expect(current().doc.toString()).toBe(lines.join('\n'))
  })
})
