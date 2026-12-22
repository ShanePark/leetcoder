import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import {
  javaIntentionsAt,
  javaIntentionsExtension,
  showJavaIntentions,
} from '../../../src/editor/intentions'
import { editorChoicesState, runSelectedEditorChoice } from '../../../src/editor/intentions/choices'

const screenshot = `import java.util.*;

class Solution {
    public List<String> generateParenthesis(int n) {
        StringBuilder sb = new StringBuilder();
        List<String> answer = new ArrayList<>();
        dfs(answer, sb, 0, n);
        return answer;
    }

    private void dfs(StringBuilder sb, int openCnt, int n) {
        if (sb.length() == n * 2) {
            answer.add(sb.toString());
            return;
        }
    }
}`

const recursiveScreenshot = screenshot.replace('        }\n    }\n}', `        }
        if (openCnt < n) {
            sb.append('(');
            dfs(answer, sb, openCnt + 1, n);
            sb.deleteCharAt(sb.length() - 1);
        }
        if (openCnt > 0) {
            sb.append(')');
            dfs(answer, sb, openCnt - 1, n);
            sb.deleteCharAt(sb.length() - 1);
        }
    }
}`)

function harness(source = screenshot, readOnly = false) {
  let state = EditorState.create({
    doc: source,
    selection: { anchor: source.indexOf('dfs(answer') + 1 },
    extensions: [java(), history(), javaIntentionsExtension, EditorState.readOnly.of(readOnly)],
  })
  const view = {
    get state() { return state },
    dispatch: (spec: Parameters<EditorView['dispatch']>[0]) => { state = state.update(spec).state },
    focus: () => undefined,
  } as unknown as EditorView
  return { view, state: () => state }
}

function actions(source: string) {
  return javaIntentionsAt(source, source.indexOf('dfs(') + 1)
}

