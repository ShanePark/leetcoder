import type { Completion } from '@codemirror/autocomplete'
import { javaTypeModel } from '../editor/type-model'
import type { JavaReceiver, JavaTypeModel } from '../java-types'
import { JAVA_TYPE_IMPORTS } from './imports'
import { insertJavaTemplate } from './template-insertion'

const STREAM = 'java.util.stream.Stream'

/** The name of a catalog type at `position`, qualified where something else has the simple one. */
function typeReference(model: JavaTypeModel, name: string, position: number): string {
  const fullyQualifiedName = JAVA_TYPE_IMPORTS[name]
  if (model.visibleVariables(position).some((variable) => variable.name === name)) return fullyQualifiedName
  return model.format({ kind: 'class', name: fullyQualifiedName, args: [] }, position)
}

/** Its imports are left to `javaAutoImports`, which adds to the transaction that inserts the recipe. */
function applyCollector(factory: string, collection: string | undefined): Completion['apply'] {
  return (view, completion, from, to) => {
    const model = javaTypeModel(view.state)
    const argument = collection ? `\${1:${typeReference(model, collection, from)}::new}` : ''
    const recipe = `collect(${typeReference(model, 'Collectors', from)}.${factory}(${argument}))\${}`
    insertJavaTemplate(view, completion, recipe, from, to)
  }
}

/** Whether the word typed after the dot of `receiver` asks for collector recipes. */
export function asksForCollector(receiver: JavaReceiver, prefix: string): boolean {
  return !receiver.isStatic && receiver.type.kind === 'class' && receiver.type.name === STREAM
    && prefix !== '' && 'collect'.startsWith(prefix)
}

/** Recipes for collecting a stream of objects, those with the result that is asked for first. */
export function javaCollectorCompletions(model: JavaTypeModel, position: number): Completion[] {
  const expected = model.expectedTypeAt(position)
  const wantsSet = expected?.kind === 'class' && /^java\.util\.\w*Set$/.test(expected.name)
  const collection = wantsSet ? 'HashSet' : 'ArrayList'
  return [
    ['toList', 'List'], ['toUnmodifiableList', 'List'], ['toCollection', wantsSet ? 'Set' : 'List'],
    ['toSet', 'Set'], ['toUnmodifiableSet', 'Set'],
  ].map(([factory, result], index) => ({
    label: 'collect',
    displayLabel: `collect(Collectors.${factory}(${factory === 'toCollection' ? `${collection}::new` : ''}))`,
    type: 'method',
    detail: result,
    boost: (result === (wantsSet ? 'Set' : 'List') ? 99 : 89) - index - (factory === 'toCollection' ? 5 : 0),
    apply: applyCollector(factory, factory === 'toCollection' ? collection : undefined),
  }))
}
