import { EditorSelection, type Extension } from '@codemirror/state'
import { EditorView, ViewPlugin, type PluginValue } from '@codemirror/view'

/**
 * WebKitGTK reports the same vendor as Safari, and the editor library then
 * treats a key right after a composition as the one that confirmed it, which
 * Safari sends late. Here such a key still has the code 229. A key with a code
 * of its own has not been acted on, so it is marked like the key events that
 * the library sends itself, which it never drops.
 */
function keepKeyAfterComposition(event: KeyboardEvent): void {
  if (!event.isComposing && event.keyCode !== 229) (event as KeyboardEvent & { synthetic?: boolean }).synthetic = true
}

/**
 * Type a closer again that already stands behind every cursor. WebKitGTK
 * commits a closer together with the syllable before it, as composed text,
 * which input handlers leave alone; now they can step over the old one.
 */
function retypeCloser(view: EditorView, closer: string): void {
  const { state } = view
  if (state.readOnly || state.selection.ranges.some(({ empty, head }) => (
    !empty || state.sliceDoc(head - 1, head + 1) !== closer + closer
  ))) return
  view.dispatch({
    ...state.changeByRange(({ head }) => ({
      changes: { from: head - 1, to: head }, range: EditorSelection.cursor(head - 1),
    })),
    userEvent: 'input.type.compose',
  })
  const { from, to } = view.state.selection.main
  const insert = () => view.state.update(view.state.replaceSelection(closer), {
    scrollIntoView: true, userEvent: 'input.type.compose',
  })
  const handled = view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, closer, insert))
  if (!handled) view.dispatch(insert())
}

class WebKitGtkComposition implements PluginValue {
  private preeditDeleted = false

  constructor(private readonly view: EditorView) {
    view.contentDOM.addEventListener('keydown', keepKeyAfterComposition, true)
  }

  /**
   * When the composed text changes how its line is highlighted, the line is
   * drawn again. WebKitGTK then takes the text out and puts it back at the
   * start of the line, although the selection it reports is right. Setting that
   * selection again gives the text its place back.
   */
  beforeInput({ inputType }: InputEvent): void {
    const selection = this.view.contentDOM.ownerDocument.getSelection()
    if (this.preeditDeleted && /^insert(?:CompositionText|FromComposition)$/.test(inputType) && selection?.focusNode) {
      selection.collapse(selection.focusNode, selection.focusOffset)
    }
    this.preeditDeleted = /^delete(?:ByComposition|CompositionText)$/.test(inputType)
  }

  compositionEnd({ data }: CompositionEvent): void {
    const closer = /[)\]}>"';]$/.exec(data)?.[0]
    // The library still counts this event as part of the composition.
    if (closer) queueMicrotask(() => retypeCloser(this.view, closer))
  }
}

/** Keep what is typed with an input method where the cursor is. Only WebKitGTK needs help with it. */
export function inputMethodComposition(macPlatform: boolean): Extension {
  if (macPlatform || typeof navigator === 'undefined' || !/Apple Computer/.test(navigator.vendor)) return []
  return ViewPlugin.fromClass(WebKitGtkComposition, {
    eventObservers: {
      beforeinput(event) { this.beforeInput(event) },
      compositionend(event) { this.compositionEnd(event) },
    },
  })
}
