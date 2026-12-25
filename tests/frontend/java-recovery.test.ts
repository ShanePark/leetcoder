import type { SyntaxNode } from '@lezer/common'
import { describe, expect, it } from 'vitest'

import { javaLanguage } from '../../src/java-language'
import { readJavaSyntax, type JavaSyntax } from '../../src/java-recovery'
import { statementEnd } from '../../src/java-refactor/syntax'

const AFTER = `for (int i = 0; i < nums.length; i++) {
            sum += nums[i];
        }
        total = sum;
        return sum;
    }

    int next(int a) {
        return a + 1;
    }
}
`

function withLines(lines: string): string {
  return `class Q {
    int total;

    int run(int[] nums, int k) {
        int sum = 0;
${lines.split('\n').map((line) => (line ? `        ${line}` : '')).join('\n')}
        ${AFTER}`
}

/** Every node of `AFTER`, with its place counted from there. */
function behind(syntax: JavaSyntax): string[] {
  const start = syntax.source.length - AFTER.length
  const nodes: string[] = []
  syntax.tree.iterate({ enter: ({ name, from, to }) => { if (from >= start) nodes.push(`${name} ${from - start} ${to - start}`) } })
  return nodes
}

const SOUND = behind(readJavaSyntax(withLines('sum++;')))

function nodeAt(syntax: JavaSyntax, text: string, name: string): SyntaxNode {
  let node: SyntaxNode | null = syntax.tree.resolveInner(syntax.source.indexOf(text), 1)
  while (node && node.name !== name) node = node.parent
  return node!
}

const UNFINISHED = [
  'int x =', 'sum +=', 'int x = sum +', 'String t = "ab', "char c = 'a", 'if (sum > ', 'if (sum > 0) sum =', 'help(1, ', 'help(1, next(2', 'list.add(', 'list.', 'int[] a = {1, ',
  'int[][] a = {{1, 2}, {', 'int z = k > 1 ? ', 'int z = k > 1 ? 1 :', 'for (int i = 0; ', 'for (int i = 0; i < k; ', 'for (int i', 'for (int x : ', 'while (k', 'switch (k',
  'return sum +', 'throw new', 'x[', 'new int[', 'List<String', 'Map<String, List<Integer>> m = new', 'int z = (int) ', 'foo(a -> ', 'foo((a, b) ->', 'a instanceof', 'int w = 3, ',
  'help(1, // note', 'int x = /* c */',
  // With the brackets and quotes that the editor closes.
  'if (sum > )', 'help(1, )', 'list.add()', 'int[] a = {1, }', 'for (int i = 0; )', 'String t = ""', 'x[] =', 'foo(a -> )', 'foo(a -> {})', 'int x = foo(1, ) + ',
]

describe('code around a statement that is still being written', () => {
  it.each(UNFINISHED)('reads the code behind `%s` as it stands', (line) => {
    const source = withLines(line)
    const syntax = readJavaSyntax(source)

    expect(syntax.source).toHaveLength(source.length)
    expect(syntax.source.endsWith(AFTER)).toBe(true)
    expect(behind(syntax)).toEqual(SOUND)
    expect(syntax.isCertain(nodeAt(syntax, 'total = sum', 'ExpressionStatement'))).toBe(true)
  })

  it.each([
    ['at the end of a block', 'if (k > 1) {\n    sum +=\n}'],
    ['above an `else`', 'if (k > 1)\n    sum +=\nelse\n    sum--;'],
    ['above a declaration', 'int x =\nint y = 3;'],
    ['twice', 'help(1, \nif (sum >\nk++;\nint x ='],
    ['behind an empty line', 'help(1, \n\nk++;'],
    ['in the code of a lambda', 'list.forEach(x -> {\n    help(1, \n    k++;\n});'],
    ['above a comment', 'help(1, \n// note\nk++;'],
  ])('reads the code behind one %s', (_place, lines) => {
    const syntax = readJavaSyntax(withLines(lines))

    expect(syntax.errors).toEqual([])
    expect(behind(syntax)).toEqual(SOUND)
  })

  it('reads the members behind an unfinished one', () => {
    const source = 'class Q {\n    int total =\n    int help(int a, \n\n    int next(int a) {\n        return a;\n    }\n}\n'
    const syntax = readJavaSyntax(source)

    expect(nodeAt(syntax, 'return a', 'MethodDeclaration').from).toBe(source.indexOf('int next'))
    expect(syntax.isCertain(nodeAt(syntax, 'return a', 'ReturnStatement'))).toBe(true)
  })

  it('keeps the names of the unfinished code, and tells where it is', () => {
    const source = withLines('help(k, nums.')
    const syntax = readJavaSyntax(source)
    const from = source.indexOf('help(k')

    expect(syntax.source.slice(from, from + 15).trimEnd()).toBe('help(k, nums);')
    expect(syntax.unfinished).toEqual([{ from, to: from + 'help(k, nums.'.length }])
    expect(syntax.errorAt(nodeAt(syntax, 'help(k', 'ExpressionStatement'))).toEqual({ at: from + 'help(k, nums'.length, isKnown: true })
  })
})

