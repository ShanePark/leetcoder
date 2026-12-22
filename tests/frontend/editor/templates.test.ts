import {
  autocompletion,
  clearSnippet,
  completionStatus,
  hasNextSnippetField,
  hasPrevSnippetField,
  prevSnippetField,
  startCompletion,
  CompletionContext,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, redo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState, Prec, StateEffect, type TransactionSpec } from '@codemirror/state'
import { keymap, runScopeHandlers, type EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'

const acceptCompletionMock = vi.hoisted(() => vi.fn())
vi.mock('@codemirror/autocomplete', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@codemirror/autocomplete')>()
  acceptCompletionMock.mockImplementation((view: EditorView) => actual.acceptCompletion(view))
  return { ...actual, acceptCompletion: acceptCompletionMock }
})

import { expandJavaTemplateOnTab } from '../../../src/editor'
import { javaAutoImports } from '../../../src/editor/auto-import'
import { javaIndentation } from '../../../src/editor/java-indent'
import {
  finishJavaIterTemplate,
  finishJavaTemplate,
  javaCompletions,
  javaCompletionSource,
  javaIterTemplateExtension,
  isJavaIterVariableNameField,
} from '../../../src/completions'
import { javaIterCompletion, isJavaTestNameField, linkedSnippet } from '../../../src/completions/templates'
import { runEditorCommand, mutableEditorView, javaState, applyUndo } from './helpers'

/** A state that indents like the app and has the template extensions. */
function templateState(source: string): EditorState {
  return EditorState.create({
    doc: source,
    extensions: [
      java(),
      javaIterTemplateExtension,
      indentUnit.of('    '),
      javaIndentation,
      history(),
      EditorState.allowMultipleSelections.of(true),
    ],
  })
}

/** The same with a view, its cursor at `|`. */
function javaTemplateHarness(source: string) {
  return mutableEditorView(
    templateState(source.replace('|', '')).update({ selection: { anchor: source.indexOf('|') } }).state,
  )
}

