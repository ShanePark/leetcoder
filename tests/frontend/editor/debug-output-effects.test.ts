import { expect, it } from 'vitest'
import { removeJavaDebugOutput } from '../../../src/editor/debug-output'
import { javaState, mutableEditorView } from './helpers'

const print = (value: string): string => `        System.out.println(${value});\n`
const source = (prints: string): string => `class Solution {
    int f(int n) {
        Runtime runtime = Runtime.getRuntime();
${prints}        return n;
    }
}
`

function deleteAll(prints: string): string {
  const editor = mutableEditorView(javaState(source(prints)))
  removeJavaDebugOutput(editor.view)
  return editor.state().doc.toString()
}

it.each([
  'Thread.currentThread().getName()',
  '"thread " + Thread.currentThread().getId()',
  'Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()',
  'runtime.maxMemory() + runtime.availableProcessors()',
])('Delete all removes a print of %s, which changes nothing', (value) => {
  expect(deleteAll(print(value))).toBe(source(''))
})

it.each(['Thread.interrupted()', 'Runtime.getRuntime().exec("ls")'])('Delete all keeps a print of %s', (value) => {
  expect(deleteAll(print(value))).toBe(source(print(value)))
})
