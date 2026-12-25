import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { describe, expect, it, vi } from 'vitest'

import { javaCompletionSource } from '../../../src/completions'
import { javaAutoImports } from '../../../src/editor/auto-import'
import { java } from '../../../src/java-language'
import {
  applyCompletion, applyCompletionState, complete, completeWithLookup, editorWithLookup, labels, members, projectType,
  projectTypes, ranked, shownLabel,
} from './helpers'

const importing = [java(), javaAutoImports]
const inMethod = (code: string, parameters = '') => `class Solution { void solve(${parameters}) { ${code} } }`
const names = (source: string) => complete(source)?.options.map((option) => option.label) ?? []

describe('members of a class of the project', () => {
  const NODE = projectType('io.example.Node', { methods: ['int sum(int depth)'], fields: { val: 'int', left: 'io.example.Node' } })
  const LIBRARY = projectType('io.example.Ps', { methods: ['static java.util.List<java.lang.Integer> intList(java.lang.String input)'] })

  it('waits for the class behind the dot of an unfinished statement', async () => {
    const source = `import io.example.Node;\nclass Solution {
    int solve(Node root) {
        root.left.|
        int depth = 0;
        return depth;
    }
}`
    const inspect = vi.fn(projectTypes(NODE))
    const result = await completeWithLookup(source, inspect)
    expect(inspect.mock.calls.flat(2)).toContain('io.example.Node')
    expect(ranked(result).slice(0, 3).sort()).toEqual(['left', 'sum(int depth)', 'val'])
    expect(result?.from).toBe(source.indexOf('|'))
  })

  it('answers at once when the class is known or belongs to the JDK', async () => {
    const editor = editorWithLookup(`import io.example.Ps;\n${inMethod('Ps.|')}`, projectTypes(LIBRARY))
    const context = () => new CompletionContext(editor.view.state, editor.position, false, editor.view)
    const first = javaCompletionSource(context())
    expect(first).toBeInstanceOf(Promise)
    expect((await first)?.options.map(shownLabel)).toContain('intList(String input)')
    expect(javaCompletionSource(context())).not.toBeInstanceOf(Promise)
    editor.close()

    const jdk = editorWithLookup(inMethod('List<Integer> list = null; list.|'), projectTypes())
    expect(javaCompletionSource(new CompletionContext(jdk.view.state, jdk.position, false, jdk.view))).not.toBeInstanceOf(Promise)
    jdk.close()
  })

  it('follows the class through calls, variables, and static imports', async () => {
    const at = async (code: string) => ranked(await completeWithLookup(`import io.example.Ps;\n${inMethod(code)}`, projectTypes(LIBRARY)))
    expect(await at('Ps.intList("1").get(0).|')).toContain('intValue()')
    expect(await at('var list = Ps.intList("1"); list.|')).toContain('get(int index)')
    const imported = await completeWithLookup('import static io.example.Ps.|', projectTypes(LIBRARY))
    expect(imported?.options.map((option) => option.label)).toEqual(['intList'])
  })

  it('offers no members of its own making when the class cannot be found', async () => {
    for (const inspect of [projectTypes(), async () => { throw new Error('inspection failed') }]) {
      const result = await completeWithLookup('import io.example.Node;\nclass Solution { void solve(Node root) { root.| } }', inspect)
      expect(members(result)).toEqual([])
    }
  })

  it('leaves an answer that arrives after an edit to the next request', async () => {
    const editor = editorWithLookup(`import io.example.Ps;\n${inMethod('Ps.|')}`, projectTypes(LIBRARY))
    const answer = javaCompletionSource(new CompletionContext(editor.view.state, editor.position, false, editor.view))
    editor.view.dispatch({ changes: { from: 0, insert: '\n' } })
    expect((await answer)?.options.map(shownLabel) ?? []).not.toContain('intList(String input)')
    editor.close()
  })
})