describe('Add method parameter intention', () => {
  it('offers the screenshot signature fix on the call, extra argument, and diagnostic line', () => {
    for (const position of [screenshot.indexOf('dfs(answer') + 1, screenshot.indexOf('answer, sb'), screenshot.indexOf('        dfs')]) {
      const [action] = javaIntentionsAt(screenshot, position)
      expect(action?.id).toBe('add-method-parameter')
      expect(action?.label).toBe("Add 'List<String>' as 1st parameter to method 'dfs()'")
      const plan = action!.plan
      const updated = screenshot.slice(0, plan.changes[0].from) + plan.changes[0].insert + screenshot.slice(plan.changes[0].to)
      expect(updated).toBe(screenshot.replace('private void dfs(', 'private void dfs(List<String> answer, '))
      expect(updated.slice(plan.selection.from, plan.selection.to)).toBe('answer')
    }
  })

  it('applies from the menu as one undoable edit while preserving the method body', () => {
    const editor = harness()
    expect(showJavaIntentions(editor.view)).toBe(true)
    expect(editor.state().field(editorChoicesState)?.choices[0]?.label).toBe("Add 'List<String>' as 1st parameter to method 'dfs()'")
    expect(runSelectedEditorChoice(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(screenshot.replace('private void dfs(', 'private void dfs(List<String> answer, '))
    expect(undo(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(screenshot)
  })

  it('handles an extra identifier in the middle, at the end, or in an empty signature', () => {
    for (const [call, signature, expected] of [
      ['sb, answer, n', 'StringBuilder sb, int n', 'StringBuilder sb, List<String> answer, int n'],
      ['sb, n, answer', 'StringBuilder sb, int n', 'StringBuilder sb, int n, List<String> answer'],
      ['answer', '', 'List<String> answer'],
    ]) {
      const source = `import java.util.*; class Solution { void solve(StringBuilder sb, int n, List<String> answer) { dfs(${call}); } private void dfs(${signature}) {} }`
      const [action] = actions(source)
      expect(action?.id).toBe('add-method-parameter')
      const change = action!.plan.changes[0]
      const updated = source.slice(0, change.from) + change.insert + source.slice(change.to)
      expect(updated).toContain(`private void dfs(${expected})`)
      expect(updated.slice(action!.plan.selection.from, action!.plan.selection.to)).toBe('answer')
    }
  })

  it('preserves multiline CRLF signatures', () => {
    const source = screenshot.replace('dfs(StringBuilder sb, int openCnt, int n)', 'dfs(\n        StringBuilder sb,\n        int openCnt,\n        int n\n    )').replace(/\n/g, '\r\n')
    const [action] = actions(source)
    expect(action?.plan.changes[0].insert).toBe('List<String> answer, ')
    const change = action!.plan.changes[0]
    const updated = source.slice(0, change.from) + change.insert + source.slice(change.to)
    expect(updated).toContain('dfs(\r\n        List<String> answer, StringBuilder sb,\r\n')
  })

  it('offers only another method where the signature cannot take the call', () => {
    const offers = (source: string) => actions(source).map(({ label }) => label)
    for (const source of [
      screenshot.replace('dfs(answer, sb, 0, n)', 'dfs(missing, sb, 0, n)'),
      screenshot.replace('dfs(answer, sb, 0, n)', 'dfs(answer, n, 0, n)'),
      screenshot.replace('    private void dfs', '    void dfs(String text) {}\n    private void dfs'),
      // Each parameter this call may have left out is used.
      screenshot.replace('dfs(answer, sb, 0, n)', 'dfs(sb, 0, n)').replace('int openCnt, int n)', 'int openCnt, int n, int step)')
        .replace('n * 2', 'openCnt * n * step'),
      ...['dfs(sb, answer, 0, n);', 'dfs("wrong", sb, 0, n);'].map((extra) => (
        screenshot.replace('            return;', `            ${extra}\n            return;`)
      )),
      ...['this', 'Solution'].map((receiver) => (
        screenshot.replace('        return answer;', `        Object callback = ${receiver}::dfs;\n        return answer;`)
      )),
    ]) expect(offers(source)).toEqual(["Create method 'dfs'"])
    expect(offers(screenshot.replace('dfs(answer, sb, 0, n)', 'other.dfs(answer, sb, 0, n)'))).toEqual([])
    expect(offers(screenshot.replace('dfs(answer, sb, 0, n)', 'dfs(sb, 0, n)'))).toEqual([])
  })

  it('adds no parameter of a type variable that the method does not know', () => {
    const labels = (type: string, method: string) => (
      actions(`class ${type} {\n    ${method} {\n        dfs(1, value);\n    }\n\n    void dfs(int k) { }\n}`).map(({ label }) => label)
    )
    expect(labels('Tree', '<T> void visit(T value)')).toEqual(["Create method 'dfs'"])
    expect(labels('Tree<T>', 'void visit(T value)')).toEqual(["Add 'T' as 2nd parameter to method 'dfs()'", "Create method 'dfs'"])
  })

  it('passes the new argument to calls that still use the old signature', () => {
    const source = `import java.util.*;

class Solution {
    public int[] findSubtreeSizes(int[] parent, String s) {
        Node[] nodes = new Node[parent.length];
        int[] answer = new int[parent.length];
        dfs(nodes[0], answer);
        return answer;
    }

    private int dfs(Node node) {
        int sum = 1;
        for (Node child : node.children.values()) {
            sum += dfs(child);
        }
        return sum;
    }

    class Node {
        Map<Character, Node> children = new HashMap<>();
    }
}`
    const [action] = javaIntentionsAt(source, source.indexOf('dfs(nodes') + 1)
    expect(action?.label).toBe("Add 'int[]' as 2nd parameter to method 'dfs()'")
    expect(action?.detail).toBe('int dfs(Node node, int[] answer)')

    let state = EditorState.create({
      doc: source,
      selection: { anchor: source.indexOf('dfs(nodes') + 1 },
      extensions: [java(), history(), javaIntentionsExtension],
    })
    const view = {
      get state() { return state },
      dispatch: (spec: Parameters<EditorView['dispatch']>[0]) => { state = state.update(spec).state },
      focus: () => undefined,
    } as unknown as EditorView
    expect(showJavaIntentions(view)).toBe(true)
    expect(runSelectedEditorChoice(view)).toBe(true)
    expect(state.doc.toString()).toBe(source
      .replace('private int dfs(Node node)', 'private int dfs(Node node, int[] answer)')
      .replace('sum += dfs(child);', 'sum += dfs(child, answer);'))
    const selection = state.selection.main
    expect(state.doc.sliceString(selection.from, selection.to)).toBe('answer')
    expect(state.doc.sliceString(selection.from - 'int[] '.length, selection.to)).toBe('int[] answer')
    expect(undo(view)).toBe(true)
    expect(state.doc.toString()).toBe(source)
  })

  it('accepts a recursive call that already passes the new argument from a for-each variable', () => {
    const source = `import java.util.*;

class Solution {
    public int[] findSubtreeSizes(int[] parent, String s) {
        Node[] nodes = new Node[parent.length];
        int[] answer = new int[parent.length];
        dfs(nodes[0], answer);
        return answer;
    }

    private int dfs(Node node) {
        int sum = 1;
        for (Node child : node.children.values()) {
            sum += dfs(child, answer);
        }
        return answer[node.index] = sum;
    }

    class Node {
        Map<Character, Node> children = new HashMap<>();
        int index;
    }
}`
    const [action] = javaIntentionsAt(source, source.indexOf('dfs(nodes') + 1)
    expect(action?.label).toBe("Add 'int[]' as 2nd parameter to method 'dfs()'")
    const change = action!.plan.changes[0]
    expect(action!.plan.changes).toHaveLength(1)
    expect(source.slice(0, change.from) + change.insert + source.slice(change.to))
      .toBe(source.replace('private int dfs(Node node)', 'private int dfs(Node node, int[] answer)'))

    const wrongType = source.replace('for (Node child :', 'for (String child :')
    expect(javaIntentionsAt(wrongType, wrongType.indexOf('dfs(nodes') + 1).map(({ id }) => id)).toEqual(['create-method'])
  })

  it('inserts the argument at its position in old-arity calls before and after the method', () => {
    const source = screenshot
      .replace('        return answer;', '        dfs(sb, 1, n);\n        return answer;')
      .replace('            return;', '            dfs(sb, 0, n);\n            return;')
    const editor = harness(source)
    expect(showJavaIntentions(editor.view)).toBe(true)
    expect(runSelectedEditorChoice(editor.view)).toBe(true)
    const updated = editor.state().doc.toString()
    expect(updated).toContain('        dfs(answer, sb, 1, n);\n        return answer;')
    expect(updated).toContain('            dfs(answer, sb, 0, n);\n            return;')
    expect(updated).toContain('private void dfs(List<String> answer, StringBuilder sb, int openCnt, int n)')
    const selection = editor.state().selection.main
    expect(updated.slice(selection.from, selection.to)).toBe('answer')
    expect(updated.slice(selection.from - 'List<String> '.length, selection.from)).toBe('List<String> ')
  })

  it('adds the parameter for the recursive screenshot from the caller or either recursive call', () => {
    const positions = [recursiveScreenshot.indexOf('dfs(answer'), recursiveScreenshot.indexOf('dfs(answer, sb, openCnt +'), recursiveScreenshot.indexOf('dfs(answer, sb, openCnt -')]
    for (const position of positions) {
      const [action] = javaIntentionsAt(recursiveScreenshot, position + 1)
      expect(action?.label).toBe("Add 'List<String>' as 1st parameter to method 'dfs()'")
      const change = action!.plan.changes[0]
      const updated = recursiveScreenshot.slice(0, change.from) + change.insert + recursiveScreenshot.slice(change.to)
      expect(updated).toBe(recursiveScreenshot.replace('private void dfs(', 'private void dfs(List<String> answer, '))
    }
    const editor = harness(recursiveScreenshot)
    expect(showJavaIntentions(editor.view)).toBe(true)
    expect(runSelectedEditorChoice(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toContain('private void dfs(List<String> answer, StringBuilder sb, int openCnt, int n)')
    expect(undo(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(recursiveScreenshot)
  })

  it('allows another resolved caller containing the same extra parameter type', () => {
    const source = screenshot.replace('        return answer;', '        dfs(answer, sb, 1, n);\n        return answer;')
    expect(actions(source)[0]?.id).toBe('add-method-parameter')
  })

  it('preserves read-only documents and dismisses stale menu plans', () => {
    const readOnly = harness(screenshot, true)
    expect(showJavaIntentions(readOnly.view)).toBe(true)
    expect(runSelectedEditorChoice(readOnly.view)).toBe(true)
    expect(readOnly.state().doc.toString()).toBe(screenshot)
    expect(readOnly.state().field(editorChoicesState)).toBeNull()

    const stale = harness()
    expect(showJavaIntentions(stale.view)).toBe(true)
    stale.view.dispatch({ changes: { from: 0, insert: '// changed\n' } })
    expect(runSelectedEditorChoice(stale.view)).toBe(false)
    expect(stale.state().doc.toString()).not.toContain('dfs(List<String> answer')
  })
})
