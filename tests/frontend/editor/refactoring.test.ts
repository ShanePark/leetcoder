import { history } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { EditorSelection, EditorState, type Extension } from '@codemirror/state'
import { runScopeHandlers } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import {
  extractJavaMethod,
  inlineJavaField,
  introduceJavaVariable,
  isIntroduceVariableShortcut,
  javaAutoImports,
} from '../../../src/editor'
import { introduceJavaVariableForTemplate } from '../../../src/editor/editing'
import { editorChoicesExtension, editorChoicesState } from '../../../src/editor/intentions/choices'
import { cancelJavaRename, finishJavaRename, javaRenameExtension, javaRenameRanges } from '../../../src/editor/rename-session'
import { createJavaTypeModel } from '../../../src/java-types'
import { planJavaVariableIntroduction } from '../../../src/java-refactor'
import { runEditorCommand, mutableEditorView, javaState, applyUndo } from './helpers'

describe('Introduce Variable', () => {
  it('inserts a var declaration before the containing line and selects its name', () => {
    const source = 'class S {\n    void f() {\n        return compute();\n    }\n}'
    const from = source.indexOf('compute()')
    const to = from + 'compute()'.length
    expect(planJavaVariableIntroduction(createJavaTypeModel(source), from, to)).toMatchObject({ name: 'compute', type: 'var' })

    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: from, head: to } }).state,
      introduceJavaVariable,
    )
    expect(state.doc.toString()).toBe(
      'class S {\n    void f() {\n        var compute = compute();\n        return compute;\n    }\n}',
    )
    const declarationName = state.doc.toString().indexOf('var compute') + 4
    expect(state.selection.main.from).toBe(declarationName)
    expect(state.selection.main.to).toBe(declarationName + 'compute'.length)
  })

  it('keeps indentation when the selection starts at the first code character', () => {
    const source = 'class S {\n    void f() {\n        compute();\n    }\n}'
    const selected = 'compute()'
    const from = source.indexOf(selected)
    const to = from + selected.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: from, head: to } }).state,
      introduceJavaVariable,
    )
    const expected = 'class S {\n    void f() {\n        var compute = compute();\n    }\n}'

    expect(state.doc.toString()).toBe(expected)
    const declarationName = expected.indexOf('var compute') + 4
    expect(state.selection.main.from).toBe(declarationName)
    expect(state.selection.main.to).toBe(declarationName + 'compute'.length)
  })

  it('introduces one variable for an array expression selected with or without its semicolon', () => {
    const expression = 'nums[nums.length - 1]'
    const source = `class S {\n    void f(int[] nums) {\n        ${expression};\n    }\n}`
    const expected = `class S {\n    void f(int[] nums) {\n        int num = ${expression};\n    }\n}`

    for (const suffix of ['', ';']) {
      const from = source.indexOf(expression)
      const to = from + expression.length + suffix.length
      const state = runEditorCommand(
        javaState(source).update({ selection: { anchor: from, head: to } }).state,
        introduceJavaVariable,
      )

      expect(state.doc.toString()).toBe(expected)
      expect(state.doc.toString().match(/int num =/g)).toHaveLength(1)
      expect(state.doc.toString()).not.toContain('\n        num;')
    }
  })

  it('keeps declaration and replacement linked while the name is typed', () => {
    const source = 'class S {\n    void f() {\n        return compute();\n    }\n}'
    const from = source.indexOf('compute()')
    const to = from + 'compute()'.length
    const state = runEditorCommand(
      EditorState.create({ doc: source, selection: { anchor: from, head: to }, extensions: [java(), javaRenameExtension] }),
      introduceJavaVariable,
    )

    expect(javaRenameRanges(state).map((range) => state.sliceDoc(range.from, range.to))).toEqual(['compute', 'compute'])
    expect(state.selection.ranges).toHaveLength(1)

    const renamed = state.update(state.replaceSelection('result')).state
    expect(renamed.doc.toString()).toBe(
      'class S {\n    void f() {\n        var result = compute();\n        return result;\n    }\n}',
    )
  })

  it('uses a value fallback and avoids an existing name', () => {
    const source = 'class S {\n    void f() {\n        int value = 0;\n        return left + right;\n    }\n}'
    const from = source.indexOf('left + right')
    const to = from + 'left + right'.length
    expect(planJavaVariableIntroduction(createJavaTypeModel(source), from, to)).toMatchObject({ name: 'value2' })
  })

  it('introduces a variable for nested arguments and array initializers', () => {
    const source = [
      'import static org.assertj.core.api.Assertions.assertThat;',
      'class S {',
      '    void f() {',
      '        assertThat(uniformArray(new int[]{2, 3})).isTrue();',
      '    }',
      '}',
    ].join('\n')
    const selected = 'uniformArray(new int[]{2, 3})'
    const from = source.indexOf(selected)
    const to = from + selected.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: from, head: to } }).state,
      introduceJavaVariable,
    )
    const expected = [
      'import static org.assertj.core.api.Assertions.assertThat;',
      'class S {',
      '    void f() {',
      '        var uniformArray = uniformArray(new int[]{2, 3});',
      '        assertThat(uniformArray).isTrue();',
      '    }',
      '}',
    ].join('\n')

    expect(state.doc.toString()).toBe(expected)
    const declarationName = expected.indexOf('var uniformArray') + 4
    expect(state.selection.main.from).toBe(declarationName)
    expect(state.selection.main.to).toBe(declarationName + 'uniformArray'.length)
  })

  it('rejects empty, multiline, and non-expression selections', () => {
    const source = 'class S {\n    void f() {\n        return compute();\n    }\n}'
    const types = createJavaTypeModel(source)
    const refusal = { reason: 'Select an expression to introduce a variable.' }
    const expression = source.indexOf('compute()')
    expect(planJavaVariableIntroduction(types, expression, expression)).toEqual(refusal)
    expect(planJavaVariableIntroduction(types, expression, source.indexOf('}', expression) + 1)).toEqual(refusal)
    const declarationName = source.indexOf('f()')
    expect(planJavaVariableIntroduction(types, declarationName, declarationName + 1)).toEqual(refusal)
  })

  it('matches only Ctrl/Command+Option+V', () => {
    const base = { code: 'KeyV', shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }
    expect(isIntroduceVariableShortcut({ ...base, ctrlKey: true })).toBe(true)
    expect(isIntroduceVariableShortcut({ ...base, metaKey: true })).toBe(true)
    expect(isIntroduceVariableShortcut(base)).toBe(false)
    expect(isIntroduceVariableShortcut({ ...base, ctrlKey: true, metaKey: true })).toBe(false)
    expect(isIntroduceVariableShortcut({ ...base, ctrlKey: true, shiftKey: true })).toBe(false)
    expect(isIntroduceVariableShortcut({ ...base, ctrlKey: true, code: 'KeyC' })).toBe(false)
  })

  it('declares an inferred type and names element reads by type', () => {
    const source = `class S {
    void f(String s, List<Integer> list, Map<Integer, PriorityQueue<Character>> map) {
        use(s.charAt(0), list.get(0), map.get(1), s.length(), map.size(), helper());
    }
}`
    const cases: Array<[string, string]> = [
      ['s.charAt(0)', 'char c = s.charAt(0);'],
      ['list.get(0)', 'Integer i = list.get(0);'],
      ['map.get(1)', 'PriorityQueue<Character> priorityQueue = map.get(1);'],
      ['s.length()', 'int length = s.length();'],
      ['map.size()', 'int size = map.size();'],
      ['helper()', 'var helper = helper();'],
    ]
    for (const [expression, declaration] of cases) {
      const from = source.indexOf(expression)
      const state = runEditorCommand(
        javaState(source).update({ selection: { anchor: from, head: from + expression.length } }).state,
        introduceJavaVariable,
      )
      const text = state.doc.toString()
      expect(text).toContain(`        ${declaration}\n`)
      const name = declaration.split(' = ')[0]!.split(' ').at(-1)!
      expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe(name)
    }
  })

  it('infers a call at the caret after its closing parenthesis or semicolon', () => {
    const expression = 'Math.max(0, 1)'
    const source = `class S {
    void f() {
        ${expression};${' '.repeat(3)}
    }
}`
    const expressionFrom = source.indexOf(expression)
    const positions = [
      expressionFrom + expression.length,
      expressionFrom + expression.length + 1,
      expressionFrom + expression.length + 4,
    ]

    for (const position of positions) {
      const state = runEditorCommand(
        javaState(source).update({ selection: { anchor: position } }).state,
        introduceJavaVariable,
      )
      expect(state.doc.toString()).toBe(`class S {
    void f() {
        int max = ${expression};${' '.repeat(3)}
    }
}`)
    }
  })

  it.each([
    ['Map<Integer, Integer>', 'Collection<Integer>'],
    ['HashMap<String, List<Integer>>', 'Collection<List<Integer>>'],
    ['java.util.TreeMap<String, ? extends Number>', 'Collection<? extends Number>'],
    ['Map<String, ? super Integer>', 'Collection<? super Integer>'],
    ['Map', 'Collection'],
    ['CustomMap<Integer, Integer>', 'var'],
    ['Unknown', 'var'],
  ])('introduces the values of %s with type %s', (mapType, resultType) => {
    const expression = 'map.values()'
    const source = `class S {
    void f(${mapType} map) {
        ${expression};
    }
}`
    const from = source.indexOf(expression)
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: from + expression.length } }).state,
      introduceJavaVariable,
    )

    expect(state.doc.toString()).toContain(`${resultType} values = ${expression};`)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('values')
  })

  it.each([
    ['map.values()', 'Collection<Integer>', 'Collection'],
    ['map.values().stream().collect(Collectors.toSet())', 'Set<Integer>', 'Set'],
  ])('imports the type of %s and keeps its declaration and usage selected in one undoable edit', (expression, type, imported) => {
    const source = `import java.util.HashMap;
import java.util.Map;

class S {
    int[] validArrangement(int[][] pairs) {
        Map<Integer, Integer> map = new HashMap<>();
        for (int[] pair : pairs) {
            map.put(pair[0], pair[1]);
        }
        consume(${expression});
        return null;
    }
}`
    const from = source.indexOf(expression)
    const initial = EditorState.create({
      doc: source,
      extensions: [java(), history(), javaAutoImports, javaRenameExtension],
    })
    const state = runEditorCommand(
      initial.update({ selection: { anchor: from, head: from + expression.length } }).state,
      introduceJavaVariable,
    )
    const transformed = state.doc.toString()

    expect(transformed).toContain(`import java.util.${imported};`)
    expect(transformed).toContain(`        ${type} values = ${expression};\n        consume(values);`)
    expect(javaRenameRanges(state).map((range) => state.sliceDoc(range.from, range.to))).toEqual(['values', 'values'])
    expect(applyUndo(state).state.doc.toString()).toBe(source)
  })

  it.each([
    ['Map<Integer, Integer>', 'map.values().stream().collect(Collectors.toSet())', 'Set<Integer>'],
    ['HashMap<String, List<Integer>>', 'map.values().stream().collect(Collectors.toSet())', 'Set<List<Integer>>'],
    ['java.util.Map<String, Integer>', 'map.values().parallelStream().collect(java.util.stream.Collectors.toSet())', 'Set<Integer>'],
    ['Map<String, ? extends Number>', 'map.values().stream().collect(Collectors.toSet())', 'Set<? extends Number>'],
    ['Map<String, ? super Integer>', 'map.values().stream().collect(Collectors.toSet())', 'Set<? super Integer>'],
    ['Map', 'map.values().stream().collect(Collectors.toSet())', 'Object'],
    ['CustomMap<String, Integer>', 'map.values().stream().collect(Collectors.toSet())', 'var'],
    ['Map<String, Integer>', 'map.values().stream().collect(customCollector())', 'var'],
    ['Map<String, Integer>', 'map.values().stream().collect(CustomCollectors.toSet())', 'var'],
    ['Map<String, Integer>', 'map.values().stream().collect(Collectors.toSet(1))', 'var'],
    ['Map<String, Integer>', 'map.values().stream().map(v -> v.toString()).collect(Collectors.toSet())', 'Set<String>'],
  ])('infers %s collected with %s as %s', (mapType, expression, expectedType) => {
    const source = `class S {
    void f(${mapType} map) {
        ${expression};
    }
}`
    const from = source.indexOf(expression)
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: from + expression.length } }).state,
      introduceJavaVariable,
    )
    expect(state.doc.toString()).toContain(`${expectedType} values = ${expression};`)
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe('values')
  })

  it.each([
    ['import other.Collectors;\n', '', 'var'],
    ['', '    static class Collectors { static Object toSet() { return null; } }\n', 'Object'],
    ['', '    Object Collectors;\n', 'var'],
  ])('keeps collector type inference conservative for shadowed names', (imports, member, type) => {
    const expression = 'map.values().stream().collect(Collectors.toSet())'
    const source = `${imports}class S {
${member}    void f(Map<Integer, Integer> map) {
        ${expression};
    }
}`
    const from = source.indexOf(expression)
    expect(planJavaVariableIntroduction(createJavaTypeModel(source), from, from + expression.length)).toMatchObject({ type })
  })

  it('keeps an enclosing call together when the caret follows it', () => {
    const expression = 'consume(Math.max(0, 1))'
    const source = `class S {
    void f() {
        ${expression};
    }
}`
    const position = source.indexOf(expression) + expression.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      introduceJavaVariable,
    )

    expect(state.doc.toString()).toBe(`class S {
    void f() {
        var consume = ${expression};
    }
}`)
  })

  it.each([
    ['a comment', 'class S { void f() { // Math.m|ax(0, 1);\n } }'],
    ['a name that is no value yet', 'class S { void f() { value|; } }'],
    ['an empty statement', 'class S { void f() { ;| } }'],
  ])('reports that %s holds no expression and changes nothing', (_, marked) => {
    const position = marked.indexOf('|')
    const source = marked.replace('|', '')
    const harness = mutableEditorView(javaState(source).update({ selection: { anchor: position } }).state)
    const errors: string[] = []

    expect(introduceJavaVariable(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual(['Select an expression to introduce a variable.'])
    expect(harness.state().doc.toString()).toBe(source)
  })
})