describe('members by the type of the receiver', () => {
  it.each([
    'Stack<StringBuilder> stack = new Stack(); stack.p|',
    'Stack stack = new Stack(); stack.p|',
  ])('includes inherited members of generic and raw values: %s', (code) => {
    expect(names(inMethod(code))).toEqual(expect.arrayContaining(['push', 'parallelStream']))
    expect(names(inMethod(code.replace(/Stack/g, 'ArrayList')))).not.toContain('push')
  })

  it('separates static members from those of a value', () => {
    expect(names(inMethod('Integer.|'))).toEqual(expect.arrayContaining(['valueOf', 'MAX_VALUE', 'class']))
    expect(names(inMethod('Integer.|'))).not.toContain('intValue')
    const members = names(inMethod('Integer value; value.|'))
    expect(members).toContain('intValue')
    for (const name of ['valueOf', 'MAX_VALUE', 'class']) expect(members).not.toContain(name)
  })

  it.each([
    ['int[] nums', 'Arrays.stream(nums)\n.bo|', 'boxed'],
    ['long[] nums', 'Arrays.stream(nums).bo|', 'boxed'],
    ['int[][] matrix', 'Arrays.stream(matrix[0]).bo|', 'boxed'],
    ['', 'Arrays.stream(new int[]{1, 2}).bo|', 'boxed'],
    ['', 'IntStream.of(1, 2).bo|', 'boxed'],
    ['', '"hello".chars().bo|', 'boxed'],
    ['int[] nums', 'var stream = Arrays.stream(nums); stream.so|', 'sorted'],
    ['int[] nums', '(Arrays.stream(nums)).parallel().so|', 'sorted'],
    ['List<String> values', 'values.stream().mapToInt(String::length).bo|', 'boxed'],
    ['int[] nums', `Arrays /* array source */ .stream(nums, 0, nums.length)
      .filter(value -> { String text = "}),"; return value > 0; })
      .boxed().sorted((left, right) -> right.compareTo(left)).map(value -> value.toString()).toL|`, 'toList'],
    ['Map<String, List<Integer>> map', 'map.forEach((key, list) -> list.ge|);', 'get'],
    ['Map<String, List<Integer>> map', 'for (var entry : map.entrySet()) { entry.getValue().ge| }', 'get'],
    ['List<int[]> edges', 'edges.sort((a, b) -> a.le|);', 'length'],
    ['Object value', '((String) value).char|', 'charAt'],
    ['Object value', 'if (value instanceof String text) { text.char| }', 'charAt'],
  ])('follows calls, generics, and lambdas: %s, %s', (parameters, code, expected) => {
    expect(names(inMethod(code, parameters))).toContain(expected)
  })

  it.each([
    ['int[] nums', 'Arrays.stream(nums).missing().bo|'],
    ['int count', 'count.|'],
    ['String text', 'text.length().|'],
    ['', 'unknown.|'],
  ])('offers no members for a call that does not exist, a primitive, or an unknown name: %s, %s', (parameters, code) => {
    expect(members(complete(inMethod(code, parameters)))).toEqual([])
  })

  it('takes the assertions of the value that is asserted', () => {
    const assertion = (code: string) => names(`import static org.assertj.core.api.Assertions.assertThat;\n${inMethod(code, 'int[] nums, String text')}`)
    expect(assertion('assertThat(nums).|')).toEqual(expect.arrayContaining(['isEqualTo', 'containsExactly']))
    expect(assertion('assertThat(nums).|')).not.toContain('isEqualToIgnoringCase')
    expect(assertion('assertThat(text)\n .as("message; })")\n .|')).toContain('isEqualToIgnoringCase')
    expect(assertion('assertThat(true).|')).toContain('isTrue')
    expect(assertion('assertThat(nums).isNotNull(); Arrays.stream(nums)\n.|')).not.toContain('isEqualTo')
  })

  it('keeps `is` of a condition behind the assertions that begin with it', () => {
    const { options } = complete(`import static org.assertj.core.api.Assertions.assertThat;\n${inMethod('assertThat(1).is|')}`)!
    const boost = (name: string) => options.find((option) => option.label === name)!.boost!
    // A full match is worth 100 more than the beginning of a name.
    expect(boost('isEqualTo')).toBeGreaterThan(boost('is') + 100)
  })

  it('offers the common assertions for a value that is still unknown', () => {
    for (const receiver of ['assertThat(later(1, ")"))', 'Assertions.assertThat(later(nums))\n']) {
      expect(ranked(complete(inMethod(`${receiver}.|`, 'int[] nums')))[0]).toBe('isEqualTo(Object)')
    }
    expect(complete(inMethod('later(1).|', 'int[] nums'))).toBeNull()
  })

  it('knows arrays, their rows, and their elements', () => {
    const grid = (code: string) => labels(inMethod(code, 'int[][] grid, String[] names, int i'))
    expect(grid('if (grid[0].|) return;')).toEqual(expect.arrayContaining(['length', 'clone()']))
    expect(members(complete(inMethod('if (grid[0][1].|) return;', 'int[][] grid')))).toEqual([])
    expect(grid('names[i].|')).toContain('length()')
    expect(applyCompletion(inMethod('if (grid[i - 1].le|) return;', 'int[][] grid, int i'), 'length')).toContain('if (grid[i - 1].length) return;')
  })

  it('knows classes of the same file', () => {
    const source = `class Solution {
    int dfs(Node node) {
        for (var item : node.children.|) { }
        return 1;
    }
    class Node { List<Node> children = new ArrayList<>(); }
}`
    expect(labels(source)).toContain('size()')
    expect(labels(source.replace('children.|', '|'))).toContain('children')
  })
})

