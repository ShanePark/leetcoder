import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { EditorState } from '@codemirror/state'
import { runScopeHandlers, type EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'

import { documentLoad } from '../../../src/editor/document-load'

import {
  javaIntentionsExtension,
  javaIntentionsAt,
  planJavaMethodCreation,
  showJavaIntentions,
} from '../../../src/editor'
import {
  closeEditorChoices,
  editorChoicesState,
  runSelectedEditorChoice,
} from '../../../src/editor/intentions/choices'
import {
  javaTemplateState,
  nextJavaTemplateField,
  previousJavaTemplateField,
} from '../../../src/editor/intentions/template'

function mutableView(initial: EditorState): { view: EditorView; state: () => EditorState } {
  let state = initial
  const view = {
    get state() {
      return state
    },
    dispatch: (spec: Parameters<EditorView['dispatch']>[0]) => {
      state = state.update(spec).state
    },
    focus: () => undefined,
  } as unknown as EditorView
  return { view, state: () => state }
}

function editorState(source: string, position = source.length): EditorState {
  return EditorState.create({
    doc: source,
    extensions: [java(), history(), javaIntentionsExtension],
    selection: { anchor: position },
  })
}

describe('Java create-method intention planning', () => {
  it('infers the screenshot method from an unresolved call at the line start', () => {
    const source = `class Solution {
    int answer = 0;
    public int averageOfSubtree(TreeNode root) {
        answer = 0;
        int n = dfs(root);
        return answer;
    }
}`
    const lineStart = source.indexOf('        int n')
    const plan = planJavaMethodCreation(source, lineStart)

    expect(plan?.name).toBe('dfs')
    expect(plan?.returnType).toBe('int')
    expect(plan?.parameters).toEqual([{ type: 'TreeNode', name: 'root' }])
    expect(plan?.changes[0].insert).toContain('private int dfs(TreeNode root)')
    expect(plan?.changes[0].insert).toContain('return 0;')
    expect(plan && plan.changes[0].insert.slice(plan.selection.from - plan.changes[0].from, plan.selection.to - plan.changes[0].from)).toBe('0')
  })

  it('infers boolean return and array element parameters in a negated condition', () => {
    const source = `class Solution {
    public boolean isRectangleOverlap(int[] rec1, int[] rec2) {
        if (!isOverval(rec1[0], rec1[2], rec2[0], rec2[2]))
            return false;
        return true;
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('isOverval') + 1)

    expect(plan?.returnType).toBe('boolean')
    expect(plan?.parameters).toEqual([
      { type: 'int', name: 'value' },
      { type: 'int', name: 'value2' },
      { type: 'int', name: 'value3' },
      { type: 'int', name: 'value4' },
    ])
    expect(plan?.changes[0].insert).toContain('private boolean isOverval(int value, int value2, int value3, int value4)')
    expect(plan?.changes[0].insert).toContain('return false;')
  })

  it('does not infer boolean for a call used as a comparison operand', () => {
    const source = `class Solution {
    int solve() {
        if (missing() == 1)
            return 1;
        return 0;
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('missing') + 1)

    expect(plan?.returnType).toBe('int')
    expect(plan?.returnType).not.toBe('boolean')
  })

  it('infers the return and parameter types from a comparison with an array element', () => {
    const source = `class Solution {
    int smallestIndex(int[] nums) {
        for (int i = 0; i < nums.length; i++) {
            if (digitSum(nums[i]) == i) {
                return i;
            }
        }
        return -1;
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('digitSum') + 1)

    expect(plan?.returnType).toBe('int')
    expect(plan?.parameters).toEqual([{ type: 'int', name: 'value' }])
    expect(plan?.changes[0].insert).toContain('private int digitSum(int value)')
    expect(plan?.changes[0].insert).toContain('return 0;')
  })

  it('infers parameter types from generic collection element calls', () => {
    const source = `class Solution {
    int solve(List<List<Integer>> pairs, Map<String, Long> totals, Deque<int[]> stack) {
        for (List<Integer> pair : pairs) {
            union(pair.get(0), pairs.get(1), totals.get("a"), stack.peek(), pairs.size());
        }
        return 0;
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('union') + 1)

    expect(plan?.parameters).toEqual([
      { type: 'int', name: 'i' },
      { type: 'List<Integer>', name: 'pair' },
      { type: 'long', name: 'total' },
      { type: 'int[]', name: 'peek' },
      { type: 'int', name: 'size' },
    ])
  })

  it('names element reads by type and strips the get prefix from getters', () => {
    const source = `class Solution {
    void solve(List<Integer> pair, Map.Entry<String, Integer> entry) {
        union(pair.get(0), pair.get(1), entry.getKey(), entry.getValue());
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('union') + 1)

    expect(plan?.changes[0].insert).toContain('private void union(int i, int i2, String key, int value)')
  })

  it('inserts after the enclosing method instead of inside its body', () => {
    const source = `class Solution {
    int solve(TreeNode root) {
        return dfs(root);
    }

    int later() {
        return 1;
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('dfs') + 1)
    expect(plan).not.toBeNull()
    const updated = source.slice(0, plan!.changes[0].from)
      + plan!.changes[0].insert
      + source.slice(plan!.changes[0].to)
    expect(updated.indexOf('private int dfs')).toBeGreaterThan(updated.indexOf('return dfs(root);'))
    expect(updated.indexOf('private int dfs')).toBeLessThan(updated.indexOf('int later()'))
    expect(updated.slice(updated.indexOf('private int dfs'), updated.indexOf('int later()'))).toContain('\n    }\n')
  })

  it('leaves a blank line before a method created after the enclosing method', () => {
    const source = `class Solution {
    int solve(TreeNode root) {
        return dfs(root);
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('dfs') + 1)
    expect(plan).not.toBeNull()
    const updated = source.slice(0, plan!.changes[0].from)
      + plan!.changes[0].insert
      + source.slice(plan!.changes[0].to)

    expect(updated).toContain('    }\n\n    private int dfs(TreeNode root)')
  })

  it('keeps CRLF line breaks and the return-value selection with the blank line', () => {
    const source = [
      'class Solution {',
      '    int solve(TreeNode root) {',
      '        return dfs(root);',
      '    }',
      '}',
    ].join('\r\n')
    const plan = planJavaMethodCreation(source, source.indexOf('dfs') + 1)
    expect(plan).not.toBeNull()
    const updated = source.slice(0, plan!.changes[0].from)
      + plan!.changes[0].insert
      + source.slice(plan!.changes[0].to)

    expect(updated).toContain('    }\r\n\r\n    private int dfs(TreeNode root)')
    expect(updated.slice(plan!.selection.from, plan!.selection.to)).toBe('0')
  })

  it('inserts before the class close when the call is in a field initializer', () => {
    const source = `class Solution {
    int answer = missing(1);
}`
    const plan = planJavaMethodCreation(source, source.indexOf('missing') + 2)
    expect(plan?.returnType).toBe('int')
    const updated = source.slice(0, plan!.changes[0].from)
      + plan!.changes[0].insert
      + source.slice(plan!.changes[0].to)
    expect(updated).toContain('    private int missing(int value)')
    expect(updated.indexOf('private int missing')).toBeLessThan(updated.lastIndexOf('}'))
  })

  it('infers return expressions and parameter names for common argument forms', () => {
    const source = `class Solution {
    String solve(String text) {
        return missing(text);
    }
}`
    const plan = planJavaMethodCreation(source, source.indexOf('missing') + 1)
    expect(plan?.returnType).toBe('String')
    expect(plan?.parameters).toEqual([{ type: 'String', name: 'text' }])
    expect(plan?.changes[0].insert).toContain('return null;')
  })

  it('does not offer a method for existing, foreign, or trivia calls', () => {
    const source = `class Solution {
    int known(TreeNode root) { return 1; }
    int solve(TreeNode root) {
        known(root);
        other.dfs(root);
        String text = "missing(root)";
        // missing(root)
        return missing(root);
    }
}`
    expect(planJavaMethodCreation(source, source.indexOf('known(root)') + 2)).toBeNull()
    expect(planJavaMethodCreation(source, source.indexOf('other.dfs') + 'other.'.length + 1)).toBeNull()
    expect(planJavaMethodCreation(source, source.indexOf('missing(root)') + 2)).toBeNull()
    const actual = source.lastIndexOf('missing(root)')
    expect(planJavaMethodCreation(source, actual + 2)).not.toBeNull()
  })

  it('creates a method in a same-file class for a call on a typed receiver', () => {
    const source = `public class Solution {
    public int[] findSubtreeSizes(int[] parent, String s) {
        Node[] nodes = new Node[parent.length];
        for (int i = 0; i < parent.length; i++) {
            Node node = new Node();
            nodes[i] = node;
            Node parentNode = nodes[parent[i]];
            parentNode.addChild(node);
        }
        return null;
    }

    class Node {
        List<Node> children = new ArrayList<>();

    }

}`
    const intentions = javaIntentionsAt(source, source.indexOf('addChild') + 2)
    expect(intentions.map((intention) => intention.label)).toEqual(["Create method 'addChild'"])
    const plan = intentions[0]!.plan
    expect(plan.returnType).toBe('void')
    expect(plan.parameters).toEqual([{ type: 'Node', name: 'node' }])
    const updated = source.slice(0, plan.changes[0].from) + plan.changes[0].insert + source.slice(plan.changes[0].to)
    expect(updated).toContain(`    class Node {
        List<Node> children = new ArrayList<>();

        public void addChild(Node node) {
            
        }
    }

}`)
  })

  it('creates a static method for a call on a same-file class name', () => {
    const source = `class Solution {
    int solve() {
        return Helper.make(3);
    }
}

class Helper {
}`
    const plan = planJavaMethodCreation(source, source.indexOf('make') + 1)
    const updated = source.slice(0, plan!.changes[0].from) + plan!.changes[0].insert + source.slice(plan!.changes[0].to)
    expect(updated).toContain(`class Helper {
    public static int make(int value) {
        return 0;
    }
}`)
  })

  it('ignores qualified calls it cannot resolve to a new method in this file', () => {
    const source = `class Solution {
    void solve(List<Node> list, Node[] array, Node node) {
        list.add(node);
        array.clone();
        node.known();
        Math.max(1, 2);
        list.add(missing(node));
    }

    class Node {
        void known() {}
    }
}`
    expect(planJavaMethodCreation(source, source.indexOf('add(node)') + 1)).toBeNull()
    expect(planJavaMethodCreation(source, source.indexOf('clone') + 1)).toBeNull()
    expect(planJavaMethodCreation(source, source.indexOf('known();') + 1)).toBeNull()
    expect(planJavaMethodCreation(source, source.indexOf('max') + 1)).toBeNull()
    const lastLine = source.indexOf('        list.add(missing')
    expect(planJavaMethodCreation(source, lastLine)?.name).toBe('missing')
  })

  it('creates an overload when the same-named method takes a different number of arguments', () => {
    const source = `public class Solution {
    public int[] findSubtreeSizes(int[] parent, String s) {
        Node node = new Node();
        Node parentNode = node;
        parentNode.addChild(node);
        return null;
    }

    class Node {
        List<Node> children = new ArrayList<>();
        Node parent;
        void addChild(Node node, Node parent) {
            this.children.add(node);
        }

    }

}`
    const intentions = javaIntentionsAt(source, source.indexOf('addChild(node)') + 2)
    expect(intentions.map((intention) => intention.label)).toEqual([
      "Create method 'addChild'", "Remove 2nd parameter from method 'addChild()'",
    ])
    const plan = intentions[0]!.plan
    const updated = source.slice(0, plan.changes[0].from) + plan.changes[0].insert + source.slice(plan.changes[0].to)
    expect(updated).toContain(`            this.children.add(node);
        }

        public void addChild(Node node) {
            
        }
    }`)
  })

  it('takes the call under the cursor, then the calls around it, then the nearest on the line', () => {
    const source = `class Solution {
    int solve(int a, int b) {
        return outer(
            first(a), second(b));
    }
}`
    const planned = (text: string, offset = 0) => planJavaMethodCreation(source, source.indexOf(text) + offset)?.name
    expect(planned('first', 2)).toBe('first')
    expect(planned('(b)', 1)).toBe('second')
    expect(planned(', second')).toBe('first')
    expect(planned('return')).toBe('outer')
    expect(planned('            first', 3)).toBe('outer')
  })

  it('skips a call it cannot create for the next one', () => {
    const source = `class Solution {
    int solve(int a) { return Math.max(known(a), missing(a)); }
    int known(int a) { return a; }
}`
    expect(planJavaMethodCreation(source, source.indexOf('return'))?.name).toBe('missing')
    // On a name the cursor means that call and no other.
    expect(planJavaMethodCreation(source, source.indexOf('known'))).toBeNull()
  })

  it('does not offer methods that exist outside the class', () => {
    const inherited = 'class A { void f() { Object type = getClass(); int h = hashCode(); } }'
    expect(planJavaMethodCreation(inherited, inherited.indexOf('getClass'))).toBeNull()
    expect(planJavaMethodCreation(inherited, inherited.indexOf('hashCode'))).toBeNull()
    const outer = 'class A { void help() { } class B { void f() { help(); } } }'
    expect(planJavaMethodCreation(outer, outer.lastIndexOf('help'))).toBeNull()
    const imported = 'import static java.lang.Math.max;\nclass A { int f(int a) { return max(a, 1) + min(a, 1); } }'
    expect(planJavaMethodCreation(imported, imported.lastIndexOf('max'))).toBeNull()
    expect(planJavaMethodCreation(imported, imported.lastIndexOf('min'))?.name).toBe('min')
    const star = 'import static java.lang.Math.*;\nclass A { int f(int a) { return max(a, 1); } }'
    expect(planJavaMethodCreation(star, star.lastIndexOf('max'))).toBeNull()
  })

  it('creates a static method for a call in a static initializer or field', () => {
    for (const source of [
      'class A {\n    static int size = compute(1);\n}',
      'class A {\n    static int size;\n    static { size = compute(1); }\n}',
    ]) expect(planJavaMethodCreation(source, source.indexOf('compute'))?.changes[0].insert).toContain('private static int compute(')
  })

  it('does not create an overload beside a same-named varargs method', () => {
    const source = `class Solution {
    void solve(Node node) {
        node.add(1, 2);
    }

    class Node {
        void add(int... values) {}
    }
}`
    expect(planJavaMethodCreation(source, source.indexOf('add(1') + 1)).toBeNull()
  })

  it('does not add a parameter to a same-named caller method for a qualified call', () => {
    const source = `class Solution {
    void addChild(Node node) {
        Node other = new Node();
        other.addChild(node, 1);
    }

    class Node {
    }
}`
    const intentions = javaIntentionsAt(source, source.indexOf('other.addChild') + 'other.'.length + 1)
    expect(intentions.map((intention) => intention.id)).toEqual(['create-method'])
    expect(intentions[0]!.plan.changes[0].insert).toContain('public void addChild(Node node, int value)')
  })
})

describe('Java intentions menu state and keyboard actions', () => {
  it('opens with create-method selected and Enter applies it as one undoable edit', () => {
    const source = `class Solution {
    int solve(TreeNode root) { return dfs(root); }
}`
    const cursor = source.indexOf('dfs') + 1
    const harness = mutableView(editorState(source, cursor))

    expect(showJavaIntentions(harness.view)).toBe(true)
    const menu = harness.state().field(editorChoicesState, false)
    expect(menu?.selectedIndex).toBe(0)
    expect(menu?.choices[0]?.label).toBe("Create method 'dfs'")
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('private int dfs(TreeNode root)')
    expect(undo(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
  })

  it('says so when there is nothing to offer', () => {
    const source = 'class Solution {\n    int solve(int value) { return value; }\n}'
    const harness = mutableView(editorState(source, source.indexOf('value;')))
    const onError = vi.fn()

    expect(showJavaIntentions(harness.view, onError)).toBe(true)
    expect(onError).toHaveBeenCalledWith('No code actions are available here.')
    expect(harness.state().field(editorChoicesState, false)).toBeNull()
  })

  it('steps through parameter names with Enter after creating a method', () => {
    const source = `class Solution {
    int solve(List<Integer> pair) { return union(pair.get(0), pair.get(1)); }
}`
    const harness = mutableView(editorState(source, source.indexOf('union') + 1))
    const selected = () => {
      const { from, to } = harness.state().selection.main
      return harness.state().sliceDoc(from, to)
    }
    const type = (text: string) => {
      const { from, to } = harness.state().selection.main
      harness.view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } })
    }

    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    expect(selected()).toBe('i')
    expect(harness.state().field(javaTemplateState)?.active).toBe(0)

    type('parent')
    expect(nextJavaTemplateField(harness.view)).toBe(true)
    expect(selected()).toBe('i2')
    expect(previousJavaTemplateField(harness.view)).toBe(true)
    expect(selected()).toBe('parent')
    expect(nextJavaTemplateField(harness.view)).toBe(true)
    type('child')
    expect(nextJavaTemplateField(harness.view)).toBe(true)

    expect(harness.state().doc.toString()).toContain('private int union(int parent, int child) {')
    expect(selected()).toBe('0')
    expect(harness.state().field(javaTemplateState)).toBeNull()
    expect(nextJavaTemplateField(harness.view)).toBe(false)
  })

  it('finishes a void method template on the blank body line', () => {
    const source = `class Solution {
    void solve(int a) {
        union(a);
    }
}`
    const harness = mutableView(editorState(source, source.indexOf('union') + 1))
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toContain('    private void union(int a) {\n        \n    }')

    expect(nextJavaTemplateField(harness.view)).toBe(true)
    const cursor = harness.state().selection.main
    const line = harness.state().doc.lineAt(cursor.head)
    expect(cursor.empty).toBe(true)
    expect(line.text).toBe('        ')
    expect(cursor.head).toBe(line.to)
  })

  it('leaves the parameter template when the cursor moves out of the field', () => {
    const source = `class Solution {
    void solve(int a) { union(a); }
}`
    const harness = mutableView(editorState(source, source.indexOf('union') + 1))
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    expect(harness.state().field(javaTemplateState)).not.toBeNull()

    harness.view.dispatch({ selection: { anchor: 0 } })
    expect(harness.state().field(javaTemplateState)).toBeNull()
    expect(nextJavaTemplateField(harness.view)).toBe(false)
  })

  it('uses Enter and Escape while the menu is open', () => {
    const source = `class Solution {
    int solve(TreeNode root) { return dfs(root); }
}`
    const cursor = source.indexOf('dfs') + 1
    const harness = mutableView(editorState(source, cursor))
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runScopeHandlers(harness.view, {
      key: 'Escape',
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')).toBe(true)
    expect(harness.state().field(editorChoicesState, false)).toBeNull()
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runScopeHandlers(harness.view, {
      key: 'Enter',
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')).toBe(true)
    expect(harness.state().doc.toString()).toContain('private int dfs(TreeNode root)')
  })

  it('closes a stale menu when the source or selection changes', () => {
    const source = `class Solution {
    int solve(TreeNode root) { return dfs(root); }
}`
    const cursor = source.indexOf('dfs') + 1
    const harness = mutableView(editorState(source, cursor))
    expect(showJavaIntentions(harness.view)).toBe(true)
    harness.view.dispatch({ changes: { from: 0, insert: '//' } })
    expect(harness.state().field(editorChoicesState, false)).toBeNull()

    const second = mutableView(editorState(source, cursor))
    expect(showJavaIntentions(second.view)).toBe(true)
    second.view.dispatch({ selection: { anchor: 0 } })
    expect(second.state().field(editorChoicesState, false)).toBeNull()
    expect(closeEditorChoices(second.view)).toBe(false)
  })

  it('leaves a read-only document unchanged when applying an open action', () => {
    const source = `class Solution {
    int solve(TreeNode root) { return dfs(root); }
}`
    const cursor = source.indexOf('dfs') + 1
    const state = EditorState.create({
      doc: source,
      extensions: [java(), history(), EditorState.readOnly.of(true), javaIntentionsExtension],
      selection: { anchor: cursor },
    })
    const harness = mutableView(state)
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(source)
    expect(harness.state().field(editorChoicesState, false)).toBeNull()
  })

  it('returns no action for an unsupported cursor', () => {
    const source = 'class Solution { int solve() { return 1; } }'
    expect(javaIntentionsAt(source, source.indexOf('solve'))).toEqual([])
  })

  it('lists every action at the cursor, fixes first', () => {
    const source = `class Solution {
    int solve(int n) {
        if (check(n) == true) return 1;
        return 0;
    }
}`
    const harness = mutableView(editorState(source, source.indexOf('if')))
    expect(showJavaIntentions(harness.view)).toBe(true)
    const labels = harness.state().field(editorChoicesState, false)!.choices.map((choice) => choice.label)
    expect(labels[0]).toBe("Create method 'check'")
    expect(labels).toContain("Invert 'if' condition")
    expect(labels).toContain("Add braces to 'if' statement")
  })

  it('works with selected text and undoes an action apart from the typing around it', () => {
    const source = `class Solution {
    int solve(int a) { return dfs(a); }
}`
    const state = editorState(source).update({
      selection: { anchor: source.indexOf('dfs'), head: source.indexOf('dfs') + 3 },
    }).state
    const harness = mutableView(state)
    harness.view.dispatch({ changes: { from: 0, insert: '/' }, userEvent: 'input.type' })
    expect(showJavaIntentions(harness.view)).toBe(true)
    expect(runSelectedEditorChoice(harness.view)).toBe(true)
    const created = harness.state().doc.toString()
    const field = harness.state().selection.main
    harness.view.dispatch({ changes: { from: field.from, to: field.to, insert: 'x' }, userEvent: 'input.type' })
    expect(undo(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(created)
    expect(undo(harness.view)).toBe(true)
    expect(harness.state().doc.toString()).toBe(`/${source}`)
  })

  it('ends the parameter template when another document is loaded', () => {
    const source = `class Solution {
    void solve(int a) { union(a); }
}`
    const harness = mutableView(editorState(source, source.indexOf('union')))
    showJavaIntentions(harness.view)
    runSelectedEditorChoice(harness.view)
    expect(harness.state().field(javaTemplateState)).not.toBeNull()
    harness.view.dispatch({ effects: [], annotations: documentLoad.of(true) })
    expect(harness.state().field(javaTemplateState)).toBeNull()
  })
})
