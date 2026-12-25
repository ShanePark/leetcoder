import type { Completion } from '@codemirror/autocomplete'
import { javaTypeModel } from '../editor/type-model'
import type { JavaReceiver, JavaType, JavaTypeModel } from '../java-types'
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

/** Rates a collector by whether it gives what the call of `collect` around it is to answer. */
export function collectorBoost(model: JavaTypeModel, receiver: JavaReceiver): (collector: JavaType | null) => number {
  const call = /\.\s*collect\s*\(\s*$/.exec(model.source.slice(0, receiver.range.from))
  const expected = call && model.expectedTypeAt(call.index + 1)
  if (!expected) return () => 0
  // What is collected in it is not known before the collector is complete.
  const withoutArguments = (type: JavaType): JavaType => type.kind === 'class' ? { ...type, args: [] } : type
  return (collector) => {
    const result = collector?.kind === 'class' && collector.name === 'java.util.stream.Collector' ? collector.args[2] : null
    return result && model.isAssignable(withoutArguments(result), withoutArguments(expected)) ? 45 : 0
  }
}

/** Recipes for collecting a stream of objects, those with the result that is asked for first. */
export function javaCollectorCompletions(model: JavaTypeModel, position: number): Completion[] {
  const expected = model.expectedTypeAt(position)
  const wantsSet = expected?.kind === 'class' && /^java\.util\.\w*Set$/.test(expected.name)
  const collection = wantsSet ? 'HashSet' : 'ArrayList'
  const wanted = expected?.kind === 'class' && expected.name === 'java.lang.String' ? 'String' : wantsSet ? 'Set' : 'List'
  return [
    ...(wanted === 'String' ? [['joining', 'String']] : []),
    ['toList', 'List'], ['toUnmodifiableList', 'List'], ['toCollection', wantsSet ? 'Set' : 'List'],
    ['toSet', 'Set'], ['toUnmodifiableSet', 'Set'],
  ].map(([factory, result], index) => ({
    label: 'collect',
    displayLabel: `collect(Collectors.${factory}(${factory === 'toCollection' ? `${collection}::new` : ''}))`,
    type: 'method',
    detail: result,
    boost: (result === wanted ? 99 : 89) - index - (factory === 'toCollection' ? 5 : 0),
    apply: applyCollector(factory, factory === 'toCollection' ? collection : undefined),
  }))
}
