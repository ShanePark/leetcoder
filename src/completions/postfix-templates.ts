import type { Completion } from '@codemirror/autocomplete'
import { Facet, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

import { javaTypeModel } from '../editor/type-model'
import { javaLanguage } from '../java-language'
import {
  groupJavaOperands,
  JAVA_PRECEDENCE,
  javaExpressionPrecedence,
  javaOperandRun,
  type JavaOperandGroup,
} from '../java-refactor/operators'
import type { JavaSyntaxNode } from '../java-refactor/types'
import { isPrimitive, unboxed, type JavaType, type JavaTypeModel } from '../java-types'
import { indexName } from './live-templates'
import { maskJavaCommentsAndLiterals } from './source'
import { javaTemplatePlace } from './template-context'
import { insertJavaTemplate } from './template-insertion'
import { declaredTypeText, elementCount, loopElement } from './template-variables'

/** An expression that ends where the key of a postfix template follows it. */
interface JavaExpression {
  from: number
  to: number
  text: string
  precedence: number
  /** The operator that is applied last, with its position in `text`. */
  operator: { text: string, from: number, to: number } | null
}

interface PostfixSubject {
  model: JavaTypeModel
  /** The document without the key. */
  source: string
  /** Innermost first: `b` and `a + b` for `a + b.key`. */
  expressions: readonly JavaExpression[]
  /** What the outermost expression is by itself, apart from a part of the code around it. */
  whole: 'statement' | 'lambdaBody' | null
  /** Where the replaced text ends: after the key, and after a semicolon behind it that ends the statement. */
  end: number
}

const EXPRESSIONS = new Set([
  'ArrayAccess', 'ArrayCreationExpression', 'BinaryExpression', 'BooleanLiteral', 'CastExpression', 'CharacterLiteral',
  'ClassLiteral', 'FieldAccess', 'FloatingPointLiteral', 'Identifier', 'InstanceofExpression', 'IntegerLiteral',
  'MethodInvocation', 'ObjectCreationExpression', 'ParenthesizedExpression', 'StringLiteral', 'TernaryExpression',
  'TextBlock', 'UnaryExpression', 'UpdateExpression', 'null', 'this',
])
const STATEMENT_HEADERS = new Set([
  'DoStatement', 'IfStatement', 'SwitchStatement', 'SwitchExpression', 'SynchronizedStatement', 'WhileStatement',
])
const OPPOSITE: Readonly<Record<string, string>> = {
  '==': '!=', '!=': '==', '<': '>=', '>=': '<', '>': '<=', '<=': '>',
}

function isExpression(node: JavaSyntaxNode): boolean {
  const { name, parent } = node
  if (!EXPRESSIONS.has(name) || !parent) return false
  // `b` of `a.b` is a name, and `(a)` of `if (a)` is a part of the statement.
  if (name === 'Identifier') return !['FieldAccess', 'MethodReference'].includes(parent.name) || node.from === parent.from
  return name !== 'ParenthesizedExpression' || !STATEMENT_HEADERS.has(parent.name)
}

/** The operations of a run of operators that end where it ends, innermost first. */
function trailingGroups(group: JavaOperandGroup): JavaOperandGroup[] {
  return 'operator' in group ? [...trailingGroups(group.right), group] : [group]
}

function expressionsEndingAt(source: string, end: number): JavaExpression[] {
  const expressions: JavaExpression[] = []
  const add = (from: number, precedence: number, operator: { text: string, from: number, to: number } | null): void => {
    if (expressions.at(-1)?.from === from) return
    expressions.push({
      from,
      to: end,
      text: source.slice(from, end),
      precedence,
      operator: operator && { ...operator, from: operator.from - from, to: operator.to - from },
    })
  }
  const addOperand = (operand: JavaSyntaxNode): void => {
    const prefix = operand.name === 'UnaryExpression' ? operand.firstChild : null
    add(
      operand.from,
      javaExpressionPrecedence(source, operand),
      prefix && { text: source.slice(prefix.from, prefix.to), from: prefix.from, to: prefix.to },
    )
  }
  let node: JavaSyntaxNode | null = javaLanguage.parser.parse(source).resolveInner(end, -1)
  while (node && node.to === end) {
    if (isExpression(node)) {
      const run = javaOperandRun(source, node)
      if (run) {
        for (const group of trailingGroups(groupJavaOperands(run))) {
          if ('operator' in group) add(group.from, group.operator.precedence, group.operator)
          else if (isExpression(group.operand)) addOperand(group.operand)
        }
        while (node.parent && (node.parent.name === 'BinaryExpression' || node.parent.name === 'InstanceofExpression')) {
          node = node.parent
        }
      } else addOperand(node)
    } else if (expressions.length > 0) break
    node = node.parent
  }
  return expressions
}

/** What is written before the dot in front of `keyFrom`, or null when no expression is. */
function postfixSubject(state: EditorState, keyFrom: number, to: number): PostfixSubject | null {
  const source = state.doc.toString()
  if (source[keyFrom - 1] !== '.' || !maskJavaCommentsAndLiterals(`${source.slice(0, keyFrom)}x`).endsWith('x')) return null
  const before = source.slice(0, keyFrom - 1).trimEnd()
  const after = source.slice(to)
  if (/^\s*[.(]/.test(after)) return null

  // An expression that ends a line is a statement whose semicolon is missing.
  const isEnd = /^[\t ]*(?:;|\}|\/[/*]|\r?\n|$)/.test(after)
  const separator = isEnd && !/^\s*[;)\],:?]/.test(after) ? ';' : ' '
  const withoutKey = `${before}${separator}${after}`
  const expressions = expressionsEndingAt(withoutKey, before.length)
  if (expressions.length === 0) return null

  const place = javaTemplatePlace(source, expressions.at(-1)!.from)
  const whole = place.lambdaBody ? 'lambdaBody' : place.context === 'statement' && place.fresh && isEnd ? 'statement' : null
  const semicolon = whole === 'statement' ? /^[\t ]*;/.exec(after)?.[0].length ?? 0 : 0
  return { model: javaTypeModel(state), source: withoutKey, expressions, whole, end: to + semicolon }
}

/** Expression text in a template, where braces would delimit fields. */
function literal(text: string): string {
  return text.replace(/[{}]/g, '\\$&')
}

/** Expression text with the parentheses it needs next to an operator. */
function operand({ text, precedence }: JavaExpression, needed: number): string {
  return literal(precedence < needed ? `(${text})` : text)
}

/** The opposite of a condition; `alone` when nothing stands next to it. */
function negated(condition: JavaExpression, alone: boolean): string {
  const { text, operator } = condition
  if (operator?.text === '!') {
    const value = text.slice(operator.to).trim()
    return literal(alone && isEnclosed(value) ? value.slice(1, -1) : value)
  }
  if (operator && operator.text in OPPOSITE) {
    return literal(text.slice(0, operator.from) + OPPOSITE[operator.text] + text.slice(operator.to))
  }
  return `!${operand(condition, JAVA_PRECEDENCE.unary)}`
}

/** Whether one pair of parentheses is around the whole text. */
function isEnclosed(text: string): boolean {
  if (!text.startsWith('(')) return false
  const code = maskJavaCommentsAndLiterals(text)
  let depth = 0
  for (let index = 0; index < code.length; index += 1) {
    if (code[index] === '(') depth += 1
    else if (code[index] === ')' && --depth === 0) return index === code.length - 1
  }
  return false
}

const isBoolean = (type: JavaType): boolean => isPrimitive(unboxed(type), 'boolean')
const isReference = (type: JavaType): boolean => !isPrimitive(type) && type.kind !== 'null'

/** The type of an index that counts up to a number of this type, or null for other types. */
function indexType(type: JavaType): 'int' | 'long' | null {
  const number = unboxed(type)
  if (isPrimitive(number, 'long')) return 'long'
  return isPrimitive(number, 'byte', 'short', 'char', 'int') ? 'int' : null
}

interface PostfixTarget extends Pick<PostfixSubject, 'model' | 'source'> {
  expression: JavaExpression
  type: JavaType
}

const block = (header: string): string => `${header} {\n\t\${0}\n}`

function elementCountOf({ expression, type, model }: PostfixTarget): string | null {
  return elementCount(model, operand(expression, JAVA_PRECEDENCE.newArray), type)
}

function indexLoop(target: PostfixTarget, backwards: boolean): string {
  const { expression, type, model } = target
  const count = elementCountOf(target)
  const index = `\${1:${indexName(model, expression.from)}}`
  const declaration = `${indexType(type) ?? 'int'} ${index}`
  if (backwards) {
    // Counting down from a number includes it, counting down from a size starts at the last element.
    return block(count === null
      ? `for (${declaration} = ${literal(expression.text)}; ${index} > 0; ${index}--)`
      : `for (${declaration} = ${count} - 1; ${index} >= 0; ${index}--)`)
  }
  const limit = count ?? operand(expression, JAVA_PRECEDENCE.shift)
  return block(`for (${declaration} = 0; ${index} < ${limit}; ${index}++)`)
}

function elementLoop({ expression, model }: PostfixTarget): string {
  const { type, variable } = loopElement(model, expression.text, expression.from)
  return block(`for (${type} \${1:${variable}} : ${literal(expression.text)})`)
}

function labelledPrint({ expression }: PostfixTarget): string {
  const label = expression.text.replace(/\s+/g, ' ').replace(/["\\]/g, '\\$&')
  return `System.out.println("${literal(label)} = " + ${operand(expression, JAVA_PRECEDENCE.multiplicative)})`
}

function cast({ expression, model, source }: PostfixTarget): string {
  const expected = model.withSource(source).expectedTypeOf(expression)
  const type = expected && declaredTypeText(model, expected, expression.from)
  return `((\${1:${type ?? ''}}) ${operand(expression, JAVA_PRECEDENCE.unary)})\${0}`
}

/** A template that is written after the expression it works on, as `key` in `expression.key`. */
interface JavaPostfixTemplate {
  key: string
  detail: string
  /**
   * What it makes of the expression: a statement, which needs a whole statement
   * to replace, a call that may also be the body of a lambda, or another expression.
   */
  result: 'statement' | 'call' | 'expression'
  fits: (type: JavaType, model: JavaTypeModel) => boolean
  build: (target: PostfixTarget) => string
}

const isCountable = (type: JavaType, model: JavaTypeModel): boolean => (
  indexType(type) !== null || elementCount(model, '', type) !== null
)

const forEach = {
  detail: 'for (T item : expr)',
  result: 'statement',
  fits: (type, model) => model.iterableElement(type) !== null,
  build: elementLoop,
} satisfies Omit<JavaPostfixTemplate, 'key'>

/** In the order in which the popup shows them. */
const JAVA_POSTFIX_TEMPLATES: readonly JavaPostfixTemplate[] = [
  { key: 'for', ...forEach },
  {
    key: 'fori',
    detail: 'for (int i = 0; i < expr; i++)',
    result: 'statement',
    fits: isCountable,
    build: (target) => indexLoop(target, false),
  },
  {
    key: 'forr',
    detail: 'for (int i = expr - 1; i >= 0; i--)',
    result: 'statement',
    fits: isCountable,
    build: (target) => indexLoop(target, true),
  },
  { key: 'iter', ...forEach },
  {
    key: 'if',
    detail: 'if (expr)',
    result: 'statement',
    fits: isBoolean,
    build: ({ expression }) => block(`if (${literal(expression.text)})`),
  },
  {
    key: 'else',
    detail: 'if (!expr)',
    result: 'statement',
    fits: isBoolean,
    build: ({ expression }) => block(`if (${negated(expression, true)})`),
  },
  {
    key: 'while',
    detail: 'while (expr)',
    result: 'statement',
    fits: isBoolean,
    build: ({ expression }) => block(`while (${literal(expression.text)})`),
  },
  {
    key: 'null',
    detail: 'if (expr == null)',
    result: 'statement',
    fits: isReference,
    build: ({ expression }) => block(`if (${operand(expression, JAVA_PRECEDENCE.relational)} == null)`),
  },
  {
    key: 'nn',
    detail: 'if (expr != null)',
    result: 'statement',
    fits: isReference,
    build: ({ expression }) => block(`if (${operand(expression, JAVA_PRECEDENCE.relational)} != null)`),
  },
  {
    key: 'return',
    detail: 'return expr;',
    result: 'statement',
    fits: () => true,
    build: ({ expression }) => `return ${literal(expression.text)};\${0}`,
  },
  {
    key: 'sout',
    detail: 'System.out.println(expr)',
    result: 'call',
    fits: () => true,
    build: ({ expression }) => `System.out.println(${literal(expression.text)})`,
  },
  {
    key: 'soutv',
    detail: 'System.out.println("expr = " + expr)',
    result: 'call',
    fits: () => true,
    build: labelledPrint,
  },
  {
    key: 'not',
    detail: '!expr',
    result: 'expression',
    fits: isBoolean,
    build: ({ expression }) => `${negated(expression, false)}\${0}`,
  },
  {
    key: 'par',
    detail: '(expr)',
    result: 'expression',
    fits: () => true,
    build: ({ expression }) => `(${literal(expression.text)})\${0}`,
  },
  {
    key: 'cast',
    detail: '((Type) expr)',
    result: 'expression',
    fits: () => true,
    build: cast,
  },
  {
    key: 'stream',
    detail: 'Arrays.stream(expr)',
    result: 'expression',
    fits: (type) => type.kind === 'array' && (!isPrimitive(type.element) || isPrimitive(type.element, 'int', 'long', 'double')),
    build: ({ expression }) => `Arrays.stream(${literal(expression.text)})\${0}`,
  },
]

const VARIABLE_KEY = 'var'

/**
 * Introduces a variable for an expression and removes the text from its end to
 * `keyTo`, for `.var`. The editor has to provide it, as it depends on the
 * completions.
 */
export const introduceVariableForTemplate = Facet.define<
  (view: EditorView, expression: { from: number; to: number }, keyTo: number) => boolean
>()

function typeOf({ model }: PostfixSubject, { text, from }: JavaExpression): JavaType | null {
  const type = model.typeOfExpression(text, from)
  return type?.kind === 'void' ? null : type
}

/** The expression that a template replaces, or null when it fits none. */
function postfixTarget(subject: PostfixSubject, { key, result, fits }: JavaPostfixTemplate): PostfixTarget | null {
  const { model, source, expressions, whole } = subject
  if (result !== 'expression' && whole !== 'statement' && (result !== 'call' || whole !== 'lambdaBody')) return null
  const candidates = result === 'expression' ? expressions : expressions.slice(-1)
  const targets = candidates.flatMap((expression) => {
    const type = typeOf(subject, expression)
    return type && fits(type, model) ? [{ expression, type, model, source }] : []
  })
  // `!a.not` and `a + b.par` are about the operator, everything else about what is closest to the key.
  const preferred = key === 'not' ? targets.slice(1, 2).find(({ expression }) => expression.operator?.text === '!')
    : key === 'par' ? targets.find(({ expression }) => expression.precedence < JAVA_PRECEDENCE.postfix)
    : undefined
  return preferred ?? targets[0] ?? null
}

/** The expression that `.var` declares a variable for. A call of an unknown method may return a value. */
function variableTarget(state: EditorState, subject: PostfixSubject): JavaExpression | null {
  if (state.facet(introduceVariableForTemplate).length === 0) return null
  const expression = subject.expressions.at(-1)!
  const isValue = typeOf(subject, expression) !== null
    || (/[)\]]$/.test(expression.text) && subject.model.typeOfExpression(expression.text, expression.from) === null)
  return isValue ? expression : null
}

/**
 * Continuation lines of an expression are written relative to the line it
 * starts on, because a template adds the indentation of that line.
 */
function relativeLines(state: EditorState, position: number, template: string): string {
  const indent = /^\s*/.exec(state.doc.lineAt(position).text)![0]
  return indent === '' ? template : template.replaceAll(`\n${indent}`, '\n')
}

function applyPostfixTemplate(
  view: EditorView,
  completion: Completion | null,
  subject: PostfixSubject,
  target: PostfixTarget,
  template: JavaPostfixTemplate,
): void {
  const { from } = target.expression
  const end = template.result === 'call' && subject.whole === 'statement' ? ';${0}' : template.result === 'call' ? '${0}' : ''
  const body = relativeLines(view.state, from, template.build(target)) + end
  insertJavaTemplate(view, completion, body, from, subject.end)
}

/** Completion entries of the postfix templates that fit the expression before the dot at a position. */
export function javaPostfixCompletions(state: EditorState, position: number): Completion[] {
  const keyFrom = position - /[\w$]*$/.exec(state.sliceDoc(Math.max(0, position - 40), position))![0].length
  const subject = postfixSubject(state, keyFrom, position)
  if (!subject) return []
  const completion = (key: string, detail: string): Completion => ({
    label: key,
    type: 'snippet',
    detail,
    // Behind the members of the expression, unless the key is typed in full.
    boost: -20,
    apply: (view, picked, from, to) => { expandKey(view, picked, key, from, to) },
  })
  return [
    ...JAVA_POSTFIX_TEMPLATES
      .filter((template) => postfixTarget(subject, template) !== null)
      .map(({ key, detail }) => completion(key, detail)),
    ...(variableTarget(state, subject) ? [completion(VARIABLE_KEY, 'T name = expr;')] : []),
  ]
}

function expandKey(view: EditorView, completion: Completion | null, key: string, from: number, to: number): boolean {
  const subject = postfixSubject(view.state, from, to)
  if (!subject) return false
  if (key === VARIABLE_KEY) {
    const expression = variableTarget(view.state, subject)
    return expression !== null && view.state.facet(introduceVariableForTemplate)[0](view, expression, to)
  }
  const template = JAVA_POSTFIX_TEMPLATES.find((candidate) => candidate.key === key)
  const target = template && postfixTarget(subject, template)
  if (!target) return false
  applyPostfixTemplate(view, completion, subject, target, template)
  return true
}

/** Expand the postfix template whose key ends at the cursor, as in `items.for`. */
export function expandJavaPostfixTemplate(view: EditorView): boolean {
  const { main, ranges } = view.state.selection
  if (ranges.length > 1 || !main.empty) return false
  const key = /\.([a-z]+)$/.exec(view.state.sliceDoc(Math.max(0, main.head - 40), main.head))?.[1]
  if (key === undefined || /[\w$]/.test(view.state.sliceDoc(main.head, main.head + 1))) return false
  return expandKey(view, null, key, main.head - key.length, main.head)
}
