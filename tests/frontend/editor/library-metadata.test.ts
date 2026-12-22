import { autocompletion, completionStatus, startCompletion, CompletionContext } from '@codemirror/autocomplete'
import { java } from '../../../src/java-language'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import {
  javaAutoImports,
  JavaEditor,
} from '../../../src/editor'
import {
  javaCompletionSource,
  psLibraryAvailable,
  psLibraryExtension,
  readPsLibraryMetadata,
} from '../../../src/completions'
import type { PsLibraryMetadata } from '../../../src/completions'
import { javaTypeLookup } from '../../../src/editor/type-model'
import { shownLabel } from '../completions/helpers'

const source = 'import io.github.shanepark.Ps;\nclass Solution { void test() { Ps.| } }'

const psV1: PsLibraryMetadata = {
  fingerprint: 'ps-v1',
  methods: [{ name: 'oldMethod', returnType: 'java.lang.String', parameters: [] }],
}

const psV2: PsLibraryMetadata = {
  fingerprint: 'ps-v2',
  methods: [
    { name: 'newMethod', returnType: 'java.lang.String', parameters: [] },
    { name: 'newMethod', returnType: 'java.lang.String', parameters: [{ name: null, typeName: 'int' }] },
  ],
}

function harness(sourceText = source) {
  const marker = sourceText.indexOf('|')
  const cursor = marker < 0 ? sourceText.length : marker
  const doc = marker < 0 ? sourceText : `${sourceText.slice(0, marker)}${sourceText.slice(marker + 1)}`
  // The class path answers with the version that the project has at the time.
  const lookup = javaTypeLookup(async (typeNames) => {
    const metadata = readPsLibraryMetadata(state)
    return {
      fingerprint: metadata?.fingerprint ?? '',
      types: typeNames.map((typeName) => typeName === 'io.github.shanepark.Ps' && metadata
        ? { typeName, available: true, fields: [], methods: metadata.methods.map((method) => ({ ...method, isStatic: true })) }
        : { typeName, available: false, fields: [], methods: [] }),
    }
  })
  let state = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [
      java(),
      psLibraryExtension,
      javaAutoImports,
      lookup,
      autocompletion({ override: [javaCompletionSource], activateOnTyping: true }),
    ],
  })
  const view = {
    get state() { return state },
    dispatch(spec: TransactionSpec) {
      const startState = state
      const transaction = state.update(spec)
      state = transaction.state
      const { docChanged } = transaction
      plugin.update?.({ view, startState, state, transactions: [transaction], docChanged } as unknown as ViewUpdate)
    },
  } as unknown as EditorView
  const definition = (lookup as unknown[]).find((part) => part instanceof ViewPlugin) as unknown as { create: (view: EditorView) => PluginValue }
  const plugin = definition.create(view)
  closers.push(() => plugin.destroy?.())
  const editor = { view } as JavaEditor
  const setMetadata = (metadata: PsLibraryMetadata | null) => JavaEditor.prototype.setPsLibraryMetadata.call(editor, metadata)
  const labels = async () => (await javaCompletionSource(new CompletionContext(state, cursor, false, view)))?.options.map(shownLabel) ?? []
  return { view, state: () => state, setMetadata, labels }
}

const closers: (() => void)[] = []
afterEach(() => { for (const close of closers.splice(0)) close() })

describe('Ps library metadata in the editor', () => {
  it('starts completion when library metadata arrives at an inactive Ps receiver', async () => {
    const editor = harness()
    expect(completionStatus(editor.state())).toBeNull()

    editor.setMetadata(psV2)

    expect(completionStatus(editor.state())).toBe('pending')
    expect(await editor.labels()).toEqual(expect.arrayContaining(['newMethod()', 'newMethod(int)']))
  })

  it('does not start completion for Ps text inside comments or literals', () => {
    const sources = [
      'class Solution { void test() { // Ps.|\n } }',
      'class Solution { String value = "Ps.|"; }',
    ]

    for (const sourceText of sources) {
      const editor = harness(sourceText)
      expect(completionStatus(editor.state())).toBeNull()

      editor.setMetadata(psV2)

      expect(completionStatus(editor.state())).toBeNull()
    }
  })

  it('refreshes pending completions when the project resolves a new library version', async () => {
    const editor = harness()
    expect(startCompletion(editor.view)).toBe(true)
    expect(completionStatus(editor.state())).toBe('pending')

    editor.setMetadata(psV1)
    expect(psLibraryAvailable(editor.state())).toBe(true)
    expect(completionStatus(editor.state())).toBe('pending')
    expect(await editor.labels()).toContain('oldMethod()')

    editor.setMetadata(psV2)
    expect(readPsLibraryMetadata(editor.state())?.fingerprint).toBe('ps-v2')
    expect(completionStatus(editor.state())).toBe('pending')
    expect(await editor.labels()).toEqual(expect.arrayContaining(['newMethod()', 'newMethod(int)']))
    expect(await editor.labels()).not.toContain('oldMethod()')
  })

  it('keeps metadata and a pending request when the fingerprint is unchanged, then clears cleanly', async () => {
    const editor = harness()
    editor.setMetadata(psV2)
    expect(startCompletion(editor.view)).toBe(true)
    expect(completionStatus(editor.state())).toBe('pending')

    const sameVersionDifferentPayload: PsLibraryMetadata = {
      fingerprint: 'ps-v2',
      methods: [{ name: 'incorrectReplacement', returnType: 'void', parameters: [] }],
    }
    editor.setMetadata(sameVersionDifferentPayload)
    expect(readPsLibraryMetadata(editor.state())).toBe(psV2)
    expect(completionStatus(editor.state())).toBe('pending')
    expect(await editor.labels()).toContain('newMethod()')
    expect(await editor.labels()).not.toContain('incorrectReplacement()')

    editor.setMetadata(null)
    expect(psLibraryAvailable(editor.state())).toBe(false)
    expect(await editor.labels()).toEqual([])
    expect(completionStatus(editor.state())).toBe('pending')

    editor.setMetadata(null)
    expect(readPsLibraryMetadata(editor.state())).toBeNull()
    expect(await editor.labels()).toEqual([])
  })

  it('does not auto-import Ps after its project metadata has been cleared', () => {
    const sourceText = 'class Solution { Object value = ; }'
    const editor = harness(sourceText)
    editor.setMetadata(psV1)
    editor.setMetadata(null)
    const at = editor.state().doc.toString().indexOf(';')

    editor.view.dispatch({
      changes: { from: at, insert: ' Ps.oldMethod()' },
      userEvent: 'input.type',
    })

    expect(editor.state().doc.toString()).toContain('Ps.oldMethod()')
    expect(editor.state().doc.toString()).not.toContain('import io.github.shanepark.Ps;')
  })
})
