import { describe, expect, it } from 'vitest'

import { javaLanguage } from '../../src/java-language'
import {
  groupJavaOperands,
  javaExpressionPrecedence,
  javaOperandGroupAt,
  javaOperandRun,
  requiredJavaPrecedence,
  type JavaOperandGroup,
} from '../../src/java-refactor/operators'

type Node = ReturnType<typeof javaLanguage.parser.parse>['topNode']

function parsed(expression: string): { source: string; from: number; value: Node; nodeAt: (text: string) => Node } {
  const source = `class S { void f() { x = ${expression}; } }`
  const from = source.indexOf(expression)
  const tree = javaLanguage.parser.parse(source)
  const nodeAt = (text: string): Node => {
    const start = source.indexOf(text, from)
    let node: Node = tree.resolveInner(start, 1)
    while (node.to < start + text.length && node.parent) node = node.parent
    while (node.parent && node.parent.from === start && node.parent.to === start + text.length) node = node.parent
    return node
  }
  let value: Node = tree.resolveInner(from, 1)
  while (value.parent && value.parent.name !== 'AssignmentExpression') value = value.parent
  return { source, from, value, nodeAt }
}

function grouped(expression: string): string {
  const { source, value } = parsed(expression)
  const show = (group: JavaOperandGroup): string => 'operator' in group
    ? `(${show(group.left)} ${group.operator.text} ${show(group.right)})`
    : source.slice(group.from, group.to)
  return show(groupJavaOperands(javaOperandRun(source, value)!))
}

/** Whether `replacement` could stand for `use` in `context` without parentheses. */
function fits(context: string, use: string, replacement: string): boolean {
  const target = parsed(context)
  const inserted = parsed(replacement)
  return javaExpressionPrecedence(inserted.source, inserted.value)
    >= requiredJavaPrecedence(target.source, target.nodeAt(use))
}

describe('Java operators', () => {
  it.each([
    ['a + b % c', '(a + (b % c))'],
    ['a % b + c', '((a % b) + c)'],
    ['a * b % c', '((a * b) % c)'],
    ['a % b * c', '((a % b) * c)'],
    ['a - b - c', '((a - b) - c)'],
    ['a << b % c', '(a << (b % c))'],
    ['a ^ b | c', '((a ^ b) | c)'],
    ['a | b ^ c & d', '(a | (b ^ (c & d)))'],
    ['a < b == c < d', '((a < b) == (c < d))'],
    ['a && b || c && d', '((a && b) || (c && d))'],
    ['(a + b) % c', '((a + b) % c)'],
    ['a /* first */ + b % c', '(a + (b % c))'],
    ['o != null && o instanceof String', '((o != null) && (o instanceof String))'],
  ])('groups `%s` as Java evaluates it', (expression, expected) => {
    expect(grouped(expression)).toBe(expected)
  })

  it('finds only the parts that Java evaluates', () => {
    const { source, from, value } = parsed('a + b % c')
    const run = javaOperandRun(source, value)!
    const at = (text: string) => {
      const start = source.indexOf(text, from)
      return javaOperandGroupAt(run, start, start + text.length)
    }

    expect(at('b % c')).toMatchObject({ operator: { text: '%' } })
    expect(at('a + b % c')).toMatchObject({ operator: { text: '+' } })
    expect(at('b')).toHaveProperty('operand')
    expect(at('a + b')).toBeNull()
  })

  it('returns no run outside operators or in broken code', () => {
    const call = parsed('g(a)')
    expect(javaOperandRun(call.source, call.value)).toBeNull()
    const broken = parsed('a + ')
    expect(javaOperandRun(broken.source, broken.value)).toBeNull()
  })

  it.each([
    ['a + use', 'use', 'b * c', true],
    ['a + use', 'use', 'b + c', false],
    ['use + a', 'use', 'b + c', true],
    ['a - use', 'use', 'b - c', false],
    ['a + use % c', 'use', 'b * d', true],
    ['a + use % c', 'use', 'b + d', false],
    ['use % c + a', 'use', 'b + d', false],
    ['a && use', 'use', 'b && c', true],
    ['use && a', 'use', 'b && c', true],
    ['a || use', 'use', 'b || c', true],
    ['use || a', 'use', 'b || c', true],
    ['a & use', 'use', 'b & c', true],
    ['use & a', 'use', 'b & c', true],
    ['a ^ use', 'use', 'b ^ c', true],
    ['use ^ a', 'use', 'b ^ c', true],
    ['a | use', 'use', 'b | c', true],
    ['use | a', 'use', 'b | c', true],
    ['a && use', 'use', 'b || c', false],
    ['use && a', 'use', 'b || c', false],
    ['a || use', 'use', 'b && c', true],
    ['a ^ use', 'use', 'b | c', false],
    ['a ^ use | c', 'use', 'b ^ d', true],
    ['a && use && c', 'use', 'b && d', true],
    ['a + use', 'use', 'b + c', false],
    ['use + a', 'use', 'b + c', true],
    ['a * use', 'use', 'b * c', false],
    ['use * a', 'use', 'b * c', true],
    ['a / use', 'use', 'b / c', false],
    ['use / a', 'use', 'b / c', true],
    ['a % use', 'use', 'b % c', false],
    ['use % a', 'use', 'b % c', true],
    ['a << use', 'use', 'b << c', false],
    ['use << a', 'use', 'b << c', true],
    ['a == use', 'use', 'b == c', false],
    ['use == a', 'use', 'b == c', true],
    ['-use', 'use', 'a + b', false],
    ['-use', 'use', '(int) a', true],
    ['(int) use', 'use', '-a', true],
    ['(Integer) use', 'use', '-a', false],
    ['use.size()', 'use', 'new ArrayList<>()', true],
    ['use.size()', 'use', '(List) a', false],
    ['use.length', 'use', 'new int[3]', true],
    ['use[0]', 'use', 'new int[3]', false],
    ['a[use]', 'use', 'b ? c : d', true],
    ['g(use, 1)', 'use', 'b ? c : d', true],
    ['use ? a : b', 'use', 'c || d', true],
    ['use ? a : b', 'use', 'c ? d : e', false],
    ['a ? b : use', 'use', 'c ? d : e', true],
    ['!use', 'use', 'a.isEmpty()', true],
    ['!use', 'use', 'a == b', false],
  ])('in `%s`, `%s` can become `%s` without parentheses: %s', (context, use, replacement, expected) => {
    expect(fits(context, use, replacement)).toBe(expected)
  })
})
