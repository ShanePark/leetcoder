import { undo } from '@codemirror/commands'
import { Transaction, type EditorState, type TransactionSpec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProblemFileEntry } from '../../../src/backend'
import { DocumentController, type DocumentControllerState } from '../../../src/app/document-controller'
import { JavaEditor } from '../../../src/editor'
import { extractJavaMethod, introduceJavaVariable } from '../../../src/editor/editing'
import { renameJavaSymbol } from '../../../src/editor/rename'
import { platformShortcutBindings } from '../../../src/shortcuts'

// The real editor and document lifecycle, without browser layout.
vi.mock('@codemirror/view', async (importOriginal) => {
  const original = await importOriginal<typeof import('@codemirror/view')>()
  const { create } = original.ViewUpdate as unknown as {
    create: (view: unknown, state: EditorState, transactions: readonly Transaction[]) => unknown
  }
  class LayoutFreeEditorView {
    state: EditorState
    constructor(options: { state: EditorState }) { this.state = options.state }
    dispatch = (...input: Array<TransactionSpec | readonly Transaction[]>) => {
      const transactions = Array.isArray(input[0])
        ? input[0] as readonly Transaction[]
        : input[0] instanceof Transaction ? [input[0]] : [this.state.update(...input as TransactionSpec[])]
      const { state } = transactions.at(-1)!
      const update = create(this, state, transactions)
      this.state = state
      for (const listener of state.facet(original.EditorView.updateListener)) listener(update as never)
    }
    focus() {}
  }
  Object.setPrototypeOf(LayoutFreeEditorView, original.EditorView)
  return { ...original, EditorView: LayoutFreeEditorView }
})

const FILE: ProblemFileEntry = { path: 'src/main/java/easy/Q1A.java', name: 'Q1A.java', packageSegment: 'easy' }
const SOURCE = `import java.util.List;

class Q1A {
    int total;
    int f(int value) { return value * total; }
}
`

interface Session {
  view: EditorView
  editor: JavaEditor
  controller: DocumentController
}

let session: Session
let state: DocumentControllerState
let saved: string[]
let disk: string

beforeEach(async () => {
  vi.useFakeTimers()
  saved = []
  disk = SOURCE
  state = {
    repoPath: '/repo',
    projectValid: true,
    files: [FILE],
    openTabs: [],
    activeTabId: null,
    selectedPath: null,
    selectedSource: '',
    savedSource: '',
    selectedFqcn: null,
    dirty: false,
    saveError: null,
    testRun: null,
    busy: false,
  }
  let controller: DocumentController | null = null
  const editor = new JavaEditor({ ownerDocument: { body: {} } } as HTMLElement, {
    onChange: (source) => controller?.onEditorChange(source),
    onRenameEnd: () => controller?.scheduleAutosave(),
  })
  const ignore = (): void => undefined
  controller = new DocumentController({
    state,
    backend: {
      readProblemFile: async () => disk,
      saveProblemFile: async (_repoPath, _path, source) => {
        saved.push(source)
        disk = source
      },
    },
    editor,
    getRepositoryGeneration: () => 0,
    resetTestState: ignore,
    renderAll: ignore,
    renderFileHeading: ignore,
    renderFileTabs: ignore,
    updateFileTabState: ignore,
    updateFileExplorerState: ignore,
    updateEditorVisibility: ignore,
    renderResult: ignore,
    setExpandedGroup: ignore,
    scheduleLiveDiagnostics: ignore,
    markGitStale: ignore,
    setSavedSource: ignore,
    setMessage: ignore,
  })
  await controller.openFile(FILE)
  session = { view: editor.view, editor, controller }
})

afterEach(() => {
  session.controller.dispose()
  vi.useRealTimers()
})

const autosave = (): Promise<unknown> => vi.advanceTimersByTimeAsync(5000)

function rename(): Session {
  session.view.dispatch({ selection: { anchor: SOURCE.indexOf('value') } })
  renameJavaSymbol(session.view)
  expect(session.editor.isRenaming()).toBe(true)
  return session
}

type Step = (current: Session) => void
const type = (text: string): Step => ({ view }) => {
  for (const character of text) view.dispatch(view.state.replaceSelection(character), { userEvent: 'input.type' })
}
const erase: Step = ({ view }) => {
  const { main } = view.state.selection
  view.dispatch({ changes: { from: main.empty ? main.from - 1 : main.from, to: main.to }, userEvent: 'delete.backward' })
}
const shorten: Step = (current) => {
  current.view.dispatch({ selection: { anchor: current.view.state.selection.main.to } })
  erase(current)
}
const press = (key: string): Step => ({ view }) => {
  expect(view.state.facet(keymap).flat().some((binding) => binding.key === key && binding.run?.(view))).toBe(true)
}
const clickElsewhere: Step = ({ view }) => view.dispatch({ selection: { anchor: 0 } })
const finish: Step = ({ editor }) => editor.finishRename()
const undoOnce: Step = ({ view }) => { undo(view) }
const removeImport: Step = ({ view }) => {
  view.dispatch({ changes: { from: 0, to: SOURCE.indexOf('class') }, userEvent: 'delete.import' })
}
const writeElsewhere: Step = ({ view }) => {
  view.dispatch({ changes: { from: view.state.doc.length, insert: '// end\n' }, userEvent: 'input' })
}
const loadAgain: Step = ({ editor }) => editor.reloadExternalValue(editor.getValue().replace('* total', '+ total'))

const named = (name: string): string => SOURCE.replaceAll('value', name)