describe('Java template Tab command', () => {
  function testNameHarness() {
    const source = 'class S {\n    test\n}'
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      extensions: [java(), indentUnit.of('    '), autocompletion({ override: [javaCompletions] })],
      selection: { anchor: source.indexOf('test') + 'test'.length },
    }))
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const name = harness.state().selection.main
    for (const letter of 'test') {
      harness.view.dispatch({
        changes: { from: harness.state().selection.main.head, insert: letter },
        selection: { anchor: harness.state().selection.main.head + 1 },
        userEvent: 'input.type',
      })
    }
    expect(harness.state().selection.main.head).toBe(name.from + 'test'.length)
    return harness
  }

  it('keeps a typed test method name literal when Enter finishes the template', () => {
    const harness = testNameHarness()
    const state = harness.state()
    const context = new CompletionContext(state, state.selection.main.head, false)
    expect(isJavaTestNameField(state)).toBe(true)
    expect(javaCompletions(context)).toBeNull()
    expect(javaCompletionSource(context)).toBeNull()
    const beforeExpansion = EditorState.create({ doc: 'class S { test' })
    const cached = javaCompletions(new CompletionContext(beforeExpansion, beforeExpansion.doc.length, false))
    if (typeof cached?.validFor !== 'function') throw new Error('Java completion must validate cached options')
    expect(cached.validFor('test', context.pos - 'test'.length, context.pos, state)).toBe(false)

    // A stale popup must not replace the declaration name with another template.
    acceptCompletionMock.mockClear()
    const before = state.doc.toString()
    expect(finishJavaTemplate(harness.view)).toBe(true)
    expect(acceptCompletionMock).not.toHaveBeenCalled()
    expect(harness.state().doc.toString()).toBe(before)
    expect(before).toContain('public void test() {')
    expect(harness.state().selection.main.head).toBe(before.indexOf('assertThat()') + 'assertThat('.length)
    expect(hasNextSnippetField(harness.state()) || hasPrevSnippetField(harness.state())).toBe(false)
    expect(isJavaTestNameField(harness.state())).toBe(false)
  })

  it('allows expression completion after Tab leaves the test method name', () => {
    const harness = testNameHarness()
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const assertion = harness.state().selection.main.head
    harness.view.dispatch({
      changes: { from: assertion, insert: 'test' },
      selection: { anchor: assertion + 'test'.length },
      userEvent: 'input.type',
    })
    const state = harness.state()
    expect(isJavaTestNameField(state)).toBe(false)
    expect(javaCompletions(new CompletionContext(state, state.selection.main.head, false))).not.toBeNull()
  })

  it('restores completion when the test name snippet is cancelled', () => {
    const harness = testNameHarness()
    expect(clearSnippet(harness.view)).toBe(true)
    expect(isJavaTestNameField(harness.state())).toBe(false)
    acceptCompletionMock.mockClear()
    expect(finishJavaTemplate(harness.view)).toBe(false)
    expect(acceptCompletionMock).toHaveBeenCalledOnce()
  })

  it('expands test at a class declaration', () => {
    const source = `class S {
    test
}`
    const cursor = source.indexOf('test') + 'test'.length
    const state = runEditorCommand(
      EditorState.create({
        doc: source,
        extensions: [java(), indentUnit.of('    '), EditorState.allowMultipleSelections.of(true)],
        selection: { anchor: cursor },
      }),
      expandJavaTemplateOnTab,
    )

    expect(state.doc.toString()).toBe(`import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class S {
    @Test
    public void () {
        assertThat()
    }
}`)
  })

  it('leaves test unchanged inside a method body', () => {
    const source = `class S {
    void helper() {
        test
    }
}`
    const cursor = source.indexOf('test') + 'test'.length
    const harness = mutableEditorView(
      templateState(source).update({ selection: { anchor: cursor } }).state,
    )

    expect(expandJavaTemplateOnTab(harness.view)).toBe(false)
    expect(harness.state().doc.toString()).toBe(source)
  })

  it('moves from the test name field to the assertion field on Tab', () => {
    const source = `class S {
    test
}`
    const cursor = source.indexOf('test') + 'test'.length
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      extensions: [java(), indentUnit.of('    '), EditorState.allowMultipleSelections.of(true)],
      selection: { anchor: cursor },
    }))

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const expanded = harness.state().doc.toString()
    expect(harness.state().selection.main.head).toBe(expanded.indexOf('()'))
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().selection.main.head).toBe(expanded.indexOf('assertThat()') + 'assertThat('.length)
  })

  it('expands sout at the cursor', () => {
    const source = `class S {
    void f() {
        sout
    }
}`
    const cursor = source.indexOf('sout') + 'sout'.length
    const state = runEditorCommand(
      templateState(source).update({ selection: { anchor: cursor } }).state,
      expandJavaTemplateOnTab,
    )

    expect(state.doc.toString()).toBe(`class S {
    void f() {
        System.out.println();
    }
}`)
  })

  it('finishes a linked print field on Enter without mirroring a newline', () => {
    const source = `class S {
    void f(int n) {
        serrv
    }
}`
    const cursor = source.indexOf('serrv') + 'serrv'.length
    let state = EditorState.create({
      doc: source,
      extensions: [
        java(),
        keymap.of(defaultKeymap),
        Prec.high(keymap.of([{ key: 'Enter', run: finishJavaTemplate }])),
        EditorState.allowMultipleSelections.of(true),
      ],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    const expandedSource = state.doc.toString()
    const templateEnd = expandedSource.indexOf(';', expandedSource.indexOf('System.err.println')) + 1
    const enter = () => runScopeHandlers(view, {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')

    expect(enter()).toBe(true)
    expect(state.doc.toString()).toBe(expandedSource)
    expect(state.selection.ranges).toHaveLength(1)
    expect(state.selection.main.head).toBe(templateEnd)
    expect(hasNextSnippetField(state) || hasPrevSnippetField(state)).toBe(false)

    // Once the linked field is finished, a later Enter creates one ordinary
    // newline at the final cursor instead of mirroring it into the print call.
    expect(enter()).toBe(true)
    expect(state.selection.ranges).toHaveLength(1)
    expect(state.doc.lines).toBe(expandedSource.split('\n').length + 1)
  })

  it('runs template finish before an active completion Enter binding', () => {
    const source = `class S {
    void f(int n) {
        serrv
    }
}`
    const cursor = source.indexOf('serrv') + 'serrv'.length
    const calls: string[] = []
    let state = EditorState.create({
      doc: source,
      extensions: [
        java(),
        EditorState.allowMultipleSelections.of(true),
        // This mirrors the production order: the template binding is
        // Prec.highest and autocompletion contributes its own highest Enter
        // binding later in the extension list.
        Prec.highest(keymap.of([{
          key: 'Enter',
          run: (view: EditorView) => {
            calls.push('template')
            return finishJavaTemplate(view)
          },
        }])),
        autocompletion({ override: [javaCompletions] }),
        // A selected completion makes CodeMirror's Enter handler return true.
        // Keep a synthetic binding here so this test remains DOM-free while
        // still proving the precedence required by the real popup path.
        Prec.highest(keymap.of([{
          key: 'Enter',
          run: () => {
            calls.push('completion')
            return true
          },
        }])),
        keymap.of(defaultKeymap),
      ],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    const expanded = state.doc.toString()
    expect(runScopeHandlers(view, {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')).toBe(true)
    expect(calls).toEqual(['template'])
    expect(state.doc.toString()).toBe(expanded)
    expect(state.selection.ranges).toHaveLength(1)
  })

  it('expands mod at the cursor', () => {
    const source = `class S {
    void f() {
        mod
    }
}`
    const cursor = source.indexOf('mod') + 'mod'.length
    const state = runEditorCommand(
      templateState(source).update({ selection: { anchor: cursor } }).state,
      expandJavaTemplateOnTab,
    )

    expect(state.doc.toString()).toBe(`class S {
    void f() {
        final int MOD = (int) 1e9 + 7;
    }
}`)
  })

  it('expands iter with the visible collection target on Tab', () => {
    const source = `class S {
    void f(List<Integer> nums) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const state = runEditorCommand(
      templateState(source).update({ selection: { anchor: cursor } }).state,
      expandJavaTemplateOnTab,
    )

    expect(state.doc.toString()).toBe([
      'class S {',
      '    void f(List<Integer> nums) {',
      '        for (Integer num : nums) {',
      ' '.repeat(12),
      '        }',
      '    }',
      '}',
    ].join('\n'))
  })

  it('expands a multi-target iter immediately on Tab', () => {
    const source = `class S {
    void f(List<Integer> nums, String[] names) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const initial = EditorState.create({
      doc: source,
      extensions: [java(), autocompletion({ override: [javaCompletions] })],
      selection: { anchor: cursor },
    })
    const harness = mutableEditorView(initial)

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('for (String name : names)')
  })

  it('expands the first iter target when Tab arrives while choices are still pending', () => {
    const source = `class S {
    void f(List<Integer> nums, String[] names) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const initial = EditorState.create({
      doc: source,
      extensions: [
        java(),
        javaIterTemplateExtension,
        autocompletion({ override: [javaCompletions] }),
      ],
      selection: { anchor: cursor },
    })
    const harness = mutableEditorView(initial)

    expect(startCompletion(harness.view)).toBe(true)
    expect(completionStatus(harness.state())).toBe('pending')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('for (String name : names)')
  })

  it('suppresses target completions and finishes an iter variable field on Enter', () => {
    const source = `class S {
    void f(int[] digits) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      extensions: [
        java(),
        javaIterTemplateExtension,
        autocompletion({ override: [javaCompletions] }),
      ],
      selection: { anchor: cursor },
    }))
    const completion = javaIterCompletion({ name: 'digits', elementType: 'int', variableName: 'item' })
    if (typeof completion.apply !== 'function') throw new Error('iter completion must expand as a snippet')
    completion.apply(harness.view, completion, cursor - 'iter'.length, cursor)

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const variable = harness.state().selection.main
    harness.view.dispatch({
      changes: { from: variable.from, to: variable.to, insert: 'digit' },
      selection: { anchor: variable.from + 'digit'.length },
      userEvent: 'input.type',
    })
    const state = harness.state()
    expect(isJavaIterVariableNameField(state)).toBe(true)
    expect(javaCompletions(new CompletionContext(state, state.selection.main.head, false))).toBeNull()

    acceptCompletionMock.mockClear()
    expect(finishJavaTemplate(harness.view)).toBe(true)
    expect(acceptCompletionMock).not.toHaveBeenCalled()
    expect(harness.state().doc.toString()).toContain('for (int digit : digits)')
  })

  it('stays in the iter target after accepting completion and finishes with the inferred name', () => {
    const source = `class S {
    void f(boolean[] appear, int[] digits) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const harness = mutableEditorView(
      templateState(source).update({ selection: { anchor: cursor } }).state,
    )
    const completion = javaIterCompletion({ name: 'appear', elementType: 'boolean', variableName: 'item' })

    expect(typeof completion.apply).toBe('function')
    if (typeof completion.apply !== 'function') throw new Error('iter completion must expand as a snippet')
    completion.apply(harness.view, completion, cursor - 'iter'.length, cursor)
    expect(harness.state().doc.toString()).toContain('for (boolean item : appear)')

    const target = harness.state().selection.main
    harness.view.dispatch({
      changes: { from: target.from, to: target.to, insert: 'digits' },
      selection: { anchor: target.from + 'digits'.length },
      userEvent: 'input.type',
    })
    expect(harness.state().doc.toString()).toContain('for (int digit : digits)')

    acceptCompletionMock.mockImplementationOnce((view: EditorView) => {
      const targetFrom = view.state.doc.toString().indexOf('digits', view.state.doc.toString().indexOf('for ('))
      view.dispatch({
        changes: { from: targetFrom, to: targetFrom + 'digits'.length, insert: 'digits' },
        selection: { anchor: targetFrom + 'digits'.length },
        userEvent: 'input.complete',
      })
      return true
    })

    expect(finishJavaTemplate(harness.view)).toBe(true)
    const accepted = harness.state()
    expect(accepted.sliceDoc(0, accepted.selection.main.head)).toMatch(/for \(int digit : digits$/)

    expect(finishJavaTemplate(harness.view)).toBe(true)
    const finished = harness.state()
    const loopFrom = finished.doc.toString().indexOf('for (int digit : digits)')
    const bodyPosition = finished.doc.toString().indexOf('\n', loopFrom) + 1 + 12
    expect(finished.selection.main.from).toBe(bodyPosition)
    harness.view.dispatch(finished.replaceSelection('return;'))
    expect(harness.state().doc.toString()).toContain('            return;')
  })

  it('keeps iter snippet fields editable as Tab advances through them', () => {
    const source = `class S {
    void f() {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const harness = mutableEditorView(
      templateState(source).update({ selection: { anchor: cursor } }).state,
    )

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('for (var item : items)')
    expect(harness.state().sliceDoc(harness.state().selection.main.from, harness.state().selection.main.to)).toBe('items')

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().sliceDoc(harness.state().selection.main.from, harness.state().selection.main.to)).toBe('var')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().sliceDoc(harness.state().selection.main.from, harness.state().selection.main.to)).toBe('item')
  })

  it('finishes iter on Enter at the body placeholder without adding a newline', () => {
    const source = `class S {
    void f(List<Integer> list) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    let state = EditorState.create({
      doc: source,
      extensions: [
        java(), indentUnit.of('    '),
        history(),
        javaIterTemplateExtension,
        keymap.of(defaultKeymap),
        Prec.high(keymap.of([{ key: 'Enter', run: finishJavaIterTemplate }])),
      ],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    const expandedSource = state.doc.toString()
    const loopFrom = expandedSource.indexOf('for (')
    const bodyPosition = expandedSource.indexOf('\n', loopFrom) + 1 + 12
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('list')
    expect(hasNextSnippetField(state) || hasPrevSnippetField(state)).toBe(true)

    const enter = () => runScopeHandlers(view, {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')

    expect(enter()).toBe(true)
    expect(state.doc.toString()).toBe(expandedSource)
    expect(state.selection.main.from).toBe(bodyPosition)
    expect(hasNextSnippetField(state) || hasPrevSnippetField(state)).toBe(false)

    // Once the template is finished, Enter is ordinary editor input again.
    expect(enter()).toBe(true)
    expect(state.doc.toString()).not.toBe(expandedSource)
    expect(state.doc.lines).toBe(expandedSource.split('\n').length + 1)
  })

  it('finishes edited iter fields and stops target-to-type updates afterward', () => {
    const source = `class S {
    void f(String s, List<Integer> list) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    let state = EditorState.create({
      doc: source,
      extensions: [
        java(),
        javaIterTemplateExtension,
        keymap.of(defaultKeymap),
        Prec.high(keymap.of([{ key: 'Enter', run: finishJavaIterTemplate }])),
      ],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    const target = state.selection.main
    state = state.update({
      changes: { from: target.from, to: target.to, insert: 's.toCharArray()' },
      selection: { anchor: target.from + 's.toCharArray()'.length },
      userEvent: 'input.paste',
    }).state
    expect(state.doc.toString()).toContain('for (char c : s.toCharArray())')

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('char')
    expect(expandJavaTemplateOnTab(view)).toBe(true)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('c')
    state = state.update(state.replaceSelection('ch')).state

    expect(finishJavaIterTemplate(view)).toBe(true)
    const finished = state.doc.toString()
    expect(finished).toContain('for (char ch : s.toCharArray())')
    const targetFrom = finished.indexOf('s.toCharArray()')
    state = state.update({
      changes: { from: targetFrom, to: targetFrom + 's.toCharArray()'.length, insert: 'list' },
      selection: { anchor: targetFrom + 'list'.length },
      userEvent: 'input.type',
    }).state
    expect(state.doc.toString()).toContain('for (char ch : list)')
  })

  it('does not finish an iter after Escape has cancelled its snippet fields', () => {
    const source = `class S {
    void f(List<Integer> list) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    let state = EditorState.create({
      doc: source,
      extensions: [
        java(),
        javaIterTemplateExtension,
        keymap.of(defaultKeymap),
        Prec.high(keymap.of([{ key: 'Enter', run: finishJavaIterTemplate }])),
      ],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    const bodyPosition = state.doc.toString().indexOf('\n', state.doc.toString().indexOf('for (')) + 1 + 12
    expect(clearSnippet(view)).toBe(true)
    expect(hasNextSnippetField(state) || hasPrevSnippetField(state)).toBe(false)

    const beforeEnter = state.doc.toString()
    const handled = runScopeHandlers(view, {
      key: 'Enter',
      keyCode: 13,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')

    expect(handled).toBe(true)
    expect(state.selection.main.from).not.toBe(bodyPosition)
    expect(state.doc.toString()).not.toBe(beforeEnter)
  })

  it('restores iter type and name linkage after undoing and redoing a target replacement', () => {
    const source = `class S {
    void f(String s, List<Integer> list) {
        iter
    }
}`
    const cursor = source.indexOf('iter') + 'iter'.length
    const initial = EditorState.create({
      doc: source,
      extensions: [java(), history(), javaIterTemplateExtension],
      selection: { anchor: cursor },
    })
    const expanded = mutableEditorView(initial)
    expect(expandJavaTemplateOnTab(expanded.view)).toBe(true)
    const afterExpansion = expanded.state()
    const target = afterExpansion.selection.main
    const replaced = afterExpansion.update({
      changes: { from: target.from, to: target.to, insert: 's.toCharArray()' },
      selection: { anchor: target.from + 's.toCharArray()'.length },
      userEvent: 'input.paste',
    }).state
    expect(replaced.doc.toString()).toContain('for (char c : s.toCharArray())')

    const undone = applyUndo(replaced)
    expect(undone.handled).toBe(true)
    expect(undone.state.doc.toString()).toContain('for (Integer i : list)')
    const redone = runEditorCommand(undone.state, redo)
    expect(redone.doc.toString()).toContain('for (char c : s.toCharArray())')
    expect(applyUndo(redone).state.doc.toString()).toBe(undone.state.doc.toString())
    const targetAfterUndo = undone.state.selection.main
    const reapplied = undone.state.update({
      changes: { from: targetAfterUndo.from, to: targetAfterUndo.to, insert: 's.toCharArray()' },
      selection: { anchor: targetAfterUndo.from + 's.toCharArray()'.length },
      userEvent: 'input.paste',
    }).state
    expect(reapplied.doc.toString()).toContain('for (char c : s.toCharArray())')
  })

  it.each([
    ['names', 'for (String name : names)'],
    ['rows.get(0)', 'for (Integer i : rows.get(0))'],
    ['map.entrySet()', 'for (Map.Entry<Integer, int[]> e : map.entrySet())'],
    ['map.keySet()', 'for (Integer key : map.keySet())'],
    ['names[0].split(" ")', 'for (String s : names[0].split(" "))'],
    ['unknown.children', 'for (var child : unknown.children)'],
    ['', 'for (int num : )'],
  ])('declares the loop variable for the iter target %j', (target, header) => {
    const harness = javaTemplateHarness('class S {\n    void f(String[] names, List<List<Integer>> rows, Map<Integer, int[]> map, int[] nums) {\n        iter|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('for (int num : nums)')
    harness.view.dispatch(harness.state().replaceSelection(target))
    expect(harness.state().doc.toString()).toContain(header)
  })

  it('keeps the element of an index loop in step with both places of its target', () => {
    const harness = javaTemplateHarness('class S {\n    void f(String[] names, int[] nums) {\n        itar|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    harness.view.dispatch(harness.state().replaceSelection('names'))
    expect(harness.state().doc.toString()).toContain([
      '        for (int i = 0; i < names.length; i++) {',
      '            String name = names[i];',
      '            ',
      '        }',
    ].join('\n'))
    expect(finishJavaTemplate(harness.view)).toBe(true)
    expect(harness.state().selection.ranges).toHaveLength(1)
    expect(harness.state().doc.lineAt(harness.state().selection.main.head).text).toBe(' '.repeat(12))
  })

  it('never names the element of an index loop like the index', () => {
    const harness = javaTemplateHarness('class S {\n    void f(String[] names, int[] arr) {\n        itar|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    harness.view.dispatch(harness.state().replaceSelection('names'))
    expect(harness.state().doc.toString()).toContain('String name = names[i];')
    harness.view.dispatch({ changes: harness.state().selection.ranges.map(({ head }) => ({ from: head - 'names'.length, to: head, insert: 'arr' })) })
    expect(harness.state().doc.toString()).toContain('for (int i = 0; i < arr.length; i++) {\n            int j = arr[i];')
  })

  it('starts an index loop at its limit and goes back to the index', () => {
    const harness = javaTemplateHarness('class S {\n    void f(int[] nums) {\n        fori|\n    }\n}')
    const selected = () => harness.state().selection.ranges.map(({ from, to }) => harness.state().sliceDoc(from, to))
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(selected()).toEqual(['nums.length'])
    expect(prevSnippetField(harness.view)).toBe(true)
    expect(selected()).toEqual(['i', 'i', 'i'])
  })

  it('puts a template where its line belongs', () => {
    const harness = javaTemplateHarness('class S {\n    void f(int[] nums) {\niter|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const { main } = harness.state().selection
    expect(harness.state().sliceDoc(main.from, main.to)).toBe('nums')
    expect(harness.state().doc.toString()).toContain(
      `\n        for (int num : nums) {\n${' '.repeat(12)}\n        }\n    }`,
    )
  })

  it('finds its fields again after imports were added above', () => {
    const source = 'class S {\n    void f(ArrayList<List<Integer>> rows, int[] nums) {\n        iter|\n    }\n}'
    const harness = mutableEditorView(templateState(source.replace('|', '')).update({
      selection: { anchor: source.indexOf('|') },
      effects: StateEffect.appendConfig.of(javaAutoImports),
    }).state)
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('import java.util.ArrayList;')
    harness.view.dispatch(harness.state().replaceSelection('rows'))
    expect(harness.state().doc.toString()).toContain('for (List<Integer> row : rows)')
  })

  it.each([
    ['iter', 'class S {\n    void f(int[] nums) {\n        iter|\n    }\n}'],
    ['test', 'import java.util.List;\n\nclass S {\n    test|\n}'],
  ])('undoes %s on its own, back to the typed abbreviation', (key, source) => {
    const harness = javaTemplateHarness(source.replace(`${key}|`, '|'))
    for (const letter of key) harness.view.dispatch({ ...harness.state().replaceSelection(letter), userEvent: 'input.type' })
    const typed = harness.state().doc.toString()
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const field = harness.state().selection.main
    harness.view.dispatch({ ...harness.state().replaceSelection('x'), userEvent: 'input.type' })
    expect(harness.state().doc.toString()).not.toBe(typed)
    const expanded = applyUndo(harness.state()).state
    expect(expanded.selection.main).toEqual(field)
    expect(applyUndo(expanded).state.doc.toString()).toBe(typed)
  })

  it('expands at every cursor that follows the abbreviation', () => {
    const source = 'class S {\n    void f(int n) {\n        soutv\n        soutv\n        other\n    }\n}'
    const ends = [source.indexOf('soutv') + 5, source.lastIndexOf('soutv') + 5]
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      extensions: [java(), EditorState.allowMultipleSelections.of(true)],
      selection: EditorSelection.create(ends.map((end) => EditorSelection.cursor(end)), 1),
    }))
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source.replaceAll('soutv', 'System.out.println("n = " + n);'))
  })

  it.each([
    ['call(a|);', 'call(a)|;'],
    ['call("a|");', 'call("a"|);'],
    ["char c = 'a|';", "char c = 'a'|;"],
    ['int x = nums[0|];', 'int x = nums[0]|;'],
    ['int[] x = {1, 2|};', 'int[] x = {1, 2}|;'],
    ['List<String|> x;', 'List<String>| x;'],
    ['call(|);', 'call()|;'],
    ['String t = """\n            a|""";', 'String t = """\n            a"""|;'],
  ])('leaves the bracket or literal that ends at the cursor in %j', (before, after) => {
    const harness = javaTemplateHarness(`class S {\n    void f() {\n        ${before}\n    }\n}`)
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const head = harness.state().selection.main.head
    const source = harness.state().doc.toString()
    expect(`${source.slice(0, head)}|${source.slice(head)}`).toBe(`class S {\n    void f() {\n        ${after}\n    }\n}`)
  })

  it.each([
    'call(a| );', 'call(|"a");', 'call("(|)");', 'if (a |> b) {}', '|}', '// call(a|)', 'call(a)|;',
  ])('leaves Tab to the indentation in %j', (code) => {
    const harness = javaTemplateHarness(`class S {\n    void f() {\n        ${code}\n    }\n}`)
    const before = harness.state()
    expect(expandJavaTemplateOnTab(harness.view)).toBe(false)
    expect(harness.state()).toBe(before)
  })

  it('expands a postfix template', () => {
    const harness = javaTemplateHarness('class S {\n    void f(int[] nums) {\n        nums.for|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('        for (int num : nums) {')
  })

  it('goes on to the next field with the Tab after the one that accepted a completion', () => {
    const harness = javaTemplateHarness('class S {\n    void f(int[] nums) {\n        iter|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const accept = (insert: string) => acceptCompletionMock.mockImplementationOnce((view: EditorView) => {
      view.dispatch(view.state.replaceSelection(insert))
      return true
    })
    accept('items')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const { head } = harness.state().selection.main
    expect(harness.state().sliceDoc(head - 'items'.length, head + 1)).toBe('items)')

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const { main } = harness.state().selection
    expect(harness.state().sliceDoc(main.from, main.to)).toBe('var')
    expect(harness.state().doc.toString()).toContain(' : items) {')
  })

  it.each([
    ['fori', 'Enter', 'parent', '.length', 'for (int i = 0; i < parent.length; i++) {'],
    ['fori', 'Tab', 'parent', '.length', 'for (int i = 0; i < parent.length; i++) {'],
    ['iter', 'Enter', 's', '.toCharArray()', 'for (char c : s.toCharArray()) {'],
    ['iter', 'Tab', 's', '.toCharArray()', 'for (char c : s.toCharArray()) {'],
  ])('lets a variable accepted in the field of %s with %s go on as an expression', (key, accepts, variable, rest, header) => {
    const harness = javaTemplateHarness(`class S {\n    void f(int[] nums, int[] parent, String s) {\n        ${key}|\n    }\n}`)
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    acceptCompletionMock.mockImplementationOnce((view: EditorView) => {
      view.dispatch(view.state.replaceSelection(variable))
      return true
    })
    const accept = accepts === 'Enter' ? finishJavaTemplate : expandJavaTemplateOnTab
    expect(accept(harness.view)).toBe(true)
    harness.view.dispatch(harness.state().replaceSelection(rest))
    expect(harness.state().doc.toString()).toContain(`        ${header}\n            \n        }`)

    expect(finishJavaTemplate(harness.view)).toBe(true)
    harness.view.dispatch(harness.state().replaceSelection('x();'))
    expect(harness.state().doc.toString()).toContain(`        ${header}\n            x();\n        }`)
  })

  it.each([
    ['fori', 'for (int i = 0; i < nums.length; i++) {'],
    ['iter', 'for (int num : nums) {'],
  ])('leaves a complete loop and an indented body after %s and a second Enter', (key, header) => {
    const harness = javaTemplateHarness(`class S {\n    void f(int[] nums) {\n        ${key}|\n    }\n}`)
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(finishJavaTemplate(harness.view)).toBe(true)
    const { main } = harness.state().selection
    expect(main.empty).toBe(true)
    expect(harness.state().sliceDoc(0, main.head)).toBe(`class S {\n    void f(int[] nums) {\n        ${header}\n            `)
  })

  it('goes back from the limit of an index loop to its index', () => {
    const harness = javaTemplateHarness('class S {\n    void f(int[] nums) {\n        fori|\n    }\n}')
    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    expect(prevSnippetField(harness.view)).toBe(true)
    harness.view.dispatch(harness.state().replaceSelection('k'))
    expect(harness.state().doc.toString()).toContain('for (int k = 0; k < nums.length; k++) {')
  })

  it('moves to the next snippet field before trying another expansion', () => {
    const source = `class S {
    void f(int[] nums) {
        soutv
    }
}`
    const cursor = source.indexOf('soutv') + 'soutv'.length
    const harness = mutableEditorView(
      templateState(source).update({ selection: { anchor: cursor } }).state,
    )

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const expanded = harness.state()
    expect(expanded.doc.toString()).toContain('System.out.println("nums = " + nums);')
    expect(expanded.selection.ranges).toHaveLength(2)

    expect(expandJavaTemplateOnTab(harness.view)).toBe(true)
    const moved = harness.state()
    expect(moved.doc.toString()).toBe(expanded.doc.toString())
    expect(moved.selection.ranges).toHaveLength(1)
    expect(moved.selection.main.empty).toBe(true)
  })

  it('returns false so ordinary Tab handling can continue', () => {
    const source = `class S {
    void f() {
        value
    }
}`
    const cursor = source.indexOf('value') + 'value'.length
    const harness = mutableEditorView(
      javaState(source).update({ selection: { anchor: cursor } }).state,
    )

    expect(expandJavaTemplateOnTab(harness.view)).toBe(false)
    expect(harness.state().doc.toString()).toBe(source)
  })
})

describe('Linked template fields and snippet completions', () => {
  it('applies a method completion at every linked print-template cursor', () => {
    const source = `class S {
    void f(int[] union) {
        serrv
    }
}`
    const cursor = source.indexOf('serrv') + 'serrv'.length
    let state = EditorState.create({
      doc: source,
      extensions: [java(), EditorState.allowMultipleSelections.of(true)],
      selection: { anchor: cursor },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec | import('@codemirror/state').Transaction) => {
        state = 'startState' in spec ? spec.state : state.update(spec).state
      },
    } as unknown as EditorView

    expect(expandJavaTemplateOnTab(view)).toBe(true)
    expect(state.selection.ranges).toHaveLength(2)
    // Completion works at the main cursor, and has nothing to say in the printed text.
    expect(state.sliceDoc(state.selection.main.from - 2, state.selection.main.from)).toBe('+ ')
    view.dispatch(state.replaceSelection('Arrays.toStrin'))
    const main = state.selection.main
    const from = main.from - 'toStrin'.length
    linkedSnippet('toString(${array})')(view, null, from, main.to)

    expect(state.doc.toString()).toContain(
      'System.err.println("Arrays.toString(array) = " + Arrays.toString(array));',
    )
    expect(state.selection.ranges.map((range) => state.sliceDoc(range.from, range.to))).toEqual(['array', 'array'])
    view.dispatch(state.replaceSelection('union'))
    expect(state.doc.toString()).toContain(
      'System.err.println("Arrays.toString(union) = " + Arrays.toString(union));',
    )
  })
})