describe('Introduce Variable at a caret', () => {
  const before = 'class S {\n    void use(int value) { }\n    int f(int n) {\n'

  function editorAt(body: string, extensions: Extension = []) {
    const marked = `${before}${body}    }\n}`
    const { view, state } = mutableEditorView(EditorState.create({
      doc: marked.replace('|', ''),
      selection: { anchor: marked.indexOf('|') },
      extensions: [java(), history(), javaRenameExtension, editorChoicesExtension, extensions],
    }))
    const errors: string[] = []
    expect(introduceJavaVariable(view, (message) => errors.push(message))).toBe(true)
    return {
      state,
      errors,
      body: () => state().sliceDoc(before.length, state().doc.length - '    }\n}'.length),
      labels: () => state().field(editorChoicesState)?.choices.map(({ label }) => label),
      press: (key: string) => runScopeHandlers(view, {
        key, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false,
      } as KeyboardEvent, 'editor'),
      type: (text: string) => view.dispatch({ ...state().replaceSelection(text), userEvent: 'input.type' }),
    }
  }

  it('asks for the expression and its occurrences, then renames all of them as one undo step', () => {
    const editor = editorAt('        use(n + |1);\n        return n + 1;\n')
    expect(editor.labels()).toEqual(['1', 'n + 1'])
    editor.press('ArrowDown')
    editor.press('Enter')
    expect(editor.labels()).toEqual(['Replace this occurrence only', 'Replace all 2 occurrences'])
    editor.press('ArrowDown')
    editor.press('Enter')
    expect(editor.labels()).toBeUndefined()
    editor.type('next')
    editor.press('Enter')

    expect(editor.body()).toBe('        int next = n + 1;\n        use(next);\n        return next;\n')
    const undone = applyUndo(editor.state()).state
    expect(undone.sliceDoc(before.length)).toBe('        use(n + 1);\n        return n + 1;\n    }\n}')
  })

  it('opens no popup for one expression that occurs once', () => {
    const editor = editorAt('        return n + 1;|\n')
    expect(editor.labels()).toBeUndefined()
    expect(editor.body()).toBe('        int i = n + 1;\n        return i;\n')
  })

  it('leaves a read-only document alone', () => {
    const editor = editorAt('        return n + 1;|\n', EditorState.readOnly.of(true))
    expect(editor.labels()).toBeUndefined()
    expect(editor.body()).toBe('        return n + 1;\n')
  })
})