describe('autosave after a rename', () => {
  it.each<[string, Step[], string]>([
    ['Enter', [type('sum'), press('Enter')], named('sum')],
    ['Enter on a shortened name', [shorten, press('Enter')], named('valu')],
    ['Enter with a qualifier', [type('total'), press('Enter')], named('total').replace('* total', '* this.total')],
    ['Enter with nothing typed', [press('Enter')], SOURCE],
    ['Enter on the old name typed again', [type('value'), press('Enter')], SOURCE],
    ['Enter after an import was removed', [removeImport, press('Enter')], SOURCE.slice(SOURCE.indexOf('class'))],
    ['Tab', [type('sum'), press('Tab')], named('sum')],
    ['Escape', [type('sum'), press('Escape')], SOURCE],
    ['Escape with nothing typed', [press('Escape')], SOURCE],
    ['Escape on a shortened name', [shorten, press('Escape')], SOURCE],
    ['a click elsewhere', [type('sum'), clickElsewhere], named('sum')],
    ['a click elsewhere on a shortened name', [shorten, clickElsewhere], named('valu')],
    ['a click elsewhere without a name', [erase, clickElsewhere], SOURCE],
    ['an edit elsewhere', [type('sum'), writeElsewhere], `${named('sum')}// end\n`],
    ['an undo that empties it', [type('s'), undoOnce, press('Enter')], SOURCE],
    ['an undo and a click elsewhere', [type('s'), undoOnce, clickElsewhere], SOURCE],
    ['another version from disk', [type('sum'), loadAgain], named('sum').replace('* total', '+ total')],
    ['a request to finish it', [shorten, finish], named('valu')],
  ])('saves the text exactly when it changed: %s', async (_end, steps, expected) => {
    const current = rename()
    const last = steps.at(-1)!
    for (const step of steps.slice(0, -1)) step(current)
    await autosave()
    expect(saved).toEqual([])
    expect(current.editor.isRenaming()).toBe(true)

    last(current)
    expect(current.editor.isRenaming()).toBe(false)
    expect(current.editor.getValue()).toBe(expected)
    expect(state.selectedSource).toBe(expected)
    await autosave()
    expect(saved).toEqual(expected === SOURCE ? [] : [expected])
    expect(state.dirty).toBe(false)
  })

  it('saves an edit from before the rename while the name is typed, and the name afterwards', async () => {
    session.view.dispatch({ changes: { from: SOURCE.length, insert: '// end\n' }, userEvent: 'input' })
    type('sum')(rename())
    await autosave()
    expect(saved).toEqual([`${SOURCE}// end\n`])
    press('Enter')(session)
    await autosave()
    expect(saved).toEqual([`${SOURCE}// end\n`, `${named('sum')}// end\n`])
  })

  it.each<[string, (view: EditorView) => void, string]>([
    ['introduced variable', (view) => {
      const from = SOURCE.indexOf('value * total')
      view.dispatch({ selection: { anchor: from, head: from + 'value * total'.length } })
      introduceJavaVariable(view)
    }, 'int '],
    ['extracted method', (view) => {
      const from = SOURCE.indexOf('value * total')
      view.dispatch({ selection: { anchor: from, head: from + 'value * total'.length } })
      extractJavaMethod(view)
    }, 'private int '],
  ])('saves an %s with its suggested name, and again with the typed one', async (_what, introduce, before) => {
    introduce(session.view)
    expect(session.editor.isRenaming()).toBe(true)
    const suggested = session.editor.getValue()
    type('sum')(session)
    await autosave()
    expect(saved).toEqual([suggested])
    press('Enter')(session)
    await autosave()
    expect(saved).toHaveLength(2)
    expect(saved[1]).toBe(session.editor.getValue())
    expect(saved[1]).toContain(`${before}sum`)
  })

  it.each<[string, Step, string | null]>([
    ['sum', type('sum'), named('sum')],
    ['no name', erase, null],
  ])('writes one finished text when it is saved with %s', async (_what, step, expected) => {
    step(rename())
    expect(await session.controller.saveCurrentFile()).toBe(true)
    expect(session.editor.isRenaming()).toBe(false)
    await autosave()
    expect(saved).toEqual(expected === null ? [] : [expected])
    expect(state).toMatchObject({ dirty: false, selectedSource: expected ?? SOURCE })
  })

  it('keeps the name when the file changes on disk meanwhile', async () => {
    type('sum')(rename())
    disk = `${SOURCE}// elsewhere\n`
    await session.controller.reloadOpenFileFromDisk(FILE.path)
    expect(session.editor.isRenaming()).toBe(true)
    expect(session.editor.getValue()).toBe(named('sum'))
  })
})

describe('running the test whose name is typed', () => {
  it.each<[string, Step, string]>([
    ['the new name', type('sums'), 'sums'],
    ['the old name when there is no new one', erase, 'adds'],
  ])('uses %s', (_what, step, expected) => {
    const run = vi.fn()
    const editor = new JavaEditor({ ownerDocument: { body: {} } } as HTMLElement, { onRunTestAtCursor: run })
    const source = 'class Q1A {\n    @Test\n    void adds() { }\n}\n'
    editor.setValue(source)
    const { view } = editor
    view.dispatch({ selection: { anchor: source.indexOf('adds') } })
    renameJavaSymbol(view)
    step({ ...session, view, editor })
    press(platformShortcutBindings('run-test-at-cursor', false)[0])({ ...session, view, editor })
    expect(run).toHaveBeenCalledWith(expected)
    expect(editor.getValue()).toBe(source.replace('adds', expected))
  })
})
