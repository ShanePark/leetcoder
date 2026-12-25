import { java } from '../../../src/java-language'
import { history, undoDepth } from '@codemirror/commands'
import { ensureSyntaxTree, foldEffect, foldedRanges, indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import { cutSelectionOrLine, duplicateLineOrSelection, insertJavaTab, toggleJavaComment } from '../../../src/editor/editing'
import { javaFolding } from '../../../src/editor/import-folding'
import {
  copySelectedText,
  reformatJavaDocument,
  selectedLineBlocks,
} from '../../../src/editor'
import { applyUndo, mutableEditorView, runEditorCommand, javaState } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

vi.mock('@codemirror/language', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/language')>()
  return { ...original, ensureSyntaxTree: vi.fn(original.ensureSyntaxTree) }
})

describe('line block selection', () => {
  it('covers the cursor line including its line break', () => {
    const state = javaState('one\ntwo\nthree\n')
    expect(selectedLineBlocks(state.update({ selection: { anchor: 5 } }).state))
      .toEqual([{ from: 4, to: 8 }])
  })

  it('excludes a line the selection only touches at its start', () => {
    const state = javaState('one\ntwo\nthree\n')
    const selected = state.update({ selection: EditorSelection.single(0, 4) }).state
    expect(selectedLineBlocks(selected)).toEqual([{ from: 0, to: 4 }])
  })

  it('merges overlapping blocks from multiple cursors', () => {
    const state = EditorState.create({
      doc: 'one\ntwo\nthree\n',
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create([
        EditorSelection.cursor(1),
        EditorSelection.cursor(2),
        EditorSelection.cursor(10),
      ]),
    })
    expect(selectedLineBlocks(state)).toEqual([{ from: 0, to: 4 }, { from: 8, to: 14 }])
  })
})

describe('Tab without a template', () => {
  it.each([
    ['int a = 1;| // one', 'int a = 1;  | // one'],
    ['int a = 12;|', 'int a = 12; |'],
    ['int a = 123;|', 'int a = 123;    |'],
    ['int a|;\nint bcd|;', 'int a   |;\nint bcd |;'],
  ])('fills up to the next tab stop: %s', (before, after) => {
    expect(markedSource(runEditorCommand(markedState(before), insertJavaTab))).toBe(after)
  })

  it.each(['    |int a;', '|', 'int «a»;', 'int a|;\n|int b;'])('is left to indent the line: %s', (source) => {
    expect(insertJavaTab({ state: markedState(source) } as EditorView)).toBe(false)
  })
})

