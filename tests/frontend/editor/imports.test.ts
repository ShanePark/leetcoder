import { history, redo, redoDepth, undo, undoDepth } from '@codemirror/commands'
import { foldEffect, foldedRanges, syntaxTree } from '@codemirror/language'
import { java } from '../../../src/java-language'
import { EditorState, type Extension, type Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { javaAutoImports } from '../../../src/editor'
import { javaImportPruning } from '../../../src/editor/auto-import'
import { documentLoad } from '../../../src/editor/document-load'
import { javaFolding } from '../../../src/editor/import-folding'
import { cancelJavaRename, isJavaRenameActive, javaRenameExtension, renameJavaSymbol } from '../../../src/editor/rename'
import { psLibraryExtension, setPsLibraryMetadata } from '../../../src/completions/library'
import { applyUndo } from './helpers'

describe('Java auto imports', () => {
  it('imports Ps only when the project metadata exposes its methods', () => {
    const source = 'class Solution { Object values = ; }'
    const cursor = source.indexOf(';')
    const base = EditorState.create({ doc: source, extensions: [java(), javaAutoImports, psLibraryExtension] })
    const available = base.update({ effects: setPsLibraryMetadata.of({
      fingerprint: 'fixture',
      methods: [{ name: 'parse', returnType: 'java.lang.Object', parameters: [] }],
    }) }).state
    const unavailable = available.update({ effects: setPsLibraryMetadata.of(null) }).state
    const insert = (state: EditorState) => state.update({
      changes: { from: cursor, insert: 'Ps.parse()' },
      userEvent: 'input.complete',
    }).state.doc.toString()

    expect(insert(base)).not.toContain('import io.github.shanepark.Ps;')
    expect(insert(available)).toContain('import io.github.shanepark.Ps;')
    expect(insert(unavailable)).not.toContain('import io.github.shanepark.Ps;')
  })

  it.each([
    ['TreeNode', 'TreeNode.of(1, 2)', 'io.github.shanepark.leetcode.TreeNode'],
    ['TreeNode', 'new TreeNode(1)', 'io.github.shanepark.leetcode.TreeNode'],
    ['ListNode', 'ListNode.of(1, 2)', 'io.github.shanepark.leetcode.ListNode'],
  ])('imports %s from %s only when the helper library is available', (_type, code, qualified) => {
    const source = 'class Solution { Object values = ; }'
    const cursor = source.indexOf(';')
    const base = EditorState.create({ doc: source, extensions: [java(), javaAutoImports, psLibraryExtension] })
    const available = base.update({ effects: setPsLibraryMetadata.of({
      fingerprint: 'fixture',
      methods: [{ name: 'parse', returnType: 'java.lang.Object', parameters: [] }],
    }) }).state
    const insert = (state: EditorState) => state.update({
      changes: { from: cursor, insert: code },
      userEvent: 'input.complete',
    }).state.doc.toString()

    expect(insert(base)).not.toContain(`import ${qualified};`)
    expect(insert(available)).toContain(`import ${qualified};`)
  })

  describe.each(['ListNode', 'TreeNode'])('a file declaring its own %s', (type) => {
    it.each([
      ['a nested class', (name: string) => `class Solution { static class ${name} {} Object values = ; }`],
      ['a top-level class', (name: string) => `class ${name} {}\nclass Solution { Object values = ; }`],
      ['a record', (name: string) => `class Solution { record ${name}(int val) {} Object values = ; }`],
      ['an interface', (name: string) => `class Solution { interface ${name} {} Object values = ; }`],
    ])('does not import the helper over %s', (_label, source) => {
      const doc = source(type)
      const state = EditorState.create({ doc, extensions: [java(), javaAutoImports, psLibraryExtension] })
        .update({ effects: setPsLibraryMetadata.of({
          fingerprint: 'fixture',
          methods: [{ name: 'parse', returnType: 'java.lang.Object', parameters: [] }],
        }) }).state
      for (const code of [`new ${type}()`, `${type}.of(1)`]) {
        const updated = state.update({
          changes: { from: doc.indexOf(' = ;') + 3, insert: code },
          userEvent: 'input.complete',
        }).state.doc.toString()
        expect(updated).toContain(code)
        expect(updated).not.toContain('import ')
      }
    })
  })

  it('adds imports while a declaration is typed character by character', () => {
    const source = 'class Solution {\n    void test() {\n        |\n    }\n}'
    const cursor = source.indexOf('|')
    let state = EditorState.create({
      doc: source.replace('|', ''),
      selection: { anchor: cursor },
      extensions: [java(), javaAutoImports],
    })

    for (const character of 'List<Integer> list = new ArrayList<>();') {
      const head = state.selection.main.head
      state = state.update({
        changes: { from: head, insert: character },
        selection: { anchor: head + character.length },
        userEvent: 'input.type',
      }).state
    }

    expect(state.doc.toString()).toContain('import java.util.ArrayList;\nimport java.util.List;')
    expect(state.doc.toString()).toContain('List<Integer> list = new ArrayList<>();')
  })

  it('waits for the end of a type name that is being typed', () => {
    let state = EditorState.create({ doc: 'class A {\n    void f()\n}\n', selection: { anchor: 21 }, extensions: [java(), javaAutoImports] })
    const type = (text: string) => {
      for (const insert of text) state = state.update(state.replaceSelection(insert), { userEvent: 'input.type' }).state
    }
    type('List')
    expect(state.doc.toString()).not.toContain('import')
    type('Node a, List')
    expect(state.doc.toString()).not.toContain('import')
    type('<')
    expect(state.doc.toString()).toContain('import java.util.List;')
  })

  it.each([
    ['', 'import org.junit.jupiter.api.Test;\n\n'],
    ['import org.junit.Test;\n\n', 'import org.junit.Test;\n\n'],
    ['import org.junit.jupiter.api.*;\n\n', 'import org.junit.jupiter.api.*;\n\n'],
  ])('imports an annotation once its name is typed below %j', (before, after) => {
    let state = EditorState.create({ doc: `${before}class SolutionTest {\n    \n}`, extensions: [java(), javaAutoImports] })
    for (const insert of '@Test\n@Override') {
      const at = state.doc.length - 2
      state = state.update({ changes: { from: at, insert }, userEvent: 'input.type' }).state
    }
    expect(state.doc.toString()).toBe(`${after}class SolutionTest {\n    @Test\n@Override\n}`)
  })

  it('leaves an annotation alone that the file declares or names in full', () => {
    const source = '@interface Test { }\nclass SolutionTest {\n}'
    const state = EditorState.create({ doc: source, extensions: [java(), javaAutoImports] }).update({
      changes: { from: source.length - 1, insert: '@Test @org.junit.jupiter.api.Nested ' }, userEvent: 'input.paste',
    }).state
    expect(state.doc.toString()).not.toContain('import')
  })

  it('imports all known types from a pasted declaration in the same edit', () => {
    const source = `package shane.leetcode.problems.easy;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class Solution {
    void test() {
    }
}`
    const insertion = source.indexOf('    }')
    let state = EditorState.create({ doc: source, extensions: [java(), javaAutoImports, history()] })
    state = state.update({
      changes: { from: insertion, insert: '        List<Integer> list = new ArrayList<>();\n' },
      selection: { anchor: insertion + '        List<Integer> list = new ArrayList<>();\n'.length },
      userEvent: 'input.paste',
    }).state

    expect(state.doc.toString()).toContain(
      'import org.junit.jupiter.api.Test;\n\nimport java.util.ArrayList;\nimport java.util.List;\n\nimport static',
    )
    expect(state.doc.toString()).toContain('List<Integer> list = new ArrayList<>();')

    const undone = applyUndo(state)
    expect(undone.handled).toBe(true)
    expect(undone.state.doc.toString()).toBe(source)
  })

  it.each([
    'int a =', 'if (n > ', 'help(1, ', 'n > 1 ? ', 'String s = "a', 'for (int i = 0; ', 'return', 'n +=', 'Integer', 'if (n > 0)',
  ])('imports the types of a declaration inserted below the unfinished %s', (unfinished) => {
    const source = `class A {\n    void f(int n) {\n        ${unfinished}\n        n++;\n    }\n}\n`
    const state = EditorState.create({ doc: source, extensions: [java(), javaAutoImports] }).update({
      changes: { from: source.indexOf('        n++;'), insert: '        Map<Integer, List<Integer>> map = g();\n' },
      userEvent: 'input.introduceVariable',
    }).state

    expect(state.doc.toString()).toMatch(/^import java\.util\.List;\nimport java\.util\.Map;\n\nclass A/)
  })

  it('imports static type receivers inserted by completion snippets', () => {
    const source = 'class Solution { Object values = |; }'
    const cursor = source.indexOf('|')
    let state = EditorState.create({
      doc: source.replace('|', ''),
      extensions: [java(), javaAutoImports],
    })
    state = state.update({
      changes: { from: cursor, insert: 'List.of()' },
      selection: { anchor: cursor + 'List.of()'.length },
      userEvent: 'input.complete',
    }).state

    expect(state.doc.toString()).toBe(
      'import java.util.List;\n\nclass Solution { Object values = List.of(); }',
    )
  })

  it('ignores comments, literals, fully qualified types, and external import collisions', () => {
    const source = `import example.List;

class Solution {
    String text = "ArrayList";
    // ArrayList ignored;
    java.util.List<Integer> values;
}`
    let state = EditorState.create({ doc: source, extensions: [java(), javaAutoImports] })
    state = state.update({
      changes: { from: source.length, insert: '\n' },
      userEvent: 'input.type',
    }).state

    expect(state.doc.toString()).toBe(`${source}\n`)
  })

  describe('the place of a new import', () => {
    const insert = (source: string, code: string): string => EditorState.create({
      doc: source, extensions: [java(), javaAutoImports],
    }).update({
      changes: { from: source.lastIndexOf('}'), insert: code }, userEvent: 'input.paste',
    }).state.doc.toString().split('\n\nclass')[0]

    const TEST = 'import org.junit.jupiter.api.Test;'
    const STATIC = 'import static org.assertj.core.api.Assertions.assertThat;'

    it.each([
      ['between imports of its section', `${TEST}\n\nimport java.util.ArrayList;\nimport java.util.Map;`,
        `${TEST}\n\nimport java.util.ArrayList;\nimport java.util.List;\nimport java.util.Map;`],
      ['after its section', `${TEST}\n\nimport java.util.ArrayList;\n\n${STATIC}`,
        `${TEST}\n\nimport java.util.ArrayList;\nimport java.util.List;\n\n${STATIC}`],
      ['in a new section after other packages', TEST, `${TEST}\n\nimport java.util.List;`],
      ['in a new section between two others', `${TEST}\n\n${STATIC}`, `${TEST}\n\nimport java.util.List;\n\n${STATIC}`],
      ['in a new section before static imports', STATIC, `import java.util.List;\n\n${STATIC}`],
      ['below a licence comment', '/* Licence\n */', '/* Licence\n */\n\nimport java.util.List;'],
      ['below a comment with a blank line after it', '// Licence', '// Licence\n\nimport java.util.List;'],
      ['behind the comment of the last import', 'import java.util.ArrayList; // a', 'import java.util.ArrayList; // a\nimport java.util.List;'],
    ])('is %s', (_label, before, after) => {
      expect(insert(`${before}\n\nclass A {\n}\n`, '    List<Integer> a;\n')).toBe(after)
    })

    it('is above a comment about the class', () => {
      for (const comment of ['/** Doc. */', '// note']) {
        expect(insert(`${comment}\nclass A {\n}\n`, '    List<Integer> a;\n')).toMatch(/^import java\.util\.List;\n\n\/[/*]/)
      }
    })

    it('is nowhere for the name of a type parameter', () => {
      expect(insert('class A<Set> {\n}\n', '    Set a;\n')).not.toContain('import')
    })
  })

  describe('in a long document whose syntax tree is unfinished', () => {
    const fields = Array.from({ length: 600 }, (_, index) => `    int field${index} = ${index};`).join('\n')
    const source = `class A {\n${fields}\n}\n`
    const code = '    Map<Integer, Set<Integer>> a = new HashMap<>();\n'

    // Every look at the clock costs 0.1 ms, so CodeMirror's 20 ms per edit always run out before the end.
    beforeEach(() => {
      let now = 0
      vi.spyOn(Date, 'now').mockImplementation(() => { now += 0.1; return now })
    })
    afterEach(() => { vi.restoreAllMocks() })

    const insert = (extensions: Extension, userEvent: string, doc = source, text = code): EditorState => (
      EditorState.create({ doc, extensions: [java(), extensions] }).update({
        changes: { from: doc.lastIndexOf('}'), insert: text }, userEvent,
      }).state
    )

    it.each([
      'input.paste', 'input.drop', 'input.complete', 'input.completeStatement', 'input.createMethod',
      'input.introduceVariable', 'input.extractMethod', 'input.inlineField', 'input.replace',
    ])('imports the types of one %s', (userEvent) => {
      const plain = insert([], userEvent)
      expect(syntaxTree(plain).length).toBeLessThan(source.length)

      const text = insert(javaAutoImports, userEvent).doc.toString()
      expect(text).toBe(`import java.util.HashMap;\nimport java.util.Map;\nimport java.util.Set;\n\n${plain.doc.toString()}`)
    })

    it('does not wait for the parser on a keystroke', () => {
      expect(insert(javaAutoImports, 'input.type').doc.toString()).not.toContain('import')
      const withCode = source.replace(/}\n$/, `${code}}\n`)
      expect(insert(javaAutoImports, 'input', withCode, '\n    ').doc.toString()).not.toContain('import')
    })
  })

  it('keeps a folded import block one fold when an import joins it', () => {
    const block = 'import java.util.List;\nimport java.util.Map;'
    const source = `${block}\n\nclass A {\n}\n`
    const folded = EditorState.create({ doc: source, extensions: [java(), javaAutoImports, javaFolding] })
      .update({ effects: foldEffect.of({ from: 0, to: block.length }) }).state
    for (const type of ['Set', 'ArrayList']) {
      const state = folded.update({
        changes: { from: source.lastIndexOf('}'), insert: `    ${type}<Integer> a;\n` }, userEvent: 'input.paste',
      }).state
      const folds: string[] = []
      foldedRanges(state).between(0, state.doc.length, (from, to) => { folds.push(state.doc.sliceString(from, to)) })
      expect(folds).toHaveLength(1)
      expect(folds[0].split('\n')).toHaveLength(3)
      expect(folds[0]).toContain(`import java.util.${type};`)
    }
  })
})

describe('import pruning', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** The plugin on a view without a page, which only passes transactions on. */
  function openEditor(source: string, extensions: Extension = []) {
    let state = EditorState.create({ doc: source, extensions: [java(), javaAutoImports, history(), extensions] })
    const view = {
      get state() { return state },
      dispatch: (input: TransactionSpec | readonly Transaction[]) => {
        for (const tr of Array.isArray(input) ? input : [state.update(input as TransactionSpec)]) apply(tr)
      },
    }
    const plugin = (javaImportPruning as unknown as {
      create: (view: EditorView) => { update: (update: ViewUpdate) => void }
    }).create(view as unknown as EditorView)
    const apply = (transaction: Transaction): void => {
      const startState = state
      state = transaction.state
      plugin.update({
        docChanged: transaction.docChanged, startState, state, transactions: [transaction],
      } as unknown as ViewUpdate)
    }
    const replace = (text: string, insert: string, spec: TransactionSpec = { userEvent: 'input.type' }): void => {
      const from = state.doc.toString().indexOf(text)
      view.dispatch({ changes: { from, to: from + text.length, insert }, selection: { anchor: from + insert.length }, ...spec })
    }
    return {
      view: view as unknown as EditorView,
      replace,
      undo: () => { undo({ state, dispatch: apply }) },
      redo: () => { redo({ state, dispatch: apply }) },
      state: () => state,
      text: () => state.doc.toString(),
      settle: () => { vi.advanceTimersByTime(1000) },
    }
  }

  const SOURCE = 'import java.util.List;\n\nclass A {\n    List<Integer> a;\n    int b;\n}\n'

  it('removes an import after its last use is gone', () => {
    const editor = openEditor(SOURCE)
    editor.replace('    List<Integer> a;\n', '')
    expect(editor.text()).toContain('import java.util.List;')
    editor.settle()
    expect(editor.text()).toBe('class A {\n    int b;\n}\n')
  })

  it('removes an import that the editor added for a name typed on the way to another', () => {
    const editor = openEditor('class A {\n    int b;\n}\n')
    editor.replace('int b;', 'List b;')
    expect(editor.text()).toContain('import java.util.List;')
    editor.replace('List b;', 'Listing b;')
    editor.settle()
    expect(editor.text()).toBe('class A {\n    Listing b;\n}\n')
  })

  it('keeps an import that was written ahead of its first use', () => {
    const editor = openEditor('import java.util.List;\n\nclass A {\n    int b;\n}\n')
    editor.replace('import java.util.List;\n', 'import java.util.List;\nimport java.util.Set;\n')
    editor.settle()
    editor.replace('int b;', 'int c;')
    editor.settle()
    expect(editor.text()).toContain('import java.util.List;\nimport java.util.Set;\n')

    editor.replace('int c;', 'Set<Integer> c;')
    editor.settle()
    editor.replace('Set<Integer> c;', 'int c;')
    editor.settle()
    expect(editor.text()).toContain('import java.util.List;\n\n')
  })

  it('leaves the imports alone while the cursor is in them', () => {
    const editor = openEditor(SOURCE)
    editor.replace('    List<Integer> a;\n', '', { selection: { anchor: 5 }, userEvent: 'delete' })
    editor.settle()
    expect(editor.text()).toContain('import java.util.List;')
  })

  it('does not take back an undo', () => {
    const editor = openEditor(SOURCE)
    editor.replace('    List<Integer> a;\n', '')
    editor.settle()
    editor.undo()
    editor.settle()
    expect(editor.text()).toContain('import java.util.List;')
    expect(redoDepth(editor.state())).toBe(1)
    editor.undo()
    editor.settle()
    expect(editor.text()).toBe(SOURCE)
  })

  it('takes no undo step of its own, and follows what is undone and redone', () => {
    const editor = openEditor(SOURCE)
    const without = 'class A {\n    int b;\n}\n'
    editor.view.dispatch({ selection: { anchor: SOURCE.indexOf('List<') } })
    editor.replace('    List<Integer> a;\n', '')
    editor.settle()
    expect(undoDepth(editor.state())).toBe(1)
    editor.undo()
    vi.advanceTimersByTime(0)
    expect(editor.text()).toBe(SOURCE)
    editor.redo()
    vi.advanceTimersByTime(0)
    expect(editor.text()).toBe(without)
  })

  it('leaves nothing behind when the code that brought an import is undone', () => {
    const start = 'class A {\n    int b;\n}\n'
    const editor = openEditor(start)
    editor.replace('int b;', 'List<Integer> b;', { userEvent: 'input.paste' })
    expect(editor.text()).toContain('import java.util.List;')
    editor.replace('    List<Integer> b;\n', '', { userEvent: 'delete' })
    editor.settle()
    expect(editor.text()).toBe('class A {\n}\n')
    editor.undo()
    editor.undo()
    editor.settle()
    expect(editor.text()).toBe(start)
  })

  it('adds the import of a type name at the cursor after a pause', () => {
    const editor = openEditor('import java.util.HashMap;\n\nclass A {\n    Object a = new HashMap<>();\n}\n')
    editor.replace('HashMap<', 'TreeMa<')
    editor.replace('TreeMa', 'TreeMap')
    expect(editor.text()).not.toContain('import java.util.TreeMap;')
    editor.settle()
    expect(editor.text()).toBe('import java.util.TreeMap;\n\nclass A {\n    Object a = new TreeMap<>();\n}\n')
  })

  it('does not bring back an import that was deleted by hand', () => {
    const editor = openEditor(SOURCE)
    editor.replace('import java.util.List;\n', '', { userEvent: 'delete' })
    editor.settle()
    expect(editor.text()).not.toContain('import')
  })

  it('waits while a symbol is being renamed', () => {
    const editor = openEditor(SOURCE, javaRenameExtension)
    editor.replace('List<Integer> a;\n    int b', 'int b')
    renameJavaSymbol(editor.view)
    expect(isJavaRenameActive(editor.state())).toBe(true)
    editor.settle()
    expect(editor.text()).toContain('import java.util.List;')
    expect(cancelJavaRename(editor.view)).toBe(true)
    editor.settle()
    expect(editor.text()).toBe('class A {\n    int b;\n}\n')
  })

  it('forgets the types of the document before', () => {
    const editor = openEditor(SOURCE)
    editor.replace('int b;', 'int c;')
    editor.settle()
    const next = 'import java.util.List;\n\nclass B {\n    int b;\n}\n'
    editor.replace(editor.text(), next, { annotations: documentLoad.of(true) })
    editor.replace('int b;', 'int c;')
    editor.settle()
    expect(editor.text()).toBe(next.replace('int b;', 'int c;'))
  })
})