describe('code that needs no completion', () => {
  it.each([
    ['sound code', 'sum++;'],
    ['a line that the next one continues', 'int x =\n    sum;'],
    ['arguments over several lines', 'help(1,\n    2);'],
    ['a class literal', 'help(int.class);'],
  ])('leaves %s alone', (_name, lines) => {
    const source = withLines(lines)
    const tree = javaLanguage.parser.parse(source)
    const syntax = readJavaSyntax(source, tree)

    expect(syntax.tree).toBe(tree)
    expect(syntax.source).toBe(source)
    expect(syntax.unfinished).toEqual([])
  })
})

describe('a statement without its semicolon', () => {
  it('ends with its line, and is not unfinished', () => {
    const source = withLines('sum++')
    const syntax = readJavaSyntax(source)

    expect(behind(syntax)).toEqual(SOUND)
    expect(syntax.unfinished).toEqual([])
    expect(statementEnd(source, nodeAt(syntax, 'sum++', 'ExpressionStatement'))).toBe(source.indexOf('sum++') + 'sum++'.length)
  })

  it.each(['int[] a = new int[k]', 'int[][] a = new int[k][k]', 'a = new Integer[k]', 'help(new int[k])'])('reads the size in `%s` as a variable', (line) => {
    const source = withLines(line)
    const syntax = readJavaSyntax(source)

    expect(syntax.source).toContain(line)
    expect(syntax.errors).toEqual([])
    expect(behind(syntax)).toEqual(SOUND)
  })
})

describe('code that stays uncertain', () => {
  it.each([
    ['a brace too many', '}', '}'],
    ['a brace too few', 'if (k > 1) {', '{'],
  ])('names %s', (_name, line, brace) => {
    const source = withLines(line)
    const syntax = readJavaSyntax(source)

    expect(syntax.errorAt(nodeAt(syntax, 'total = sum', 'ExpressionStatement'))).toEqual({ at: source.indexOf(brace, source.indexOf('int sum = 0;')), isKnown: true })
  })

  it('relies on the code in front of a brace that has no partner', () => {
    const syntax = readJavaSyntax(withLines('sum--;').replace('return a + 1;', 'if (a > 1) {\n        return a + 1;'))

    expect(syntax.isCertain(nodeAt(syntax, 'total = sum', 'ExpressionStatement'))).toBe(true)
    expect(syntax.isCertain(nodeAt(syntax, 'return a + 1', 'ReturnStatement'))).toBe(false)
  })

  it('does not call Java that the parser does not support an error', () => {
    const syntax = readJavaSyntax(withLines('int x = switch (k) {\n    case 1 -> sum;\n    default -> {\n        sum++;\n        yield 3;\n    }\n};'))

    expect(syntax.unfinished).toEqual([])
    expect(syntax.isCertain(nodeAt(syntax, 'total = sum', 'ExpressionStatement'))).toBe(true)
    expect(syntax.errorAt(nodeAt(syntax, 'switch (k)', 'MethodDeclaration'))).toMatchObject({ isKnown: false })
  })
})