describe('Introduce Variable for a template key', () => {
  function expand(marked: string) {
    const doc = marked.replace(/[«»]/g, '')
    const from = marked.indexOf('«')
    const { view, state } = mutableEditorView(EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('.var') + 4 },
      extensions: [java(), history(), javaAutoImports, javaRenameExtension, editorChoicesExtension],
    }))
    const errors: string[] = []
    const handled = introduceJavaVariableForTemplate(
      view, { from, to: marked.indexOf('»') - 1 }, doc.indexOf('.var') + 4, (message) => errors.push(message),
    )
    return { view, state, errors, handled, doc }
  }

  it('removes the key, imports the type, and names the variable as one undo step', () => {
    const { state, handled, doc } = expand('class S {\n    void f(Map<Integer, Integer> map) {\n        «map.values()».var\n    }\n}')
    expect(handled).toBe(true)
    expect(state().doc.toString()).toBe(
      'import java.util.Collection;\nimport java.util.Map;\n\nclass S {\n    void f(Map<Integer, Integer> map) {\n        Collection<Integer> values = map.values();\n    }\n}',
    )
    expect(javaRenameRanges(state())?.map(({ from, to }) => state().sliceDoc(from, to))).toEqual(['values'])
    expect(applyUndo(state()).state.doc.toString()).toBe(doc)
  })

  it('asks which occurrences to replace, marked where they are while the key is still there', () => {
    const { view, state } = expand('class S {\n    void f(int n) {\n        use(«n + 1».var, n + 1);\n    }\n}')
    const all = state().field(editorChoicesState)!.choices[1]
    expect(all.highlights!.map(({ from, to }) => state().sliceDoc(from, to))).toEqual(['n + 1', 'n + 1'])
    all.run(view)
    expect(state().doc.toString()).toBe('class S {\n    void f(int n) {\n        int i = n + 1;\n        use(i, i);\n    }\n}')
  })

  it.each([
    ['«deque.poll()».var', 'int[] cur = deque.poll();|'],
    ['«deque.poll()».var;', 'int[] cur = deque.poll();|'],
    ['if (n > 0) «deque.poll()».var;', 'if (n > 0) {\n            int[] cur = deque.poll();|\n        }'],
    ['use(«deque.poll()».var);', 'int[] cur| = deque.poll();\n        use(cur);'],
  ])('leaves the cursor behind the declaration that a whole statement became in %s', (before, after) => {
    const method = (body: string) => `class S {\n    void f(Deque<int[]> deque, int n) {\n        ${body}\n    }\n}`
    const { view, state, handled } = expand(method(before))
    expect(handled).toBe(true)
    view.dispatch(state().replaceSelection('cur'))
    expect(finishJavaRename(view)).toBe(true)
    const { main } = state().selection
    const text = state().doc.toString()
    expect(main.empty).toBe(true)
    expect(`${text.slice(0, main.head)}|${text.slice(main.head)}`).toBe(`import java.util.Deque;\n\n${method(after)}`)
  })

  it('leaves the cursor in the name after Escape', () => {
    const { view, state } = expand('class S {\n    void f(int[] nums) {\n        «nums.clone()».var\n    }\n}')
    expect(cancelJavaRename(view)).toBe(true)
    expect(state().sliceDoc(0, state().selection.main.head)).toMatch(/\n {8}int\[\] \w+$/)
  })

  it('leaves the key when the expression is refused', () => {
    const { state, handled, errors, doc } = expand('class S {\n    void f(int n) {\n        while («n > 0».var) n--;\n    }\n}')
    expect(handled).toBe(false)
    expect(errors).toEqual(['The loop can change the value of the expression, so it cannot be evaluated once before the loop.'])
    expect(state().doc.toString()).toBe(doc)
  })
})