describe('reformat command', () => {
  const indentedJavaState = (source: string): EditorState => EditorState.create({
    doc: source,
    extensions: [java(), indentUnit.of('    '), EditorState.tabSize.of(4)],
  })

  it('prunes unused imports, tidies whitespace, and re-indents the body', () => {
    const source = [
      'package shane.leetcode.problems.easy;',
      '',
      'import java.util.List;',
      'import java.util.ArrayList;',
      '',
      'class Q1 {',
      'int size() {   ',
      'return new ArrayList<Integer>().size();',
      '}',
      '}',
      '',
    ].join('\n')

    const formatted = runEditorCommand(indentedJavaState(source), reformatJavaDocument).doc.toString()

    expect(formatted).toBe([
      'package shane.leetcode.problems.easy;',
      '',
      'import java.util.ArrayList;',
      '',
      'class Q1 {',
      '    int size() {',
      '        return new ArrayList<Integer>().size();',
      '    }',
      '}',
      '',
    ].join('\n'))
  })

  it('leaves an already formatted document unchanged', () => {
    const source = 'package shane.leetcode.problems.easy;\n\nclass Q1 {\n}\n'
    expect(runEditorCommand(indentedJavaState(source), reformatJavaDocument).doc.toString()).toBe(source)
  })

  it('joins split assignments and trailing semicolons before re-indenting', () => {
    const source = [
      '    public int numOfSubarrays(int[] arr) {',
      '       int oddSum = 0;',
      '       int evenSum = 0;',
      '       int curOdd = 0;',
      '       int curEven = 0;',
      '       for (int n : arr) {',
      '           int nextOdd = curOdd;',
      '           int nextEven = curEven;',
      '           if (n % 2 == 0) {',
      '               curEven++;',
      '           } else {',
      '               nextOdd',
      '                   = curEven;',
      '               nextEven = curOdd;',
      '               curOdd++;',
      '           }',
      '           oddSum += nextOdd;',
      '           evenSum += nextEven',
      '               ;',
      '',
      '       }',
      '       return oddSum;',
      '   }',
    ].join('\n')
    const expected = [
      'public int numOfSubarrays(int[] arr) {',
      '    int oddSum = 0;',
      '    int evenSum = 0;',
      '    int curOdd = 0;',
      '    int curEven = 0;',
      '    for (int n : arr) {',
      '        int nextOdd = curOdd;',
      '        int nextEven = curEven;',
      '        if (n % 2 == 0) {',
      '            curEven++;',
      '        } else {',
      '            nextOdd = curEven;',
      '            nextEven = curOdd;',
      '            curOdd++;',
      '        }',
      '        oddSum += nextOdd;',
      '        evenSum += nextEven;',
      '',
      '    }',
      '    return oddSum;',
      '}',
      '',
    ].join('\n')

    const formatted = runEditorCommand(indentedJavaState(source), reformatJavaDocument)
    expect(formatted.doc.toString()).toBe(expected)
    expect(runEditorCommand(formatted, reformatJavaDocument).doc.toString()).toBe(expected)
  })

  it('keeps the cursor at block indentation on its blank line', () => {
    const lines = [
      'class Solution {',
      '    public int maxLength(int[] nums) {',
      '        for (int i = 0; i < nums.length; i++) {',
      '            ',
      '        }',
      '        ',
      '    }',
      '}',
      '',
    ]
    const source = lines.join('\n')
    const cursor = source.indexOf('            \n') + 12
    const state = indentedJavaState(source).update({ selection: { anchor: cursor } }).state

    const formatted = runEditorCommand(state, reformatJavaDocument)

    lines[5] = ''
    expect(formatted.doc.toString()).toBe(lines.join('\n'))
    const head = formatted.selection.main.head
    const line = formatted.doc.lineAt(head)
    expect(line.number).toBe(4)
    expect(head - line.from).toBe(12)
  })

  it('keeps the cursor on its code when edits land above and below it', () => {
    const source = [
      'package shane.leetcode.problems.easy;',
      '',
      'import java.util.List;',
      '',
      'class Solution {',
      'int size() {',
      'return 1;',
      '}   ',
      '}',
      '',
    ].join('\n')
    const cursor = source.indexOf('return') + 3
    const state = indentedJavaState(source).update({ selection: { anchor: cursor } }).state

    const formatted = runEditorCommand(state, reformatJavaDocument)

    expect(formatted.doc.toString()).toBe('package shane.leetcode.problems.easy;\n\nclass Solution {\n    int size() {\n        return 1;\n    }\n}\n')
    const head = formatted.selection.main.head
    const line = formatted.doc.lineAt(head)
    expect(line.text).toBe('        return 1;')
    expect(head - line.from).toBe(11)
  })

  it('keeps every cursor position on the same code', () => {
    const source = 'package a;\n\nclass A {\n  void f(){\n    int x=foo( 1,2 );\n      if(a){b();}\n\n\n  }\n}  \n\n\n'
    const code = (text: string): string => text.replace(/\s+/g, '')
    for (let anchor = 0; anchor <= source.length; anchor += 1) {
      const state = indentedJavaState(source).update({ selection: { anchor } }).state
      const { doc, selection } = runEditorCommand(state, reformatJavaDocument)
      expect(code(doc.sliceString(0, selection.main.head))).toBe(code(source.slice(0, anchor)))
    }
  })

  it('formats only the selected lines and leaves the imports alone', () => {
    const source = 'import java.util.List;\n\nclass A {\n  int a=1;\n  int b=2;\n  int c=3;\n}\n'
    const anchor = source.indexOf('b=')
    // The selection reaches the start of the next line without including it.
    const state = indentedJavaState(source).update({ selection: { anchor, head: source.indexOf('  int c') } }).state
    const formatted = runEditorCommand(state, reformatJavaDocument)
    expect(formatted.doc.toString()).toBe(source.replace('  int b=2;', '    int b = 2;'))
    expect(formatted.selection.main.empty).toBe(false)
  })

  it('is one undo step apart from the typing around it', () => {
    const source = 'import java.util.List;\n\nclass A {\n  int a=1;\n}\n'
    const type = (state: EditorState): EditorState => state.update({
      changes: { from: state.doc.length, insert: '//' }, userEvent: 'input.type',
    }).state
    const typed = type(EditorState.create({ doc: source, extensions: [java(), history()] }))
    const after = type(runEditorCommand(typed, reformatJavaDocument))
    expect(undoDepth(after)).toBe(3)
    expect(applyUndo(applyUndo(after).state).state.doc.toString()).toBe(typed.doc.toString())
  })

  it('changes nothing without a complete syntax tree', () => {
    const state = indentedJavaState('import java.util.List;\nclass A {\nint a=1;\n}\n')
    vi.mocked(ensureSyntaxTree).mockReturnValueOnce(null)
    const onError = vi.fn()
    expect(runEditorCommand(state, (view) => reformatJavaDocument(view, onError))).toBe(state)
    expect(onError).toHaveBeenCalledOnce()
  })

  it('keeps a folded import block folded until one import is left', () => {
    const source = 'import java.util.Set;\nimport java.util.Map;\nimport java.util.List;\n\nclass A {\n    Map<Integer, Set<Integer>> a;\n}\n'
    const folds = (state: EditorState): string[] => {
      const texts: string[] = []
      foldedRanges(state).between(0, state.doc.length, (from, to) => { texts.push(state.doc.sliceString(from, to)) })
      return texts
    }
    const fold = foldEffect.of({ from: 0, to: source.indexOf('\n\nclass') })
    const formatFolded = (doc: string): string[] => folds(runEditorCommand(
      EditorState.create({ doc, extensions: [java(), javaFolding] }).update({ effects: fold }).state,
      reformatJavaDocument,
    ))
    expect(formatFolded(source)).toEqual(['import java.util.Map;\nimport java.util.Set;'])
    expect(formatFolded(source.replace('Set<Integer>', 'Integer'))).toEqual([])
  })
})

