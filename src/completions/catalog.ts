import type { Completion } from '@codemirror/autocomplete'
import type { ChangeSpec, EditorState } from '@codemirror/state'
import { javaTypeModel } from '../editor/type-model'
import { applyJavaCall } from './accept'
import { importInsertion } from './imports'
import { insertJavaTemplate } from './template-insertion'
import { linkedSnippet } from './templates'

/** The static import of `assertThat`, unless something here has the name already. */
function assertThatImport(state: EditorState, position: number): ChangeSpec {
  if (javaTypeModel(state).methodsVisibleAt(position).some(({ name }) => name === 'assertThat')) return []
  return importInsertion(state.doc.toString(), 'org.assertj.core.api.Assertions.assertThat', true) ?? []
}

export const ASSERT_THAT: Completion = {
  label: 'assertThat', displayLabel: 'assertThat(actual)', type: 'function', detail: 'AssertJ',
  apply: applyJavaCall('assertThat', true, assertThatImport),
}

/** Assertions that start a statement. */
export const ASSERTION_SNIPPETS: Completion[] = [
  ['assertThat(...).isEqualTo(...)', 'assertThat(${actual}).isEqualTo(${expected})'],
  ['assertThat(...).isTrue()', 'assertThat(${actual}).isTrue()'],
  ['assertThat(...).isFalse()', 'assertThat(${actual}).isFalse()'],
].map(([displayLabel, body]) => ({
  label: 'assertThat', displayLabel, type: 'snippet', detail: 'AssertJ',
  apply: (view, completion, from, to) => {
    insertJavaTemplate(view, completion, body, from, to, assertThatImport(view.state, from))
  },
}))

/** Expressions common enough to offer without their type being typed first. */
export const VALUE_SNIPPETS: Completion[] = [
  ...['List', 'Map', 'Set'].map((type) => ({
    label: `${type}.of`, displayLabel: `${type}.of(...)`, type: 'snippet', detail: type, apply: applyJavaCall(`${type}.of`, true),
  })),
  snippetCompletion('new ArrayList<>()', 'ArrayList', 'new ArrayList<>()'),
  snippetCompletion('new HashMap<>()', 'HashMap', 'new HashMap<>()'),
]

function snippetCompletion(label: string, detail: string | undefined, body: string): Completion {
  return { label, type: 'snippet', detail, apply: linkedSnippet(body) }
}