describe('Extract Method command', () => {
  function open(marked: string, ...extensions: Extension[]) {
    const [anchor, head] = marked.includes('«') ? [marked.indexOf('«'), marked.indexOf('»') - 1] : [marked.indexOf('|'), marked.indexOf('|')]
    const doc = marked.replace(/[«»|]/g, '')
    const { view, state } = mutableEditorView(EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [java(), history(), javaAutoImports, javaRenameExtension, editorChoicesExtension, ...extensions],
    }))
    const errors: string[] = []
    expect(extractJavaMethod(view, (message) => errors.push(message))).toBe(true)
    return { view, state, errors, doc }
  }
  const names = (state: EditorState) => javaRenameRanges(state)?.map(({ from, to }) => state.sliceDoc(from, to))

  it('extracts a selected array expression and names the method in both places', () => {
    const { state, errors, doc } = open(`class S {
    int f(int[] nums) {
        return «nums[nums.length - 1]»;
    }
}`)
    expect(errors).toEqual([])
    expect(state().doc.toString()).toBe(`class S {
    int f(int[] nums) {
        return extracted(nums);
    }

    private int extracted(int[] nums) {
        return nums[nums.length - 1];
    }
}`)
    expect(names(state())).toEqual(['extracted', 'extracted'])
    const { main, ranges } = state().selection
    expect(ranges).toHaveLength(1)
    expect(state().sliceDoc(main.from, main.to + 6)).toBe('extracted(nums)')
    expect(applyUndo(state()).state.doc.toString()).toBe(doc)
  })

  it('imports a type that only the method names', () => {
    const { state, doc } = open('class S {\n    void f(Map<Integer, Integer> map) {\n        for (var entry : map.entrySet()) {\n            «int key = entry.getKey();\n            int value = entry.getValue();»\n        }\n    }\n}')
    expect(state().doc.toString()).toBe(`import java.util.Map;

class S {
    void f(Map<Integer, Integer> map) {
        for (var entry : map.entrySet()) {
            extracted(entry);
        }
    }

    private void extracted(Map.Entry<Integer, Integer> entry) {
        int key = entry.getKey();
        int value = entry.getValue();
    }
}`)
    expect(names(state())).toEqual(['extracted', 'extracted'])
    expect(applyUndo(state()).state.doc.toString()).toBe(doc)
  })

  it('reports an invalid no-cursor selection without changing the document', () => {
    const { state, errors, doc } = open('class S {\n    void f() {| }\n}')
    expect(errors).toEqual(['Select an expression or complete statements to extract a method.'])
    expect(state().doc.toString()).toBe(doc)
  })

  it('does nothing in a read-only document', () => {
    const { state, errors, doc } = open('class S {\n    int f(int n) { return «n + 1»; }\n}', EditorState.readOnly.of(true))
    expect(errors).toEqual([])
    expect(state().doc.toString()).toBe(doc)
  })

  it('infers a complete expression statement at the caret after `)` or `;`', () => {
    for (const statement of ['Math.max(0, 1)|;   ', 'Math.max(0, 1);|   ', 'Math.max(0, 1);   |']) {
      const { state, errors } = open(`class S {\n    void f() {\n        ${statement}\n    }\n}`)
      expect(errors).toEqual([])
      expect(state().doc.toString()).toContain('extracted();')
      expect(state().doc.toString()).toContain('private void extracted() {\n        Math.max(0, 1);\n    }')
    }
  })

  it('uses the expression inside a return statement when the caret follows the call', () => {
    const { state } = open('class S {\n    int compute(int value) { return value + 1; }\n    int f() {\n        return compute(1);|\n    }\n}')
    expect(state().doc.toString()).toContain('return extracted();')
    expect(state().doc.toString()).toContain('private int extracted()')
  })

  it('falls back to the complete statement when an enclosing call has no known return type', () => {
    const { state } = open('class S {\n    void f() {\n        consume(Math.max(0, 1))|;\n    }\n}')
    expect(state().doc.toString()).toContain('extracted();')
    expect(state().doc.toString()).toContain('private void extracted() {\n        consume(Math.max(0, 1));\n    }')
  })

  it('asks which expression around the caret to extract', () => {
    const { view, state } = open('class S {\n    int f(int[] nums, int i) {\n        return nums[i |+ 1] * 2;\n    }\n}')
    const { title, choices } = state().field(editorChoicesState)!
    expect(title).toBe('Expressions')
    expect(choices.map(({ label }) => label)).toEqual(['i + 1', 'nums[i + 1]', 'nums[i + 1] * 2'])
    choices[1].run(view)
    expect(state().doc.toString()).toContain('return extracted(nums, i) * 2;')
  })

  it('does nothing for a caret inside a comment', () => {
    const { state, errors, doc } = open('class S { void f() { /* Math.m|ax(0, 1); */ } }')
    expect(errors).toEqual(['Select an expression or complete statements to extract a method.'])
    expect(state().doc.toString()).toBe(doc)
  })

  it('offers the literal for a caret inside a string', () => {
    const { state } = open('class S {\n    void f() {\n        String text = "Math.m|ax(0, 1);";\n    }\n}')
    expect(state().doc.toString()).toContain('String text = getText();')
  })
})