describe('order of members', () => {
  it('puts what the file declares above what every class inherits', () => {
    const source = 'class Solution { static class Node { int val; Node next; int depth() { return 0; } } void solve(Node node) { node.| } }'
    expect(ranked(complete(source)).slice(0, 3).sort()).toEqual(['depth()', 'next', 'val'])
  })

  it('keeps enum constants in the order they are declared in, above the methods', () => {
    const source = 'class Solution { enum Dir { UP, RIGHT, DOWN, LEFT } void solve() { Object o = Dir.| } }'
    expect(ranked(complete(source)).slice(0, 4)).toEqual(['UP', 'RIGHT', 'DOWN', 'LEFT'])
  })

  it('puts members of the type that is asked for first', () => {
    const at = (code: string) => ranked(complete(inMethod(code, 'Queue<Integer> queue, StringBuilder sb')))
    expect(at('while (queue.|) { }')[0]).toBe('isEmpty()')
    expect(at('String s = sb.|;')[0]).toBe('toString()')
  })

  it('puts what solutions call most on the type first', () => {
    const first = (parameter: string, code: string, count: number) => (
      [...new Set(ranked(complete(inMethod(code, parameter))).map((label) => label.replace(/\(.*/, '')))].slice(0, count)
    )
    expect(first('List<Integer> list', 'list.|', 3)).toEqual(['get', 'add', 'size'])
    expect(first('ArrayList<Integer> list', 'list.|', 3)).toEqual(['get', 'add', 'size'])
    expect(first('StringBuilder sb', 'sb.|', 2)).toEqual(['append', 'toString'])
    expect(first('Queue<Integer> queue', 'queue.|', 2)).toEqual(['offer', 'poll'])
  })

  it('puts what a loop can run over first', () => {
    const at = (code: string) => ranked(complete(inMethod(code, 'Map<String, Integer> map, String text')))
    expect(at('for (var entry : map.|) { }').slice(0, 3).sort()).toEqual(['entrySet()', 'keySet()', 'values()'])
    expect(at('for (char letter : text.|) { }').slice(0, 2)).toContain('toCharArray()')
  })

  it.each([
    ['while (!stack.isEmpty() && nums[stack.|', ['pop()', 'peek()', 'poll()']],
    ['while (!stack.isEmpty()) { int top = stack.|', ['pop()', 'peek()', 'poll()']],
    ['if (map.containsKey(1)) return map.|', ['get(Object key)']],
    ['if (map.containsKey(1)) map.|', ['get(Object key)', 'put(Integer key, Integer value)']],
  ])('does not repeat a question where its answer has no use: %s', (code, first) => {
    const source = `class Solution { int solve(Deque<Integer> stack, Map<Integer, Integer> map, int[] nums) { ${code} } }`
    expect(ranked(complete(source)).slice(0, first.length)).toEqual(first)
  })

  it('still puts what was used before first where it may be meant again', () => {
    const at = (code: string) => ranked(complete(`class Solution { boolean solve(Set<Integer> seen, String text) { ${code} } }`))[0]
    expect(at('seen.remove(1); if (seen.|')).toBe('remove(Object o)')
    expect(at('text.charAt(0); if (text.|')).toBe('charAt(int index)')
    expect(at('seen.remove(1); seen.|')).toBe('remove(Object o)')
  })

  it.each([
    ['String', 'joining()'], ['Set<String>', 'toSet()'], ['Map<String, List<String>>', 'groupingBy(Function<T, K> classifier)'],
    ['List<String>', 'toList()'],
  ])('puts the collector that gives a %s first', (type, first) => {
    const code = (collector: string) => `class Solution { ${type} solve(List<String> words) { return words.stream().collect(${collector}); } }`
    expect(ranked(complete(code('Collectors.|')))[0]).toBe(first)
  })

  it('never rates an option beyond what the popup accepts', () => {
    const boosts = complete(inMethod('boolean b = list.contains(1) && list.|', 'List<Integer> list'))!.options.map((option) => option.boost ?? 0)
    expect(Math.max(...boosts)).toBeLessThanOrEqual(99)
  })
})

describe('the rows of an overloaded method', () => {
  const at = (code: string) => inMethod(`Stream<String> stream = null; Object[] all = null; ${code}`)
  const cursorAfter = (code: string, label: string): string => {
    const state = applyCompletionState(at(code), label)
    return state.sliceDoc(state.doc.toString().lastIndexOf('.'), state.selection.main.head)
  }

  it('put the cursor inside the parentheses only where the chosen row takes something', () => {
    expect(cursorAfter('stream.sor|', 'sorted()')).toBe('.sorted()')
    const withComparator = labels(at('stream.sor|')).find((label) => /^sorted\(\w/.test(label))!
    expect(cursorAfter('stream.sor|', withComparator)).toBe('.sorted(')
    expect(cursorAfter('stream.sor|()', 'sorted()')).toBe('.sorted()')
    expect(cursorAfter('stream.toA|', 'toArray()')).toBe('.toArray()')
  })

  it('begin with the one without parameters unless it is hardly ever meant', () => {
    const rows = (code: string, name: string) => ranked(complete(at(code))).filter((label) => label.startsWith(`${name}(`))
    expect(rows('stream.sor|', 'sorted')[0]).toBe('sorted()')
    expect(rows('System.out.pri|', 'println').at(-1)).toBe('println()')
    expect(rows('new ArrayList<Integer>().toA|', 'toArray').at(-1)).toBe('toArray()')
  })
})

describe('method references', () => {
  it('names the methods that fit the function first and inserts the name only', () => {
    const source = inMethod('values.stream().map(Integer::|)', 'List<String> values')
    const fitting = ranked(complete(source)).slice(0, 6)
    expect(fitting).toContain('parseInt')
    expect(fitting).toContain('valueOf')
    expect(applyCompletion(source.replace('::|', '::par|'), 'parseInt')).toContain('map(Integer::parseInt)')
    expect(names(inMethod('Runnable r = this::|'))).toEqual(expect.arrayContaining(['solve', 'toString']))
    expect(names(inMethod('Object o = ArrayList::|'))).toContain('new')
  })

  it.each([
    ['Map<Integer, Integer> map', 'map.merge(1, 1, Integer::|)', 'sum'],
    ['List<Integer> list', 'int total = list.stream().reduce(0, Integer::|);', 'sum'],
    ['List<Integer> list', 'list.sort(Integer::|);', 'compare'],
    ['List<String> words', 'words.stream().mapToInt(String::|);', 'length'],
  ])('begin with the one that is meant most often: %s, %s', (parameters, code, expected) => {
    expect(ranked(complete(inMethod(code, parameters)))[0]).toBe(expected)
  })

  it('know only the constructor of an array type', () => {
    expect(names(inMethod('String[] copy = words.stream().toArray(String[]::|);', 'List<String> words'))).toEqual(['new'])
  })
})

describe('ready-to-use collectors', () => {
  const collectors = (source: string) => ranked(complete(source)).filter((label) => label.startsWith('collect(Collectors.'))

  it('stand beside the overloads of collect', () => {
    const source = inMethod('var list = Arrays.stream(nums).boxed()\n.sorted((left, right) -> { return right.compareTo(left); })\n.coll|', 'int[] nums')
    expect(collectors(source).sort()).toEqual([
      'collect(Collectors.toCollection(ArrayList::new))', 'collect(Collectors.toList())', 'collect(Collectors.toSet())',
      'collect(Collectors.toUnmodifiableList())', 'collect(Collectors.toUnmodifiableSet())',
    ])
    expect(names(source)).toContain('collect')
    const applied = applyCompletion(source, 'collect(Collectors.toList())', importing)
    expect(applied.match(/import java\.util\.stream\.Collectors;/g)).toHaveLength(1)
    expect(applied).toContain('.collect(Collectors.toList())')
  })

  it('begin with the one that joins where a text is asked for', () => {
    const source = 'class Solution { String solve(List<String> words) { return words.stream().coll|; } }'
    expect(collectors(source)[0]).toBe('collect(Collectors.joining())')
    expect(applyCompletion(source, 'collect(Collectors.joining())', importing)).toContain('return words.stream().collect(Collectors.joining());')
  })

  it('are not offered in front of an argument', () => {
    const source = inMethod('var list = Arrays.stream(names).coll|(Collectors.toList())', 'String[] names')
    expect(names(source)).toContain('collect')
    expect(collectors(source)).toEqual([])
  })

  it.each(['List', 'Set'])('begin with the one for the declared %s', (target) => {
    const source = inMethod(`${target}<String> result = Arrays.stream(names).coll|`, 'String[] names')
    expect(collectors(source)[0]).toBe(`collect(Collectors.to${target}())`)
    const collection = target === 'Set' ? 'HashSet' : 'ArrayList'
    const state = applyCompletionState(source, `collect(Collectors.toCollection(${collection}::new))`, importing)
    const applied = state.doc.toString()
    expect(applied.match(/^import .*;$/gm)).toEqual([
      ...(target === 'Set' ? [] : ['import java.util.ArrayList;']), 'import java.util.Arrays;',
      ...(target === 'Set' ? ['import java.util.HashSet;'] : []), `import java.util.${target};`,
      'import java.util.stream.Collectors;',
    ])
    expect(applied).toContain(`.collect(Collectors.toCollection(${collection}::new))`)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe(`${collection}::new`)
  })

  it.each([
    'import java.util.stream.Collectors;\n',
    'import java.util.stream.*;\n',
  ])('reuse an import: %s', (prefix) => {
    const applied = applyCompletion(`${prefix}${inMethod('Arrays.stream(names).coll|', 'String[] names')}`, 'collect(Collectors.toList())', importing)
    expect(applied.match(/import java\.util\.stream\.(?:Collectors|\*);/g)).toHaveLength(1)
  })

  it.each([
    ['import example.Collectors;\n', ''],
    ['class Collectors {}\n', ''],
    ['', 'Object Collectors = null;'],
  ])('are qualified where the name means something else: %s %s', (prefix, local) => {
    const applied = applyCompletion(`${prefix}${inMethod(`${local} Arrays.stream(names).coll|`, 'String[] names')}`, 'collect(Collectors.toList())', importing)
    expect(applied).toContain('.collect(java.util.stream.Collectors.toList())')
    expect(applied).not.toContain('import java.util.stream.Collectors;')
  })

  it.each([
    ['int[] nums', 'Arrays.stream(nums).coll|'],
    ['String[] names', 'Arrays.stream(names).|'],
    ['', 'Stream.coll|'],
    ['String[] names', 'assertThat(names).coll|'],
  ])('appear only for `collect` on a stream of objects: %s, %s', (parameters, code) => {
    expect(collectors(inMethod(code, parameters))).toEqual([])
  })

  it('come and go while the prefix is typed', () => {
    const source = inMethod('Arrays.stream(names).|', 'String[] names')
    const valid = (typed: string, text: string) => {
      const { validFor } = complete(source.replace('.|', `.${typed}|`))!
      return (validFor as Exclude<typeof validFor, RegExp | undefined>)(text, 0, 0, EditorState.create())
    }
    expect(valid('', 'c')).toBe(false)
    expect(valid('', 'b')).toBe(true)
    expect(valid('c', 'coll')).toBe(true)
    expect(valid('c', '')).toBe(false)
    expect(valid('c', 'sorted')).toBe(false)
  })

  it('leave a method of the same name alone', () => {
    const source = 'class Solution { static class Widget { void collect(int x, int y) { } } void solve(Widget value) { value.coll| } }'
    expect(labels(source)).toContain('collect(int x, int y)')
    expect(collectors(source)).toEqual([])
  })
})

describe('postfix templates behind a dot', () => {
  it('give way to a member that this file declares and that begins with the key', () => {
    const at = (code: string) => `class Solution {
      static class Node { Node parent; int val; int number() { return val; } } void solve(Node node, String text) { ${code} } }`
    const best = (code: string, typed: string) => ranked(complete(at(code))).filter((label) => label.startsWith(typed))[0]
    // A key that matches in full gains 100 over the beginning of a name.
    const boost = (code: string, label: string) => complete(at(code))!.options.find((option) => shownLabel(option) === label)!.boost!
    expect(best('node.par|', 'par')).toBe('parent')
    expect(boost('node.par|', 'parent')).toBeGreaterThan(boost('node.par|', 'par') + 100)
    expect(best('node.nu|', 'nu')).toBe('number()')
    expect(best('node.null|', 'null')).toBe('null')
    expect(best('node.val.par|', 'par')).toBe('par')
  })

  const boost = (source: string, name: string) => complete(source)!.options.find((option) => option.label === name)!.boost!

  it.each([
    ['boolean flag', 'flag.|', ['if', 'else', 'while']],
    ['int n', 'n.|', ['fori', 'forr', 'return']],
    ['int n', 'n.fo|', ['fori', 'forr', 'return']],
  ])('are all there is for %s', (parameter, code, first) => {
    expect(ranked(complete(inMethod(code, parameter))).slice(0, 3)).toEqual(first)
  })

  it('come after every member, also after those that hardly anyone calls', () => {
    const shown = ranked(complete(inMethod('words.|', 'java.util.List<String> words')))
    expect(shown.indexOf('for')).toBeGreaterThan(shown.indexOf('notifyAll()'))
    expect(ranked(complete(inMethod('nums.|', 'int[] nums')))[0]).toBe('length')
  })

  it('win over a member that begins with the key once the key is typed in full', () => {
    const typed = (code: string) => inMethod(`words.${code}|`, 'java.util.List<String> words')
    // A full match is worth 100 more than the beginning of a name.
    expect(boost(typed('fo'), 'for')).toBeLessThan(boost(typed('fo'), 'forEach'))
    expect(boost(typed('for'), 'for') + 100).toBeGreaterThan(boost(typed('for'), 'forEach'))
    const isCurrent = (code: string, text: string) => {
      const { validFor } = complete(typed(code))!
      return (validFor as Exclude<typeof validFor, RegExp | undefined>)(text, 0, 0, EditorState.create())
    }
    expect(isCurrent('f', 'fo')).toBe(true)
    expect(isCurrent('fo', 'for')).toBe(false)
    expect(isCurrent('for', 'forE')).toBe(false)
  })

  it('replace the expression when they are accepted', () => {
    expect(applyCompletion(inMethod('nums.fo|', 'int[] nums'), 'for')).toMatch(/\{ for \(int num : nums\) \{\s+\} \} \}$/)
  })

  it('are left out where the rest of a name follows', () => {
    const offered = names(inMethod('words.f|oreach();', 'java.util.List<String> words'))
    expect(offered).toContain('forEach')
    expect(offered).not.toContain('cast')
  })

  it('wait for a class of the project like its members', async () => {
    const NODE = projectType('io.example.Node', { fields: { val: 'int' } })
    const source = `import io.example.Node;\n${inMethod('node.|', 'Node node')}`
    const shown = ranked(await completeWithLookup(source, projectTypes(NODE)))
    expect(shown[0]).toBe('val')
    expect(shown).toContain('nn')
  })
})
