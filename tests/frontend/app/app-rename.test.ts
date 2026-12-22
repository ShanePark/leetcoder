import { EditorState } from '@codemirror/state'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { testMocks } from './lifecycle-mocks'
import { createBackend, installDom, startApp, type DomHarness } from './lifecycle-harness'

let dom: DomHarness

beforeEach(() => {
  dom = installDom()
})

afterEach(() => {
  dom.restore()
})

it('shows a refused refactoring as a hint that goes away', async () => {
  const app = await startApp(dom, createBackend().backend)
  try {
    testMocks.editorInstances.at(-1)!.refuseRefactoring('Place the cursor on a name to rename it.')
    expect(testMocks.toasts.at(-1)).toMatchObject({
      message: 'Place the cursor on a name to rename it.',
      tone: 'info',
    })
  } finally {
    await app.destroy()
  }
})

it('takes the cursor back to its line and column in a file that was loaded again', async () => {
  const app = await startApp(dom, createBackend().backend)
  try {
    const editor = testMocks.editorInstances.at(-1)!
    const doc = 'package easy;\n\npublic class Q1TwoSum {}\n'
    const view = (app as unknown as { editor: { view: { state: EditorState } } }).editor.view
    view.state = EditorState.create({ doc, selection: { anchor: doc.indexOf('TwoSum') } })
    const restoreCursor = testMocks.fileOperationsHooks.at(-1)!.keepCursor()
    view.state = EditorState.create({ doc })
    restoreCursor()
    expect(editor.revealedLocations).toEqual([{ line: 3, column: 'public class Q1'.length + 1 }])
  } finally {
    await app.destroy()
  }
})
