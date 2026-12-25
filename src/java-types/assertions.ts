import type { Attribution } from './attribution'
import type { CallNode, ExpressionNode, JavaNode } from './syntax'
import { BOOLEAN, type JavaType } from './types'

/** Checks of a fluent assertion that compare the subject with their argument. */
const FLUENT_COMPARISONS = new Set([
  'isEqualTo', 'isNotEqualTo', 'isSameAs', 'isNotSameAs', 'isGreaterThan', 'isGreaterThanOrEqualTo', 'isLessThan',
  'isLessThanOrEqualTo', 'isCloseTo', 'isEqualByComparingTo',
])
/** Calls that may stand between the subject and its check. */
const FLUENT_NOTES = new Set(['as', 'describedAs', 'withFailMessage', 'overridingErrorMessage', 'isNotNull'])
const PAIRS = new Set(['assertEquals', 'assertNotEquals', 'assertSame', 'assertNotSame', 'assertArrayEquals', 'assertIterableEquals'])
const CONDITIONS = new Set(['assertTrue', 'assertFalse'])

/** The type that the other side of an assertion gives an argument, where the parameter takes any object. */
export function assertedType(attribution: Attribution, node: ExpressionNode): JavaType | null {
  const call = node.parent
  if (call.kind !== 'Call') return null
  const index = call.args.indexOf(node)
  if (index === 0 && call.name === 'assertThat' && isDeclaredIn(attribution, call, 'org.assertj.')) return checkedType(attribution, call)
  if (index === 0 && FLUENT_COMPARISONS.has(call.name)) {
    const subject = fluentSubject(call)
    return subject && isDeclaredIn(attribution, subject, 'org.assertj.') ? valueType(attribution, subject.args[0]) : null
  }
  if (!PAIRS.has(call.name) && !CONDITIONS.has(call.name)) return null
  if (!isDeclaredIn(attribution, call, 'org.junit.')) return null
  if (CONDITIONS.has(call.name)) return index === 0 ? BOOLEAN : null
  return index === 0 || index === 1 ? valueType(attribution, call.args[1 - index]) : null
}

function isDeclaredIn(attribution: Attribution, call: CallNode, prefix: string): boolean {
  attribution.ensureAttributed(call)
  return attribution.records.call(call)?.candidates[0]?.method.owner.startsWith(prefix) ?? false
}

/** What the first check after `assertThat(...)` says about its subject. */
function checkedType(attribution: Attribution, subject: CallNode): JavaType | null {
  let previous: JavaNode = subject
  for (let call = subject.parent; call?.kind === 'Call' && call.target === previous; call = call.parent) {
    if (call.name === 'isTrue' || call.name === 'isFalse') return BOOLEAN
    if (FLUENT_COMPARISONS.has(call.name)) return valueType(attribution, call.args[0])
    if (!FLUENT_NOTES.has(call.name)) return null
    previous = call
  }
  return null
}

function fluentSubject(call: CallNode): CallNode | null {
  let target = call.target
  while (target?.kind === 'Call' && target.name !== 'assertThat') target = FLUENT_NOTES.has(target.name) || target.name.startsWith('is') ? target.target : null
  return target?.kind === 'Call' && target.args.length > 0 ? target : null
}

function valueType(attribution: Attribution, node: ExpressionNode | undefined): JavaType | null {
  const type = node ? attribution.typeOf(node) : null
  return type && type.kind !== 'null' && type.kind !== 'void' && type.kind !== 'unknown' ? type : null
}
