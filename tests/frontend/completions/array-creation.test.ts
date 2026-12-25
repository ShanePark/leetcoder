import type { Completion } from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'

import { applyCompletionState, complete, shownLabel } from './helpers'

function method(body: string, otherMethod = ''): string {
  return `class S { int[][] f(int[][] grid, Queue<int[]> queue, String s) { ${body} } ${otherMethod} }`
}

/** The array forms among the options, the first one first. */
function arrayForms(body: string, otherMethod: string): string[] {
  return [...complete(method(body, otherMethod), true)?.options ?? []]
    .sort((left, right) => (right.boost ?? 0) - (left.boost ?? 0))
    .map(shownLabel).filter((label) => label.includes('[]'))
}

/** What the popup lists first; it puts a name that is typed in full before longer ones, whatever their boost. */
function firstOption(body: string): string {
  const typed = /\w*(?=\|)/.exec(body)![0]
  const score = ({ label, boost = 0 }: Completion): number => boost - (label === typed ? 0 : 100)
  return shownLabel(complete(method(body), true)!.options
    .filter(({ label }) => label.startsWith(typed))
    .reduce((first, option) => score(option) > score(first) ? option : first))
}

/** The code from `new` to the end of the statement, with the cursor as `|`. */
function accepted(body: string, label: string): string {
  const { doc, selection }: EditorState = applyCompletionState(method(body), label)
  const text = `${doc.sliceString(0, selection.main.head)}|${doc.sliceString(selection.main.head)}`
  return /new [^;]*;/.exec(text)![0]
}

describe('array creation after new', () => {
  it.each([
    ['int[] a = new |;', ['int[]', 'int[]{…}']],
    ['grid = new i|;', ['int[][]', 'int[][]{…}']],
    ['List<Integer>[] a = new |;', ['List[]', 'List[]{…}']],
    ['queue.offer(new |);', ['int[]{…}', 'int[]']],
    ['f(new i|);', ['int[][]{…}', 'int[][]']],
    ['g(grid, new |, s);', ['int[]{…}', 'int[]'], 'void g(int[][] a, int[] b, String c) { }'],
    ['return new |;', ['int[][]{…}', 'int[][]']],
    ['String[][] a = {new |};', ['String[]{…}', 'String[]']],
  ])('offers the form with values first where no variable gets the array: %s', (body, expected, other = '') => {
    expect(arrayForms(body, other)).toEqual(expected)
  })

  it.each([
    ['queue.offer(new |);', 'int[]{…}', 'new int[]{|});'],
    ['return new in|;', 'int[][]{…}', 'new int[][]{|};'],
    ['Deque<String>[] a = new |;', 'Deque[]{…}', 'new Deque[]{|};'],
  ])('puts the cursor where the values go: %s', (body, label, expected) => {
    expect(accepted(body, label)).toBe(expected)
  })

  it.each([
    ['return new int|;', 'int[][]{…}'],
    ['int[] a = new int|;', 'int[]'],
    ['String[] a = new String|;', 'String[]'],
    ['S[] a = new S|;', 'S[]'],
    ['String a = new String|;', 'String'],
  ])('comes before its element type when that is typed in full: %s', (body, expected) => {
    expect(firstOption(body)).toBe(expected)
  })

  it('imports the element type of the form with values', () => {
    expect(applyCompletionState(method('Deque<String>[] a = new |;'), 'Deque[]{…}').doc.toString())
      .toMatch(/^import java\.util\.Deque;/)
  })

  it.each([
    ['int[] a = new |;', 'int[]', 'new int[|];'],
    ['int[][] a = new |;', 'int[][]', 'new int[|];'],
    ['long[][][] a = new lo|;', 'long[][][]', 'new long[|];'],
    ['List<Integer>[] a = new |;', 'List[]', 'new List[|];'],
  ])('leaves the brackets behind the first size to be typed: %s', (body, label, expected) => {
    expect(accepted(body, label)).toBe(expected)
  })
})