describe('clipboard copy command', () => {
  it('copies selected text and joins multiple selections with the document line break', () => {
    const state = EditorState.create({
      doc: 'first\nsecond\nthird',
      extensions: [EditorState.allowMultipleSelections.of(true)],
      selection: EditorSelection.create([
        EditorSelection.single(0, 5).main,
        EditorSelection.single(6, 12).main,
      ]),
    })
    const copied: string[] = []

    expect(copySelectedText(state, { writeText: async (text) => { copied.push(text) } })).toBe(true)
    expect(copied).toEqual(['first\nsecond'])
  })

  it('copies the current line when there is no selection', () => {
    const state = EditorState.create({ doc: 'first\nsource\nlast', selection: { anchor: 8 } })
    const copied: string[] = []

    expect(copySelectedText(state, { writeText: async (text) => { copied.push(text) } })).toBe(true)
    expect(copied).toEqual(['source\n'])
  })
})

describe('clipboard cut command', () => {
  it('copies and removes the selected range', () => {
    const source = 'alpha beta\ngamma'
    const state = EditorState.create({
      doc: source,
      selection: EditorSelection.single(6, 10),
    })
    const editor = mutableEditorView(state)
    const copied: string[] = []

    expect(cutSelectionOrLine(editor.view, { writeText: async (text) => { copied.push(text) } })).toBe(true)
    expect(copied).toEqual(['beta'])
    expect(editor.state().doc.toString()).toBe('alpha \ngamma')
  })

  it('joins and removes multiple selected ranges', () => {
    const source = 'first\nsecond\nthird'
    const state = EditorState.create({
      doc: source,
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create([
        EditorSelection.single(0, 5).main,
        EditorSelection.single(13, 18).main,
      ]),
    })
    const editor = mutableEditorView(state)
    const copied: string[] = []

    expect(cutSelectionOrLine(editor.view, { writeText: async (text) => { copied.push(text) } })).toBe(true)
    expect(copied).toEqual(['first\nthird'])
    expect(editor.state().doc.toString()).toBe('\nsecond\n')
  })

  it('copies and removes the current line when nothing is selected', () => {
    const state = EditorState.create({ doc: 'first\nsecond\nthird', selection: { anchor: 8 } })
    const editor = mutableEditorView(state)
    const copied: string[] = []

    expect(cutSelectionOrLine(editor.view, { writeText: async (text) => { copied.push(text) } })).toBe(true)
    expect(copied).toEqual(['second\n'])
    expect(editor.state().doc.toString()).toBe('first\nthird')
  })
})

describe('duplicate command', () => {
  it.each([
    ['foo(«a»);', 'foo(a«a»);'],
    ['fo|o();\nbar();', 'foo();\nfo|o();\nbar();'],
    ['«foo();\nbar();»', 'foo();\nbar();\n«foo();\nbar();»'],
  ])('duplicates %j', (before, after) => {
    expect(markedSource(runEditorCommand(markedState(inMethod(before)), duplicateLineOrSelection)))
      .toBe(inMethod(after))
  })
})

describe('comment command', () => {
  it.each([
    ['fo|o();\nbar();', '// foo();\nba|r();'],
    ['// foo();|\nbar();', 'foo();\nbar();|'],
    ['«foo();\nbar();»', '// «foo();\n// bar();»'],
  ])('toggles %j', (before, after) => {
    expect(markedSource(runEditorCommand(markedState(inMethod(before)), toggleJavaComment)))
      .toBe(inMethod(after))
  })

  it('stays on the last line of the document', () => {
    expect(markedSource(runEditorCommand(markedState('class A {}|'), toggleJavaComment))).toBe('// class A {}|')
  })
})
