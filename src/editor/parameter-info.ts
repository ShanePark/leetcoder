import { pickedCompletion } from '@codemirror/autocomplete'
import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, showTooltip, type Tooltip, type ViewUpdate } from '@codemirror/view'
import { rowTypeText } from '../completions/members'
import { maskJavaCommentsAndLiterals } from '../completions/source'
import { sameType, type JavaCall, type JavaMethod, type JavaType, type JavaTypeModel } from '../java-types'
import { shortcutLabel } from '../shortcuts'
import { documentLoad } from './document-load'
import { javaTypeModel, lookUpJavaTypes } from './type-model'

/** Who knows the arguments types on before this is over. */
const AUTOMATIC_DELAY_MS = 700
/** More rows would cover the code above the statement that is being typed. */
const AUTOMATIC_ROWS = 5
/** The types of first arguments that solutions pass most, which come first while nothing is typed. */
const COMMON_ARGUMENTS = ['int', 'String', 'char', 'int[]', 'boolean', 'long', 'double']

interface ParameterInfo {
  call: JavaCall
  model: JavaTypeModel
  /** Opened by typing rather than on request, and so only for calls that take parameters. */
  automatic: boolean
}

/** The calls around the cursor whose parentheses contain the whole selection, the innermost first. */
function* callsAround(state: EditorState): Generator<JavaCall> {
  if (state.selection.ranges.length !== 1) return
  const { main } = state.selection
  const model = javaTypeModel(state)
  for (let call = model.callAt(main.head); call; call = model.callAt(call.argumentList.from)) {
    const { from, to } = call.argumentList
    if (main.empty || (main.from > from && main.to <= to)) yield call
  }
}

/** The innermost call whose parentheses contain the cursor; the arguments of calls in between do not count. */
export function javaParameterCallAt(state: EditorState): JavaCall | null {
  return callsAround(state).next().value ?? null
}

