import { pickedCompletion } from '@codemirror/autocomplete'
import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state'
import { EditorView, ViewPlugin, keymap, showTooltip, type Tooltip, type ViewUpdate } from '@codemirror/view'
import { rowTypeText } from '../completions/members'
import type { JavaCall, JavaMethod, JavaTypeModel } from '../java-types'
import { documentLoad } from './document-load'
import { javaTypeModel, lookUpJavaTypes } from './type-model'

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
      for (const method of applicable(info.call)) dom.append(signatureRow(info, method))
      return { dom }
    },
  }
}

/** Signature help, on request and while a call is typed. */
export function createJavaParameterInfo(): { extension: Extension; show: (view: EditorView) => boolean } {
  const setInfo = StateEffect.define<ParameterInfo | null>()
  /** Changes whenever an answer that is still awaited is no longer wanted. */
  let request = 0
  const field = StateField.define<ParameterInfo | null>({
    create: () => null,
    update(value, transaction) {
      for (const effect of transaction.effects) if (effect.is(setInfo)) return effect.value
      return value && !transaction.annotation(documentLoad) ? follow(value, transaction) : null
    },
    provide: (stateField) => showTooltip.from(stateField, (info) => info && parameterTooltip(info)),
  })
  const close = (view: EditorView): boolean => {
    request += 1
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
    const current = ++request
    if (!automatic || takesParameters(call)) {
      view.dispatch({ effects: setInfo.of({ call, model: javaTypeModel(view.state), automatic }) })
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
  return {
    show: (view) => open(view, false),
    extension: [
      field,
      ViewPlugin.define(() => ({ destroy() { request += 1 } })),
      keymap.of([{ key: 'Escape', run: close }]),
      EditorView.domEventHandlers({ blur: (_event, view) => { close(view) } }),
      EditorView.updateListener.of((update) => {
        if (update.transactions.some((transaction) => transaction.annotation(documentLoad))) request += 1
        if (!mayStartArgument(update)) return
        const current = request
        // A listener cannot dispatch during an update.
        queueMicrotask(() => {
          if (request === current && startsArgument(update.view.state)) open(update.view, true)
        })
      }),
      EditorView.baseTheme({
        '.cm-parameter-info': { maxHeight: '280px', maxWidth: 'min(720px, 90vw)', overflow: 'auto', padding: '4px 12px', fontSize: '13px' },
        '.cm-parameter-signature': { padding: '7px 0', whiteSpace: 'nowrap', color: 'var(--text-dim)', borderBottom: '1px solid var(--border)' },
        '.cm-parameter-signature:last-child': { borderBottom: 'none' },
        '.cm-parameter-signature strong': { color: 'var(--text)', fontWeight: '700' },
      }),
    ],
  }
}
