import { describe, expect, it } from 'vitest'
import { EditorSelection, EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import type { EditorView } from '@codemirror/view'
import { javaCompletions, psLibraryExtension } from '../../../src/completions'
import type { PsLibraryMetadata } from '../../../src/completions'
import {
  applyCompletion, applyCompletionState, complete, completeWithLookup, labels, members, projectType, projectTypes, ranked, shownLabel,
} from './helpers'

const psAvailable: PsLibraryMetadata = { fingerprint: 'ps', methods: [{ name: 'intList', returnType: 'int', parameters: [] }] }
const Ps = projectType('io.github.shanepark.Ps', { methods: [
  'static java.util.List<java.util.List<java.lang.String>> strList(java.lang.String input)',
  'static java.util.List<java.util.List<java.lang.Integer>> intList(java.lang.String)',
  'static int[][] intArray(int[])',
  'static boolean flag(boolean)',
] })

/** Complete in a project that has the `Ps` library. */
async function psLabels(source: string, type = Ps): Promise<string[]> {
  const extensions = psLibraryExtension.init(() => psAvailable)
  return (await completeWithLookup(source, projectTypes(type), extensions))?.options.map(shownLabel) ?? []
}

describe('lightweight Java completions', () => {
  it('offers continue as the only built-in keyword matching con', () => {
    const result = complete('class Solution { void solve() { for (;;) { con| } } }')
    expect(result?.options
      .filter((option) => option.type === 'keyword' && option.label.startsWith('con'))
      .map((option) => option.label)).toEqual(['continue'])
    expect(result?.options.map((option) => option.label)).not.toContain('const')
  })

  it.each(['bre|', 'bre|;'])('completes the break statement in %s', (word) => {
    expect(applyCompletion(`class Solution { void solve() { while (true) { ${word} } } }`, 'break'))
      .toBe('class Solution { void solve() { while (true) { break; } } }')
  })

  it.each([
    'for (;;) { con| }',
    'for (int value : values) { con| }',
    'while (true) { if (skip) con| }',
    'do { con| } while (true);',
    'for (;;) { con|; }',
    'for (;;) { continue|; }',
  ])('completes the continue statement and places its cursor after the semicolon in %s', (loop) => {
    const source = `class Solution { void solve() { ${loop} } }`
    const cursor = source.indexOf('|')
    let state = EditorState.create({
      doc: source.replace('|', ''),
      selection: { anchor: cursor },
    })
    const result = complete(source)
    const completion = result?.options.find((option) => option.label === 'continue')
    if (!result || !completion || typeof completion.apply !== 'function') {
      throw new Error('continue completion must insert a complete statement')
    }
    const view = {
      get state() { return state },
      dispatch(spec: Parameters<EditorState['update']>[0]) {
        state = state.update(spec).state
      },
    } as unknown as EditorView
    completion.apply(view, completion, result.from, cursor)

    expect(state.doc.toString()).toBe(source.replace(/(?:continue|con)\|;?/, 'continue;'))
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(result.from + 'continue;'.length)
  })

  it.each(['con', 'con;'])('preserves matching multiple cursors when completing %s', (word) => {
    const source = `class Solution { void solve() { while (true) { ${word}\n${word} } } }`
    const positions = [source.indexOf(word) + 3, source.lastIndexOf(word) + 3]
    let state = EditorState.create({
      doc: source,
      extensions: EditorState.allowMultipleSelections.of(true),
      selection: EditorSelection.create(positions.map((position) => EditorSelection.cursor(position))),
    })
    const result = javaCompletions(new CompletionContext(state, positions[0], false))
    const completion = result?.options.find((option) => option.label === 'continue')
    if (!result || !completion || typeof completion.apply !== 'function') {
      throw new Error('continue completion must insert a complete statement')
    }
    const view = {
      get state() { return state },
      dispatch(spec: Parameters<EditorState['update']>[0]) {
        state = state.update(spec).state
      },
    } as unknown as EditorView
    completion.apply(view, completion, result.from, positions[0])

    expect(state.doc.toString()).toBe(source.replaceAll(word, 'continue;'))
    expect(state.selection.ranges).toHaveLength(2)
    for (const range of state.selection.ranges) {
      expect(range.empty).toBe(true)
      expect(state.sliceDoc(range.head - 'continue;'.length, range.head)).toBe('continue;')
    }
  })

it('adds a specific import after the package when a Java type completion is picked', () => {
    const source = 'package example;\n\nclass Solution { Li| value; }'
    expect(applyCompletion(source, 'List')).toBe(
      'package example;\n\nimport java.util.List;\n\nclass Solution { List value; }',
    )
  })

it('sorts multiple auto-imports and does not duplicate exact or wildcard imports', () => {
    const withList = applyCompletion(
      'package example;\n\nimport java.util.List;\n\nclass Solution { Arr| value; }',
      'ArrayList',
    )
    expect(withList).toContain('import java.util.ArrayList;\nimport java.util.List;')

    expect(applyCompletion(
      'import java.util.List;\n\nclass Solution { Li| value; }',
      'List',
    ).match(/import java\.util\.List;/g)).toHaveLength(1)

    expect(applyCompletion(
      'import java.util.*;\n\nclass Solution { Li| value; }',
      'List',
    )).toBe('import java.util.*;\n\nclass Solution { List value; }')
  })

it('keeps static imports in a separate group', () => {
    expect(applyCompletion(
      'package example;\n\nimport static org.assertj.core.api.Assertions.assertThat;\n\nclass Solution { Li| value; }',
      'List',
    )).toBe(
      'package example;\n\nimport java.util.List;\n\nimport static org.assertj.core.api.Assertions.assertThat;\n\nclass Solution { List value; }',
    )
  })

it('completes the project Ps type with its import, and its methods with their return types', async () => {
    const source = 'package example;\n\nclass Solution { P| value; }'
    expect(applyCompletion(source, 'Ps', psLibraryExtension.init(() => psAvailable))).toBe(
      'package example;\n\nimport io.github.shanepark.Ps;\n\nclass Solution { Ps value; }',
    )

    const imported = 'import io.github.shanepark.Ps;\nclass Solution { void test() { Ps.| } }'
    expect(await psLabels(imported)).toEqual(expect.arrayContaining([
      'strList(String input)', 'intList(String)', 'intArray(int[])', 'flag(boolean)',
    ]))
    expect(await psLabels(imported)).not.toContain('toString()')
    const result = await completeWithLookup(imported.replace('Ps.|', 'Ps.intL|'), projectTypes(Ps))
    expect(result?.options.find((option) => option.label === 'intList')?.detail).toBe('List<List<Integer>>')
  })

it('does not suggest Ps when the project metadata is missing or has no public methods', () => {
    const source = 'class Solution { P| value; }'
    expect(labels(source)).not.toContain('Ps')
    expect(complete(source, false, psLibraryExtension.init(() => ({ fingerprint: 'empty', methods: [] })))
      ?.options.map(shownLabel)).not.toContain('Ps')
  })

it('deduplicates Ps type imports', () => {
    for (const line of ['import io.github.shanepark.Ps;', 'import io.github.shanepark.*;']) {
      expect(applyCompletion(`${line}\nclass Solution { P| value; }`, 'Ps', psLibraryExtension.init(() => psAvailable)))
        .toBe(`${line}\nclass Solution { Ps value; }`)
    }
  })

it('reflects added, removed, and overloaded Ps methods when the project version changes', async () => {
    const source = 'import io.github.shanepark.Ps;\nclass Solution { void test() { Ps.| } }'
    const version = (...methods: string[]) => projectType('io.github.shanepark.Ps', { methods })
    const labelsV1 = await psLabels(source, version('static void convert(java.lang.String input)', 'static void removed()'))
    const labelsV2 = await psLabels(source, version(
      'static void convert(java.lang.String input)', 'static void convert(int number)', 'static void added(java.lang.String)'))
    expect(labelsV1).toEqual(expect.arrayContaining(['convert(String input)', 'removed()']))
    expect(labelsV2).toEqual(expect.arrayContaining(['convert(String input)', 'convert(int number)', 'added(String)']))
    expect(labelsV2).not.toContain('removed()')
  })

it('offers Ps methods as bare names through exact and wildcard static imports only', async () => {
    const at = (line: string) => psLabels(`${line}\nclass Solution { void test() { intL|; } }`)
    const exactImport = await at('import static io.github.shanepark.Ps.intList;')
    expect(exactImport).toContain('intList(String)')
    expect(exactImport).not.toContain('strList(String input)')
    expect(await at('import static io.github.shanepark.Ps.*;')).toEqual(expect.arrayContaining(['intList(String)', 'strList(String input)']))
    for (const line of ['', 'import io.github.shanepark.Ps;', '/*\nimport static io.github.shanepark.Ps.*;\n*/']) {
      expect(await at(line)).not.toContain('intList(String)')
    }
  })

it('keeps a local Ps variable ahead of the type', async () => {
    const options = await psLabels('class Solution { void test() { Object Ps = null; Ps.| } }')
    expect(options).toContain('toString()')
    expect(options).not.toContain('intList(String)')
  })

it('does not import over a type declared in the same source file', () => {
    expect(applyCompletion(
      'class List {}\nclass Solution { Li| value; }',
      'List',
    )).toBe('class List {}\nclass Solution { List value; }')
  })

it.each([
    'String value = "Li|";', 'String value = "nums.|";', "char value = 'a|';", '// use a queu|', '// sort nums.|',
    '/* nums.| */', '/** Uses a map| */', 'String open = "Li|', 'int count = 12|;', 'double half = 1.|;',
  ])('offers nothing inside comments, literals, and numbers: %s', (code) => {
    expect(complete(`class Solution { int[] nums; ${code}\n}`)).toBeNull()
    expect(labels(`class Solution { int[] nums; ${code}\n}`, true)).toEqual([])
  })

it('offers methods from the declared interface and the new implementation', () => {
    const options = labels('class Solution { void solve() { List<Integer> l = new ArrayList<>(); l.| } }')
    expect(options).toContain('size()')
    expect(options).toContain('get(int index)')
    expect(options).toContain('add(Integer e)')
    expect(options).toContain('isEmpty()')
  })

it('infers var, multiline declarations, arrays, and static utility classes', () => {
    const source = `class Solution {
      void solve() {
        var values = new ArrayList<Integer>();
        int[] nums = new int[3];
        values.|
      }
    }`
    expect(labels(source)).toContain('size()')
    expect(labels(source.replace('values.|', 'nums.|'))).toContain('length')
    expect(labels('class Solution { void solve() { Arrays.| } }')).toContain('copyOf(original, int newLength)')
    expect(labels('class Solution { void solve() { Math.| } }')).toContain('max(a, b)')
    expect(labels('class Solution { void solve() { Character.| } }')).toContain('isDigit(char ch)')
  })

it('uses parameters, fields, local shadowing, and current methods', () => {
    const source = `class Solution {
      List<Integer> values;
      void solve(List<String> values) {
        values.|
      }
      int helper(int index) { return index; }
    }`
    expect(labels(source.replace('values.|', 'values.get(0).|'))).toContain('charAt(int index)')
    expect(labels(source.replace('values.|', '|'), true)).toContain('helper(int index)')
    expect(labels(source.slice(0, source.indexOf('values.') + 'values.'.length))).toContain('get(int index)')
  })

it('imports assertThat with the call and with each assertion, unless the name is there already', () => {
    const at = (code: string, head = '', members = '') => `${head}class SolutionTest { ${members}void test() {\n${code}\n} }`
    const statement = 'import static org.assertj.core.api.Assertions.assertThat;'
    for (const label of ['assertThat(actual)', 'assertThat(...).isEqualTo(...)']) {
      expect(applyCompletion(at('assertT|'), label)).toMatch(new RegExp(`^${statement}\n\nclass`))
      expect(applyCompletion(at('assertT|', `${statement}\n\n`), label).match(/import/g)).toHaveLength(1)
      expect(applyCompletion(at('assertT|', 'import static org.assertj.core.api.Assertions.*;\n\n'), label).match(/import/g)).toHaveLength(1)
      expect(applyCompletion(at('assertT|', '', 'void assertThat(int value) { } '), label)).not.toContain('import')
    }
    const state = applyCompletionState(at('assertT|'), 'assertThat(actual)')
    expect(state.sliceDoc(0, state.selection.main.head)).toBe(`${statement}\n\nclass SolutionTest { void test() {\nassertThat(`)
  })

it('offers the common assertions while the asserted value is unknown, and nothing for an unknown receiver', () => {
    expect(labels('class Solution { void test() { assertThat(values).| } }')).toContain('isEqualTo(Object)')
    expect(complete('class Solution { void test() { unknown.| } }')).toBeNull()
  })

it('offers the length of an array and no members for a primitive value', () => {
    const arrayOptions = labels('class Solution { void test() { int[] nums = new int[3]; nums.| } }')
    expect(arrayOptions).toEqual(expect.arrayContaining(['length', 'clone()']))
    expect(arrayOptions).not.toContain('size()')
    expect(members(complete('class Solution { void test() { int count = 0; count.| } }'))).toEqual([])
  })

it('separates static factories/utilities from instance methods', () => {
    const listStatic = labels('class Solution { void test() { List.| } }')
    expect(listStatic).toContain('of()')
    expect(listStatic).not.toContain('add(E e)')
    expect(listStatic).not.toContain('get(int index)')

    const implementationStatic = labels('class Solution { void test() { ArrayList.| } }')
    expect(implementationStatic).toEqual(['class'])

    const integerStatic = labels('class Solution { void test() { Integer.| } }')
    expect(integerStatic).toContain('parseInt(String s)')
    expect(integerStatic).toContain('valueOf(int i)')
    expect(integerStatic).not.toContain('intValue()')
  })

it('completes System fields and static utilities', () => {
    const system = labels('class Solution { void test() { System.| } }')
    expect(system).toEqual(expect.arrayContaining(['out', 'err', 'in', 'currentTimeMillis()', 'nanoTime()', 'arraycopy(Object src, int srcPos, Object dest, int destPos, int length)']))
    expect(system).not.toContain('println(x)')

    const explicit = labels('class Solution { void test() { Sys| } }')
    expect(explicit).toContain('System')
  })

it('completes PrintStream methods for System.out and System.err chains', () => {
    const stdout = labels('class Solution { void test() { System.out.| } }')
    expect(stdout).toEqual(expect.arrayContaining([
      'print(b)', 'println()', 'println(x)', 'printf(String format, Object... args)',
      'format(String format, Object... args)', 'append(char c)', 'flush()', 'close()', 'checkError()',
    ]))
    expect(stdout).not.toContain('currentTimeMillis()')

    const stderr = labels('class Solution { void test() { System.err.| } }')
    expect(stderr).toContain('println(x)')

    const input = labels('class Solution { void test() { System.in.| } }')
    expect(input).toContain('read()')
  })

it('keeps the completion range for a typed dotted receiver and adds print snippets', () => {
    const source = 'class Solution { void test() { System.out.pr| } }'
    const result = complete(source)
    expect(result?.from).toBe(source.indexOf('|') - 2)
    expect(result?.options.map(shownLabel)).toContain('println(x)')

    const topLevel = labels('class Solution { void test() { sout| } }')
    expect(topLevel).toContain('sout')
    expect(topLevel).toContain('serr')
  })

  it('offers array length after an indexed array access and in a closing parenthesis', () => {
    const source = `class Solution {
    long dfsIsland(int[][] grid, int i, int j) {
        int y = i, x = j;
        if (y < 0 && x == grid.l|) return 0;
    }
}`
    expect(ranked(complete(source)).slice(0, 2)).toEqual(['length', 'clone()'])
    expect(applyCompletion(source, 'length')).toContain('x == grid.length) return 0;')

    const row = source.replace('grid.l|', 'grid[0].|')
    expect(ranked(complete(row)).slice(0, 2)).toEqual(['length', 'clone()'])
    expect(applyCompletion(row.replace('grid[0].|', 'grid[y][x - 1].|').replace('int[][] grid', 'int[][][] grid'), 'length'))
      .toContain('x == grid[y][x - 1].length) return 0;')
    expect(labels(row.replace('grid[0].|', 'grid[0][1].|'))).not.toContain('length')
  })

  it('ranks array length above clone() in the popup', () => {
    const source = `class Solution {
    int width(int[][] grid) {
        return grid[0].|
    }
}`
    const boosts = new Map(complete(source)?.options.map((option) => [shownLabel(option), option.boost ?? 0]))
    expect(boosts.get('length')!).toBeGreaterThan(boosts.get('clone()')!)
  })
})