/** The call whose name holds the cursor. No argument is current there. */
function namedCallAt(state: EditorState): JavaCall | null {
  if (state.selection.ranges.length !== 1) return null
  const { head } = state.selection.main
  const line = state.doc.lineAt(head)
  const parenthesis = /^\w*\s*(?=\()/.exec(line.text.slice(head - line.from))
  if (!parenthesis || !/\w/.test(state.sliceDoc(Math.max(line.from, head - 1), head + 1))) return null
  const from = head + parenthesis[0].length
  const call = javaTypeModel(state).callAt(from + 1)
  return call?.argumentList.from === from ? { ...call, argumentIndex: -1 } : null
}

/** The call that a request at the cursor is about. */
function requestedCall(state: EditorState): JavaCall | null {
  return javaParameterCallAt(state) ?? namedCallAt(state)
}

function takesParameters(call: JavaCall): boolean {
  return call.candidates.some((method) => method.parameters.length > 0)
}

/** The innermost call that has parameters to show. */
function describedCall(state: EditorState): JavaCall | null {
  for (const call of callsAround(state)) if (takesParameters(call)) return call
  return null
}

/** Keep describing the call around the cursor, which may have become one around or inside the previous call. */
function follow(info: ParameterInfo, transaction: Transaction): ParameterInfo | null {
  const { state, changes } = transaction
  const model = javaTypeModel(state)
  if (!transaction.docChanged && !transaction.selection && info.model === model) return info
  const from = changes.mapPos(info.call.argumentList.from)
  const to = changes.mapPos(info.call.argumentList.to, 1)
  const innermost = info.automatic ? null : requestedCall(state)
  const call = innermost?.argumentList.from === from ? innermost : describedCall(state)
  if (!call) return null
  const related = call.argumentList.from <= from ? from < call.argumentList.to : call.argumentList.from < to
  return related ? { ...info, call, model } : null
}

/**
 * Whether an update typed or accepted a character that starts an argument in
 * front of the cursor. A template such as `sout` stands for a call whose
 * parameters are no question.
 */
function mayStartArgument(update: ViewUpdate): boolean {
  const { head } = update.state.selection.main
  const typed = update.state.sliceDoc(Math.max(0, head - 1), head)
  return update.transactions.some((transaction) => {
    if (!transaction.docChanged) return false
    const picked = transaction.annotation(pickedCompletion)
    return picked ? typed === '(' && picked.type !== 'snippet' : /^[(,]$/.test(typed) && transaction.isUserEvent('input.type')
  })
}

/** Whether the cursor is right behind the parenthesis or the comma that starts an argument. */
function startsArgument(state: EditorState): boolean {
  const { head } = state.selection.main
  const call = javaParameterCallAt(state)
  if (!call) return false
  if (call.argumentList.from === head - 1) return true
  const before = state.sliceDoc(head - 1, head) === ',' ? javaTypeModel(state).callAt(head - 1) : null
  return before?.argumentList.from === call.argumentList.from && before.argumentIndex < call.argumentIndex
}

/** Overloads that can still take the argument at the cursor, or all of them when none can. */
function applicable({ candidates, argumentIndex }: JavaCall): readonly JavaMethod[] {
  const fitting = candidates.filter((method) => method.isVarargs || method.parameters.length > argumentIndex)
  return fitting.length > 0 ? fitting : candidates
}

/** The types of the arguments, null for one that is missing, unfinished, or unknown. */
function argumentTypes({ call, model }: ParameterInfo): (JavaType | null)[] {
  const { from, to } = call.argumentList
  const code = maskJavaCommentsAndLiterals(model.source)
  const end = code[to - 1] === ')' ? to - 1 : to
  const types: (JavaType | null)[] = []
  let start = from + 1
  for (let at = start; at <= end; at += 1) {
    if (at < end) {
      if (code[at] !== ',') continue
      const next = model.callAt(at + 1)
      if (next?.argumentList.from !== from || next.argumentIndex <= types.length) continue
    }
    types.push(model.typeAt(start, at))
    start = at + 1
  }
  return types
}

/** Whether a type parameter of the method, which stays open in its rows, can make the value fit. */
function mayInfer(model: JavaTypeModel, value: JavaType, wanted: JavaType): boolean {
  if (wanted.kind === 'array') {
    return value.kind === 'array' && value.element.kind !== 'primitive' && mayInfer(model, value.element, wanted.element)
  }
  return wanted.kind === 'typeVariable' || (wanted.kind === 'class' && wanted.args.length > 0 && model.asSuper(value, wanted.name) !== null)
}

/** The overloads for the arguments typed so far and the value asked for, the best first. */
function byFit(info: ParameterInfo): JavaMethod[] {
  const { call, model } = info
  const typed = argumentTypes(info)
  const expected = model.expectedTypeAt(call.argumentList.from)
  const match = (value: JavaType | null, wanted: JavaType): number => {
    if (!value) return 0
    if (sameType(value, wanted)) return 1
    return model.isAssignable(value, wanted) === false && !mayInfer(model, value, wanted) ? -Infinity : 0
  }
  const isSelected = ({ parameters }: JavaMethod): boolean => call.selected?.parameters.length === parameters.length
    && parameters.every(({ type }, index) => sameType(type, call.selected!.parameters[index].type))
  const rate = (method: JavaMethod): number => {
    const { parameters, isVarargs, returnType } = method
    let rating = typed.some(Boolean) && isSelected(method) ? 1 : 0
    for (const [index, value] of parameters.length ? typed.entries() : []) {
      const { type } = parameters[Math.min(index, parameters.length - 1)]
      const isRepeated = isVarargs && index >= parameters.length - 1 && type.kind === 'array'
      rating += Math.max(match(value, type), isRepeated ? match(value, type.element) : -Infinity)
    }
    return rating + (expected ? Math.max(match(returnType, expected), -1) / 2 : 0)
  }
  const order = ({ parameters: [first] }: JavaMethod): number => {
    const index = first ? COMMON_ARGUMENTS.indexOf(model.format(first.type)) : -1
    return index < 0 ? COMMON_ARGUMENTS.length : index
  }
  return applicable(call)
    .map((method) => ({ method, rating: rate(method), order: order(method) }))
    .sort((left, right) => {
      if (left.rating !== right.rating) return left.rating < right.rating ? 1 : -1
      if (left.rating === -Infinity) return 0
      return left.method.parameters.length - right.method.parameters.length || left.order - right.order
    })
    .map(({ method }) => method)
}

function signatureRow({ call, model }: ParameterInfo, method: JavaMethod): HTMLElement {
  const row = document.createElement('div')
  row.className = 'cm-parameter-signature'
  if (!method.parameters.length) row.textContent = 'No parameters'
  const last = method.parameters.length - 1
  for (const [index, { name, type }] of method.parameters.entries()) {
    if (index) row.append(', ')
    const isRepeated = method.isVarargs && index === last
    const active = index === call.argumentIndex || (isRepeated && call.argumentIndex >= index)
    const span = document.createElement(active ? 'strong' : 'span')
    const text = rowTypeText(model, type, call.argumentList.from)
    span.textContent = (isRepeated ? text.replace(/\[\]$/, '...') : text) + (name ? ` ${name}` : '')
    row.append(span)
  }
  return row
}

function parameterTooltip(info: ParameterInfo): Tooltip {
  return {
    pos: info.call.argumentList.from,
    // The completion popup of the argument being typed opens below.
    above: true,
    create() {
      const dom = document.createElement('div')
      dom.className = 'cm-parameter-info'
      dom.setAttribute('role', 'tooltip')
      dom.setAttribute('aria-label', `Parameters for ${info.call.name}`)
      if (!info.call.candidates.length) dom.textContent = 'Loading parameters…'
      const methods = byFit(info)
      const rows = info.automatic ? AUTOMATIC_ROWS : methods.length
      for (const method of methods.slice(0, rows)) dom.append(signatureRow(info, method))
      if (methods.length > rows) {
        const more = document.createElement('div')
        more.className = 'cm-parameter-more'
        const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
        more.textContent = `${methods.length - rows} more (${shortcutLabel('show-parameter-info', isMac)})`
        dom.append(more)
      }
      return { dom }
    },
  }
}

/** Signature help, on request and while a call is typed. */
export function createJavaParameterInfo(): { extension: Extension; show: (view: EditorView) => boolean } {
  const setInfo = StateEffect.define<ParameterInfo | null>()
  /** Changes whenever an answer that is still awaited is no longer wanted. */
  let request = 0
  /** Runs while a call was begun and the pause that opens the info has not come yet. */
  let pause: ReturnType<typeof setTimeout> | undefined
  const cancel = (): void => {
    request += 1
    clearTimeout(pause)
    pause = undefined
  }
  const field = StateField.define<ParameterInfo | null>({
    create: () => null,
    update(value, transaction) {
      for (const effect of transaction.effects) if (effect.is(setInfo)) return effect.value
      return value && !transaction.annotation(documentLoad) ? follow(value, transaction) : null
    },
    provide: (stateField) => showTooltip.from(stateField, (info) => info && parameterTooltip(info)),
  })
  const close = (view: EditorView): boolean => {
    cancel()
    if (!view.state.field(field)) return false
    view.dispatch({ effects: setInfo.of(null) })
    return true
  }
  const open = (view: EditorView, automatic: boolean): boolean => {
    const callAt = automatic ? javaParameterCallAt : requestedCall
    const call = callAt(view.state)
    if (!call) {
      close(view)
      return false
    }
    cancel()
    const current = request
    // The call of a method without parameters, or of one that is not known yet, may be an argument itself.
    const described = automatic ? describedCall(view.state) : call
    const isRequested = !automatic || view.state.field(field)?.automatic === false
    if (described) {
      view.dispatch({ effects: setInfo.of({ call: described, model: javaTypeModel(view.state), automatic: !isRequested }) })
    }
    if (call.candidates.length > 0) return true
    void lookUpJavaTypes(view).then((found) => {
      if (request !== current) return
      const awaited = callAt(view.state)
      // A class that is found may lead to the next one.
      if (awaited?.argumentList.from === call.argumentList.from && (found || awaited.candidates.length > 0)) open(view, automatic)
      else if (!automatic) close(view)
    })
    return true
  }
  const wait = (view: EditorView): void => {
    clearTimeout(pause)
    pause = setTimeout(() => { open(view, true) }, AUTOMATIC_DELAY_MS)
  }
  return {
    show: (view) => open(view, false),
    extension: [
      field,
      ViewPlugin.define(() => ({ destroy: cancel })),
      keymap.of([{ key: 'Escape', run: close }]),
      EditorView.domEventHandlers({ blur: (_event, view) => { close(view) } }),
      EditorView.updateListener.of((update) => {
        if (update.transactions.some((transaction) => transaction.annotation(documentLoad))) cancel()
        if (mayStartArgument(update) && startsArgument(update.state)) {
          if (!update.state.field(field)) return wait(update.view)
          const current = request
          // A listener cannot dispatch during an update.
          queueMicrotask(() => { if (request === current) open(update.view, true) })
        } else if (pause !== undefined) {
          if (update.docChanged) wait(update.view)
          else if (update.selectionSet) cancel()
        }
      }),
      EditorView.baseTheme({
        '.cm-parameter-info': { maxHeight: '280px', maxWidth: 'min(720px, 90vw)', overflow: 'auto', padding: '3px 10px', fontSize: '13px' },
        '.cm-parameter-signature, .cm-parameter-more': { padding: '1px 0', whiteSpace: 'nowrap', color: 'var(--text-dim)' },
        '.cm-parameter-signature strong': { color: 'var(--text)', fontWeight: '700' },
      }),
    ],
  }
}