describe('Inline Field command', () => {
  const source = `class S {
    private static final int MOD = 7;
    int f(int value) { return value % MOD + MOD; }
}`

  it('inlines every usage and removes the field in one undoable transaction', () => {
    const position = source.lastIndexOf('MOD')
    const initial = EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), history()],
    })
    const harness = mutableEditorView(initial)
    const errors: string[] = []

    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([])
    const updated = harness.state()
    expect(updated.doc.toString()).not.toContain('MOD')
    expect(updated.doc.toString()).not.toContain('private static final')
    expect(updated.doc.toString()).toContain('return value % 7 + 7;')
    expect(updated.selection.main.head).toBe(updated.doc.toString().lastIndexOf('7'))
    const undone = applyUndo(updated)
    expect(undone.handled).toBe(true)
    expect(undone.state.doc.toString()).toBe(source)
    expect(undone.state.selection.main.head).toBe(position)
    expect(applyUndo(undone.state).handled).toBe(false)
  })

  it('accepts an exact field-name selection at its declaration', () => {
    const position = source.indexOf('MOD')
    const harness = mutableEditorView(javaState(source).update({
      selection: { anchor: position, head: position + 3 },
    }).state)
    const errors: string[] = []
    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([])
    expect(harness.state().doc.toString()).not.toContain('MOD')
    expect(harness.state().selection.main.empty).toBe(true)
  })

  it('reports a planner failure without changing the document', () => {
    const harness = mutableEditorView(javaState(source).update({
      selection: { anchor: source.indexOf('value') },
    }).state)
    const errors: string[] = []
    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeTruthy()
    expect(harness.state().doc.toString()).toBe(source)
  })

  it('rejects multiple selections and preserves read-only documents', () => {
    const position = source.indexOf('MOD')
    const multiple = mutableEditorView(javaState(source, true).update({
      selection: EditorSelection.create([EditorSelection.cursor(position), EditorSelection.cursor(source.lastIndexOf('MOD'))]),
    }).state)
    const errors: string[] = []
    expect(inlineJavaField(multiple.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual(['Select one variable or method to inline.'])
    expect(multiple.state().doc.toString()).toBe(source)

    const readOnly = mutableEditorView(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), EditorState.readOnly.of(true)],
    }))
    expect(inlineJavaField(readOnly.view, (message) => errors.push(message))).toBe(true)
    expect(readOnly.state().doc.toString()).toBe(source)
    expect(errors).toHaveLength(1)
  })
})

