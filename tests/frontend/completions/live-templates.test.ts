import { describe, expect, it } from 'vitest'

import { expandPrintTemplate } from './helpers'

/** The header of the loop that `fori` inserts at the marker. */
function indexLoop(body: string, parameters = 'int[][] grid, String s'): string {
  const { source } = expandPrintTemplate(`class S { static final int SIZE = 26; void f(${parameters}) { ${body} } }`)
  return /for \(int (\w+) = 0; \1 < (.*); \1\+\+\) \{\n/.exec(source)?.[2] ?? source
}

describe('the limit of an index loop', () => {
  it.each([
    ['int count = 0; fori|', 'grid.length'],
    ['int n = s.length(); int cnt = 0; fori|', 'n'],
    ['int size = -1, len = s.length(); fori|', 'len'],
    ['int n = Integer.parseInt(s); fori|', 'n'],
  ])('is not a variable that starts at a number: %s', (body, limit) => {
    expect(indexLoop(body)).toBe(limit)
  })

  it('is a variable that starts at a size, whatever it is called', () => {
    expect(indexLoop('int total = s.length(); fori|')).toBe('total')
  })

  it('may be a constant', () => {
    expect(indexLoop('fori|', '')).toBe('SIZE')
  })

  it.each([
    ['int m = grid.length, n = grid[0].length; fori|', 'm'],
    ['int m = grid.length, n = grid[0].length; for (int i = 0; i < m; i++) { fori| }', 'n'],
    ['int height = grid.length; int width = grid[0].length; fori|', 'height'],
    ['int height = grid.length; int width = grid[0].length; for (int i = 0; i < height; i++) { fori| }', 'width'],
    ['int len = s.length(); int total = grid.length; fori|', 'len'],
  ])('is the first declared of several sizes that no loop around runs up to: %s', (body, limit) => {
    expect(indexLoop(body)).toBe(limit)
  })

  it('is a size of the innermost block before one from further out', () => {
    expect(indexLoop('int m = grid.length, n = grid[0].length; while (!queue.isEmpty()) { int size = queue.size(); fori| }')).toBe('size')
  })
})