describe('the cursor after inlining', () => {
  it.each([
    ['at the use it was on', 'int a = 7; use(a); use(|a);', 'use(7); use(|7);'],
    ['at the first use when it was on the declaration', 'int |a = 7; use(a); use(a);', 'use(|7); use(7);'],
  ])('is %s', (_, before, after) => {
    const marked = `class S {\n    void f() {\n        ${before}\n    }\n}`
    const harness = mutableEditorView(javaState(marked.replace('|', '')).update({ selection: { anchor: marked.indexOf('|') } }).state)
    expect(inlineJavaField(harness.view)).toBe(true)
    const text = harness.state().doc.toString()
    const { head } = harness.state().selection.main
    expect(`${text.slice(0, head)}|${text.slice(head)}`).toContain(after)
  })
})

describe('Inline method command', () => {
  const marked = (members: string): string => `class S {\n${members}\n}`
  const open = (text: string) => mutableEditorView(EditorState.create({
    doc: text.replace('|', ''), selection: { anchor: text.indexOf('|') }, extensions: [java(), history()],
  }))
  const show = ({ doc, selection: { main: { head } } }: EditorState): string => `${doc.sliceString(0, head)}|${doc.sliceString(head)}`

  it.each([
    ['the declaration', '    int f() {\n        return up(1) + up(2);\n    }\n\n    int |up(int k) {\n        return k + 1;\n    }',
      '    int f() {\n        return |1 + 1 + (2 + 1);\n    }'],
    ['a call', '    void f() {\n        log(1);\n        lo|g(2);\n    }\n\n    void log(int k) {\n        int n = k * k;\n        print(n, n);\n    }',
      '    void f() {\n        int n = 1 * 1;\n        print(n, n);\n        |int n2 = 2 * 2;\n        print(n2, n2);\n    }'],
  ])('replaces every call from %s in one undo step', (_label, before, after) => {
    const { view, state } = open(marked(before))
    const original = state()
    const errors: string[] = []
    expect(inlineJavaField(view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([])
    expect(show(state())).toBe(marked(after))
    const undone = applyUndo(state())
    expect(show(undone.state)).toBe(show(original))
    expect(applyUndo(undone.state).handled).toBe(false)
  })

  it('keeps what is typed next out of the undo step', () => {
    const { view, state } = open(marked('    int f() {\n        int |k = 1;\n        return k;\n    }'))
    expect(inlineJavaField(view)).toBe(true)
    const inlined = show(state())
    view.dispatch(state().update(state().replaceSelection('2'), { userEvent: 'input.type' }))
    expect(show(state())).not.toBe(inlined)
    expect(show(applyUndo(state()).state)).toBe(inlined)
  })

  it('reports why a call cannot be replaced and changes nothing', () => {
    const text = marked('    int f() {\n        return up(1);\n    }\n\n    int |up(int k) {\n        return k > 3 ? k : up(k + 1);\n    }')
    const { view, state } = open(text)
    const errors: string[] = []
    expect(inlineJavaField(view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual(['up calls itself on line 7.'])
    expect(show(state())).toBe(text)
  })
})

describe('Inline local variable command', () => {
  it.each([
    ['1_000_000_007', '1_000_000_007'],
    ['(int) 1e9 + 7', '((int) 1e9 + 7)'],
  ])('inlines local MOD = %s and all usages with one undo', (initializer, expected) => {
    const source = `class S {
    long maxSum(int[] nums) {
        final int MOD = ${initializer};
        long res = 0;
        for (int value : nums) {
            res = (res + value) % MOD;
        }
        return res % MOD;
    }
}`
    for (const position of [source.indexOf('MOD'), source.lastIndexOf('MOD')]) {
      const initial = EditorState.create({
        doc: source,
        selection: { anchor: position },
        extensions: [java(), history()],
      })
      const harness = mutableEditorView(initial)
      const errors: string[] = []

      expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
      expect(errors).toEqual([])
      const updated = harness.state()
      expect(updated.doc.toString()).not.toContain('MOD')
      expect(updated.doc.toString()).not.toContain('final int')
      expect(updated.doc.toString()).toContain(`res = (res + value) % ${expected};`)
      expect(updated.doc.toString()).toContain(`return res % ${expected};`)
      const undone = applyUndo(updated)
      expect(undone.handled).toBe(true)
      expect(undone.state.doc.toString()).toBe(source)
      expect(undone.state.selection.main.head).toBe(position)
      expect(applyUndo(undone.state).handled).toBe(false)
    }
  })
})

describe('Inline local variable with a stable field dependency', () => {
  it('inlines every a read while retaining MOD and supports one undo', () => {
    const source = `class S {
    final int MOD=(int)1e9+7;
    int maxSum() {
        int a = MOD + 1;
        int b=a+MOD-1;
        return a;
    }
}`
    for (const position of [source.indexOf('a ='), source.lastIndexOf('a;')]) {
      const harness = mutableEditorView(EditorState.create({
        doc: source,
        selection: { anchor: position },
        extensions: [java(), history()],
      }))
      const errors: string[] = []

      expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
      expect(errors).toEqual([])
      const updated = harness.state()
      expect(updated.doc.toString()).not.toMatch(/\ba\b/)
      expect(updated.doc.toString()).toContain('final int MOD=(int)1e9+7;')
      expect(updated.doc.toString()).toContain('int b=MOD + 1+MOD-1;')
      expect(updated.doc.toString()).toContain('return MOD + 1;')
      expect(updated.doc.toString()).not.toContain('((int) (MOD + 1))')
      const undone = applyUndo(updated)
      expect(undone.handled).toBe(true)
      expect(undone.state.doc.toString()).toBe(source)
      expect(undone.state.selection.main.head).toBe(position)
      expect(applyUndo(undone.state).handled).toBe(false)
    }
  })
})

describe('Inline command with incomplete Java source', () => {
  it('inlines a valid local despite an unrelated incomplete method and preserves undo', () => {
    const malformed = '    void unfinished() { int broken = ; }'
    const source = `class S {
    int f() {
        int a = 7;
        int b = a + 1;
        return a;
    }
${malformed}
}`
    const position = source.indexOf('a =')
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), history()],
    }))
    const errors: string[] = []

    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([])
    const updated = harness.state()
    expect(updated.doc.toString()).not.toMatch(/\ba\b/)
    expect(updated.doc.toString()).toContain('int b = 7 + 1;')
    expect(updated.doc.toString()).toContain('return 7;')
    expect(updated.doc.toString().slice(updated.doc.toString().indexOf(malformed))).toBe(`${malformed}\n}`)
    const undone = applyUndo(updated)
    expect(undone.handled).toBe(true)
    expect(undone.state.doc.toString()).toBe(source)
    expect(undone.state.selection.main.head).toBe(position)
    expect(applyUndo(undone.state).handled).toBe(false)
  })

  it('inlines a recognized usage while its surrounding expression is incomplete', () => {
    const source = 'class S { int f() { int a = 7; int b = a + 1; return a + ; } }'
    const harness = mutableEditorView(EditorState.create({
      doc: source,
      selection: { anchor: source.lastIndexOf('a +') },
      extensions: [java(), history()],
    }))
    const errors: string[] = []

    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([])
    expect(harness.state().doc.toString()).not.toMatch(/\ba\b/)
    expect(harness.state().doc.toString()).toContain('int b = 7 + 1; return 7 + ;')
    expect(applyUndo(harness.state()).state.doc.toString()).toBe(source)
  })

  it.each([
    'class S { int f() { int a = 7 + ; return a; } }',
    'class S { int f() { int a 7; return a; } }',
  ])('refuses a malformed declaration or initializer without partially editing: %s', (source) => {
    const position = source.indexOf('int a') + 4
    const initial = EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), history()],
    })
    const harness = mutableEditorView(initial)
    const errors: string[] = []

    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeTruthy()
    expect(harness.state()).toBe(initial)
    expect(harness.state().doc.toString()).toBe(source)
    expect(applyUndo(harness.state()).handled).toBe(false)
  })
})

describe('Inline command with never-written primitive local dependencies', () => {
  it.each([
    { name: 'a', returned: '-1' },
    { name: 'b', returned: 'b' },
  ])('inlines $name with return $returned while keeping unrelated incomplete code', ({ name, returned }) => {
    const malformed = '    void test(){assertThat()}'
    const source = `class S {
    long maxSum() {
        long MOD=1;
        long a=MOD<<40;
        long b=a<<40;
        return ${returned};
    }
${malformed}
}`
    const positions = [source.indexOf(`long ${name}=`) + 5]
    if (name === 'a') positions.push(source.indexOf('a<<40'))
    if (returned === 'b') positions.push(source.indexOf('return b') + 7)
    for (const position of positions) {
      const harness = mutableEditorView(EditorState.create({
        doc: source,
        selection: { anchor: position },
        extensions: [java(), history()],
      }))
      const errors: string[] = []

      expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
      expect(errors).toEqual([])
      const updated = harness.state()
      expect(updated.doc.toString()).not.toMatch(new RegExp(`\\b${name}\\b`))
      expect(updated.doc.toString()).toContain('long MOD=1;')
      if (name === 'a') {
        expect(updated.doc.toString()).toContain('long b=MOD<<40<<40;')
      } else {
        expect(updated.doc.toString()).toContain('long a=MOD<<40;')
        expect(updated.doc.toString()).toContain('return a<<40;')
      }
      expect(updated.doc.toString()).not.toContain('((long)')
      expect(updated.doc.toString().slice(updated.doc.toString().indexOf(malformed))).toBe(`${malformed}\n}`)
      const undone = applyUndo(updated)
      expect(undone.handled).toBe(true)
      expect(undone.state.doc.toString()).toBe(source)
      expect(undone.state.selection.main.head).toBe(position)
      expect(applyUndo(undone.state).handled).toBe(false)
    }
  })
})

describe('Inline command with unused targets', () => {
  it.each([
    {
      source: `class S {
    long maxSum() {
        long MOD=1;
        long a=MOD<<40;
        long b=a<<40;
        return -1;
    }
    void test(){assertThat()}
}`,
      name: 'b',
      reason: 'Variable b is never used.',
    },
    {
      source: 'class S { final int UNUSED = 7; int f() { return 1; } }',
      name: 'UNUSED',
      reason: 'Field UNUSED is never used.',
    },
  ])('keeps unused $name and reports its lack of usages without an undo entry', ({ source, name, reason }) => {
    const position = source.indexOf(name)
    const initial = EditorState.create({
      doc: source,
      selection: { anchor: position, head: position + name.length },
      extensions: [java(), history()],
    })
    const harness = mutableEditorView(initial)
    const errors: string[] = []

    expect(inlineJavaField(harness.view, (message) => errors.push(message))).toBe(true)
    expect(errors).toEqual([reason])
    expect(harness.state()).toBe(initial)
    expect(harness.state().doc.toString()).toBe(source)
    expect(harness.state().selection.main.from).toBe(position)
    expect(harness.state().selection.main.to).toBe(position + name.length)
    expect(applyUndo(harness.state()).handled).toBe(false)
  })
})
