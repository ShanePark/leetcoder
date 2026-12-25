import {
  autocompletion,
  clearSnippet,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  completionStatus,
  prevSnippetField,
  snippetKeymap,
  startCompletion,
} from '@codemirror/autocomplete'
import { java, keepJavaTree } from './java-language'
import {
  foldEffect,
  foldGutter,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language'
import {
  defaultKeymap,
  deleteLine,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  redo,
  selectAll,
  undo,
} from '@codemirror/commands'
import {
  EditorState,
  Prec,
  Transaction,
} from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  tooltips,
} from '@codemirror/view'
import {
  javaCompletionSource,
  finishJavaTemplate,
  javaIterTemplateExtension,
  maskJavaCommentsAndLiterals,
} from './completions'
import { replacingRestOfWord } from './completions/accept'
import { acceptedWordSpacing } from './completions/keywords'
import type { JavaTypeMembersMetadata } from './backend'
import { createEditorFontSizeControls } from './editor/font-size'
import { createJavaParameterInfo } from './editor/parameter-info'
import { javaTypeLookup } from './editor/type-model'
import {
  psLibraryExtension,
  readPsLibraryMetadata,
  setPsLibraryMetadata,
  type PsLibraryMetadata,
} from './completions/library'
import { introduceVariableForTemplate } from './completions/templates'
import type { ClipboardBridge } from './clipboard'
import { createClipboardBridge } from './clipboard'
import {
  platformShortcutBindings,
  shortcutBindings,
  shortcutLabel,
  type WorkspaceShortcutId,
} from './shortcuts'
import { javaAutoImports, javaImportPruning } from './editor/auto-import'
import { foldableImportBlock, javaFolding, javaImportFolding } from './editor/import-folding'
import { handleJavaIdentifierCallInput } from './editor/method-call-input'
import { leetcoderHighlight, leetcoderTheme } from './editor/theme'
import { javaBracketMatching } from './editor/bracket-matching'
import { deleteJavaBracketPair, handleJavaCloserInput } from './editor/closer-input'
import { inputMethodComposition } from './editor/composition'
import { javaIndentation } from './editor/java-indent'
import { completionHistory, insertSingleCompletion, startCompletionOrInsertSingle } from './editor/single-completion'
import {
  findBareJavaTest,
  findJavaTestMethodAt,
  findJavaTestMethodMarkers,
  type BareJavaTestLookup,
} from './editor/test-markers'
import {
  AI_TESTS_USER_EVENT,
  applyAiCaseTestStatements,
  applyAiTestStatements,
  findAiCaseTestSlot,
  listJavaMethodHeaders,
  planAiCaseTestInsertion,
  planAiTestInsertion,
  type AiCaseTestResult,
  type AiTestResult,
} from './editor/ai-tests'
import {
  aiInsertionEffect,
  aiPendingEffect,
  aiPendingExtension,
  clearAiPendingEffect,
  readAiPending,
  type AiPendingKind,
  type AiPendingStatus,
} from './editor/ai-pending'
import {
  buildTestRunMarkers,
  failureDecorations,
  failureMarkers,
  setEditorIssues,
  testMethodMarkers,
  type EditorIssue,
} from './editor/gutters'
import { diagnosticHoverTooltips, goToNextDiagnostic, showDiagnosticAtLine } from './editor/diagnostics'
import { debugOutputHighlighting } from './editor/debug-output'
import {
  cutSelectionOrLine,
  copySelectedText,
  duplicateLineOrSelection,
  expandJavaTemplateOnTab,
  extractJavaMethod,
  inlineJavaField,
  insertClassJavaDoc,
  insertJavaNewline,
  insertJavaTab,
  introduceJavaVariable,
  introduceJavaVariableForTemplate,
  javaReindentOnInput,
  lineDocumentChanges,
  moveJavaStatementDown,
  moveJavaStatementUp,
  reformatJavaDocument,
  rememberNativeCopy,
  smartBackspaceInIndentation,
  startNewJavaLine,
  startNewJavaLineAbove,
  toggleJavaComment,
} from './editor/editing'
import {
  completeJavaStatement,
  moveToJavaLineEnd,
} from './editor/statement-completion'
import {
  handleJavaPaste,
  pasteJavaClipboard,
} from './editor/paste'
import {
  canRenameJavaSymbol,
  isJavaRenameActive,
  javaRenameExtension,
  leaveJavaRename,
  renameJavaSymbol,
} from './editor/rename'
import { fieldEnds, moveToFieldEnd } from './editor/field-ends'
import { javaSymbolHighlights } from './editor/symbol-highlighting'
import { findInFile, openFind } from './editor/find'
import {
  definitionHover,
  definitionJumps,
  goBack,
  goForward,
  goToDefinition,
  isDefinitionTarget,
  javaDefinitionHoverRange,
  setDefinitionHover,
} from './editor/definition-navigation'
import { documentLoad, resettableHistory, resetUndoHistory } from './editor/document-load'
import {
  javaIntentionsExtension,
  javaIntentionsAt,
  planJavaMethodCreation,
  hasJavaIntentions,
  showJavaIntentions,
} from './editor/intentions'

export { javaAutoImports } from './editor/auto-import'
export { handleJavaIdentifierCallInput } from './editor/method-call-input'
export {
  expandJavaTemplateOnTab,
  extractJavaMethod,
  inlineJavaField,
  formatJavaDocClipboard,
  introduceJavaVariable,
  planJavaDocInsertion,
  reformatJavaDocument,
  selectedLineBlocks,
  copySelectedText,
} from './editor/editing'
export type { JavaDocInsertion } from './editor/editing'
export {
  javaIntentionsExtension,
  javaIntentionsAt,
  planJavaMethodCreation,
  showJavaIntentions,
} from './editor/intentions'
export type {
  JavaIntention,
  JavaIntentionChange,
  JavaMethodCreationPlan,
  JavaMethodParameter,
} from './editor/intentions'
export {
  completeJavaStatement,
  moveToJavaLineEnd,
  planJavaStatementCompletion,
} from './editor/statement-completion'
export type { JavaStatementCompletion } from './editor/statement-completion'

export { findJavaTestMethodAt, findJavaTestMethodMarkers }
export type { JavaTestMethodMarker } from './editor/test-markers'
export type { AiCaseTestResult, AiTestRejectionReason, AiTestResult } from './editor/ai-tests'
export type { AiPendingKind, AiPendingStatus } from './editor/ai-pending'
export type { EditorIssue } from './editor/gutters'
export { buildTestRunMarkers } from './editor/gutters'

export type AiTestStub = BareJavaTestLookup['status']

/** What AI test generation reads from the current document. */
export interface AiTestContext {
  stub: AiTestStub
  methodHeaders: string[]
  /** A class body exists that a failing case's test method can join. */
  canAddCase: boolean
}

/** A right-click in the code, with its menu's commands; null where one does not apply. */
export interface EditorContextMenuRequest {
  x: number
  y: number
  showContextActions: (() => void) | null
  cut: (() => void) | null
  copy: (() => void) | null
  paste: () => void
  selectAll: () => void
  rename: (() => void) | null
  run: (() => void) | null
  /** The test `run` starts, or null when it starts all of them. */
  testMethod: string | null
}

export interface EditorCallbacks {
  storage?: Storage
  onChange?: (source: string) => void
  onSave?: () => boolean | void
  onRun?: () => boolean | void
  onRunTestAtCursor?: (methodName: string | null) => boolean | void
  /** Called after the cursor moves or the document changes. */
  onCursorChange?: () => void
  onShowShortcuts?: () => void
  onShowSettings?: () => void
  onFocusFileSearch?: () => void
  onSearchProject?: () => void
  /** Tool-window and Git shortcuts, handled by the app wherever focus is. */
  onWorkspaceShortcut?: (id: WorkspaceShortcutId) => void
  onRefactorError?: (message: string) => void
  /** Rename symbol was used on the file's public type, whose name the file shares. */
  onRenameFile?: () => void
  /** A name typed in place was accepted or restored, which need not change the text any more. */
  onRenameEnd?: () => void
  /** Replaces the webview's own context menu over the code. */
  onContextMenu?: (request: EditorContextMenuRequest) => void
  /** Overridable so tests can drive clipboard shortcuts without a system clipboard. */
  clipboard?: ClipboardBridge
  /** Inspect requested Java types for member completion in the active project. */
  requestJavaTypeMembers?: (typeNames: string[]) => Promise<JavaTypeMembersMetadata>
}

export type TestRunShortcutPlatform = 'mac' | 'other'

/** The platform-specific shortcut shown on each source-level test action. */
export function testRunShortcutLabel(platform: TestRunShortcutPlatform): string {
  return shortcutLabel('run-test-at-cursor', platform === 'mac')
}

function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false
  }
  return /Mac|iPhone|iPad|iPod/i.test(`${navigator.platform} ${navigator.userAgent}`)
}

export interface JavaDocAltShortcutEvent {
  code: string
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
  ctrlKey: boolean
}

/** A click that goes to the definition. With Shift it changes the selection instead. */
export function isDefinitionClick(
  event: Pick<MouseEvent, 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey'>,
): boolean {
  return (event.metaKey || event.altKey || event.ctrlKey) && !event.shiftKey
}

/** Match the macOS Option form without consuming unrelated modified keystrokes. */
export function isJavaDocAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyJ'
    && event.shiftKey
    && event.altKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match shifted punctuation by physical key, including composed Option glyphs. */
export function isFontSizeShortcut(event: JavaDocAltShortcutEvent, code: 'Equal' | 'Minus', macPlatform: boolean): boolean {
  return event.code === code && event.shiftKey
    && Number(event.metaKey) + Number(event.ctrlKey) + Number(event.altKey) === 1
    && (event.altKey || (macPlatform ? event.metaKey : event.ctrlKey))
}

export function isIncreaseFontSizeAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.altKey && isFontSizeShortcut(event, 'Equal', false)
}

export function isDecreaseFontSizeAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.altKey && isFontSizeShortcut(event, 'Minus', false)
}

/** Match the Option+D form, including macOS layouts that report a typed glyph. */
export function isLineDuplicateAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyD'
    && event.altKey
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Option+Backspace form when the keymap cannot consume it. */
export function isLineDeleteAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'Backspace'
    && event.altKey
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/**
 * macOS turns Option+letter into a typed glyph, so CodeMirror's key names
 * never match those bindings. These matchers work from `event.code`, which
 * stays on the physical key.
 */
function isPlainAltShortcut(event: JavaDocAltShortcutEvent, code: string): boolean {
  return event.code === code
    && event.altKey
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Option+X form when the keymap cannot consume it. */
export function isLineCutAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyX')
}

/** Match the Option+V form when the keymap cannot consume it. */
export function isPasteAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyV')
}

/** Match the Option+C form when the keymap cannot consume it. */
export function isCopyAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyC')
}

/** Match the Option+A form of Select All on its physical key. */
export function isSelectAllAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyA')
}

/** Match the plain Option+/ form that toggles a line comment. */
export function isToggleCommentAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Slash')
}

/** Match the shifted Option+/ form that opens the shortcut list. */
export function isShortcutHelpAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'Slash'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Option+S form when the keymap cannot consume it. */
export function isSaveAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyS')
}

/** Match the Option+Z form when the keymap cannot consume it. */
export function isUndoAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyZ')
}

/** Match the Shift+Option+Z form when the keymap cannot consume it. */
export function isRedoAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyZ'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match Cmd/Ctrl+Option+L, the reformat shortcut, on either platform. */
export function isReformatShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyL'
    && event.altKey
    && !event.shiftKey
    && (event.metaKey || event.ctrlKey)
}

/** Match the Shift+Option+Enter form of Complete Current Statement. */
export function isCompleteStatementAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'Enter'
    && event.shiftKey
    && event.altKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the plain Option+Enter form of the editor intentions menu. */
export function isShowIntentionsAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'Enter'
    && event.altKey
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match parameter info on the physical P key when Option produces a glyph. */
export function isParameterInfoAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyP')
}

/** Match the Option+Right Arrow form of Move to Line End. */
export function isLineEndAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'ArrowRight'
    && event.altKey
    && !event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Linux physical-key form for moving a line one row upward. */
export function isMoveLineUpAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'ArrowUp'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Linux physical-key form for moving a line one row downward. */
export function isMoveLineDownAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'ArrowDown'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the Linux physical-key form of the Settings shortcut. */
export function isSettingsAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Comma')
}

/** Match the physical Linux Alt+Shift+O form of the file-search shortcut. */
export function isFileSearchAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyO'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the physical Linux Alt+F form of the find-in-file shortcut, without Shift. */
export function isFindAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyF')
}

/** Match the physical Linux Alt+B form of Go to Definition. */
export function isGoToDefinitionAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyB')
}

/** Match the physical Linux Alt+Shift+F form of the project-search shortcut. */
export function isProjectSearchAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyF'
    && event.altKey
    && event.shiftKey
    && !event.metaKey
    && !event.ctrlKey
}

/** Match the cross-platform Ctrl/Command+Option+V chord by physical key. */
export function isIntroduceVariableShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyV'
    && event.altKey
    && !event.shiftKey
    && (event.metaKey !== event.ctrlKey)
}

/** Match the cross-platform Ctrl/Command+Option+M chord by physical key. */
export function isExtractMethodShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyM'
    && event.altKey
    && !event.shiftKey
    && (event.metaKey !== event.ctrlKey)
}

/** Match the cross-platform Ctrl/Command+Option+N chord by physical key. */
export function isInlineFieldShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyN'
    && event.altKey
    && !event.shiftKey
    && (event.metaKey !== event.ctrlKey)
}

/** Match the Linux Alt+1 form of the Problems tab shortcut by physical key. */
export function isShowProblemsTabAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Digit1')
}

/** Match the Linux Alt+2 form of the Description tab shortcut by physical key. */
export function isShowDescriptionTabAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Digit2')
}

/** Match the Linux Alt+4 form of the Tests panel shortcut by physical key. */
export function isShowTestsPanelAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Digit4')
}

/** Match the Linux Alt+9 form of the Git panel shortcut by physical key. */
export function isShowGitPanelAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'Digit9')
}

/** Match the Linux Alt+K form of the commit shortcut by physical key. */
export function isGitCommitAltShortcut(event: JavaDocAltShortcutEvent): boolean {
  return isPlainAltShortcut(event, 'KeyK')
}

/** Match the cross-platform Ctrl/Command+Option+K commit-and-push chord by physical key. */
export function isGitCommitPushShortcut(event: JavaDocAltShortcutEvent): boolean {
  return event.code === 'KeyK'
    && event.altKey
    && !event.shiftKey
    && (event.metaKey !== event.ctrlKey)
}

/** A deliberately small CodeMirror wrapper used by the single editor pane. */
export class JavaEditor {
  readonly view: EditorView

  constructor(parent: HTMLElement, callbacks: EditorCallbacks = {}) {
    const macPlatform = isMacPlatform()
    const fontSize = createEditorFontSizeControls(macPlatform, callbacks.storage)
    const parameterInfo = createJavaParameterInfo()
    const save = () => callbacks.onSave?.() !== false
    const run = () => callbacks.onRun?.() !== false
    const runTestAtCursor = (view: EditorView): boolean => {
      leaveJavaRename(view)
      const methodName = findJavaTestMethodAt(view.state)
      // Returning true even when no callback is installed keeps the browser's
      // Ctrl+R refresh shortcut from escaping the editor.
      return callbacks.onRunTestAtCursor?.(methodName) !== false
    }
    const bindings = (id: string): readonly string[] => platformShortcutBindings(id, macPlatform)
    // Off macOS the webview turns Ctrl+X/C/V into clipboard events, which edit in
    // the same key press; the commands below reach the clipboard asynchronously.
    const clipboardBindings = (id: string): readonly string[] => (
      bindings(id).filter((binding) => macPlatform || !binding.includes('Mod-'))
    )
    const runTestAtCursorShortcuts = bindings('run-test-at-cursor')
    const runAllTestsShortcuts = bindings('run-test')
    const duplicateLineShortcuts = bindings('duplicate-line')
    const deleteLineShortcuts = bindings('delete-line')
    const cutLineShortcuts = clipboardBindings('cut-line')
    const copyShortcuts = clipboardBindings('copy')
    const pasteShortcuts = clipboardBindings('paste')
    const selectAllShortcuts = bindings('select-all')
    const javaDocShortcuts = bindings('insert-javadoc')
    const completeStatementShortcuts = bindings('complete-statement')
    const toggleCommentShortcuts = bindings('toggle-comment')
    const undoShortcuts = bindings('undo')
    const redoShortcuts = bindings('redo')
    const moveLineUpShortcuts = bindings('move-line-up')
    const moveLineDownShortcuts = bindings('move-line-down')
    const reformatShortcuts = bindings('reformat')
    const completeShortcuts = bindings('complete')
    const saveShortcuts = bindings('save')
    const lineEndShortcuts = bindings('move-to-line-end')
    const showShortcutsBindings = bindings('show-shortcuts')
    const settingsShortcuts = bindings('open-settings')
    const fileSearchShortcuts = bindings('focus-file-search')
    const findShortcuts = bindings('find')
    const projectSearchShortcuts = shortcutBindings('search-project')
    const introduceVariableShortcuts = bindings('introduce-variable')
    const extractMethodShortcuts = bindings('extract-method')
    const inlineFieldShortcuts = bindings('inline-field')
    const renameMethodShortcuts = bindings('rename-method')
    const nextErrorShortcuts = bindings('next-error')
    const finishTemplateShortcuts = bindings('finish-template')
    const showIntentionsShortcuts = shortcutBindings('show-intentions')
    const parameterInfoShortcuts = shortcutBindings('show-parameter-info')
    const shortcutLabel = testRunShortcutLabel(macPlatform ? 'mac' : 'other')
    const moveToLineEnd = (view: EditorView): boolean => moveToFieldEnd(view) || moveToJavaLineEnd(view)
    const clipboard = callbacks.clipboard ?? createClipboardBridge()
    const cut = (view: EditorView): boolean => cutSelectionOrLine(view, clipboard)
    const introduceVariable = (view: EditorView): boolean => introduceJavaVariable(view, callbacks.onRefactorError)
    const extractMethod = (view: EditorView): boolean => extractJavaMethod(view, callbacks.onRefactorError)
    const inlineField = (view: EditorView): boolean => inlineJavaField(view, callbacks.onRefactorError)
    const reformat = (view: EditorView): boolean => reformatJavaDocument(view, callbacks.onRefactorError)
    const renameSymbol = (view: EditorView): boolean => (
      renameJavaSymbol(view, callbacks.onRefactorError, callbacks.onRenameFile)
    )
    const showIntentions = (view: EditorView): boolean => showJavaIntentions(view, callbacks.onRefactorError)
    const showShortcuts = (): boolean => {
      callbacks.onShowShortcuts?.()
      return true
    }
    const showSettings = (): boolean => {
      callbacks.onShowSettings?.()
      return true
    }
    const focusFileSearch = (): boolean => {
      callbacks.onFocusFileSearch?.()
      return true
    }
    const searchProject = (): boolean => {
      callbacks.onSearchProject?.()
      return true
    }
    const workspaceShortcut = (id: WorkspaceShortcutId) => (): boolean => {
      callbacks.onWorkspaceShortcut?.(id)
      return true
    }
    const copySelection = (view: EditorView): boolean => {
      // Consume Alt+C even without a selection so a composed character is not
      // inserted on layouts where the browser treats Alt+C as text input.
      copySelectedText(view.state, clipboard)
      return true
    }

    const pasteFromClipboard = (view: EditorView): boolean => pasteJavaClipboard(view, clipboard)

    const testMethodFromGutterEvent = (event: Event): string | null => {
      const target = event.target
      if (!(target instanceof Element)) {
        return null
      }
      return target.closest<HTMLElement>('.cm-test-run-button')?.dataset.testMethod ?? null
    }
    const insertJavaDoc = (view: EditorView): boolean => insertClassJavaDoc(view, clipboard)
    const goToDefinitionAtCursor = (view: EditorView): boolean => {
      goToDefinition(view, view.state.selection.main.head, callbacks.onRefactorError)
      return true
    }
    let hoveredDefinition = ''

    const updateDefinitionHover = (view: EditorView, event: MouseEvent): void => {
      const modifierHeld = isDefinitionClick(event)
      const position = modifierHeld
        ? view.posAtCoords({ x: event.clientX, y: event.clientY })
        : null
      const highlight = modifierHeld && position !== null
        ? javaDefinitionHoverRange(view.state, position)
        : null
      const range = highlight ? `${highlight.from}:${highlight.to}` : ''
      if (range === hoveredDefinition) {
        return
      }
      hoveredDefinition = range
      view.dispatch({
        effects: setDefinitionHover.of(highlight),
      })
    }

    const clearDefinitionHover = (view: EditorView): void => {
      if (!hoveredDefinition) {
        return
      }
      hoveredDefinition = ''
      view.dispatch({ effects: setDefinitionHover.of(null) })
    }

    // Linux app shortcuts use the physical Alt key. Register them from
    // `event.code` at the highest precedence so CodeMirror's built-in
    // Alt+Shift+Arrow line-copy commands cannot consume the chord first.
    const altShortcutCommands: Array<[
      (event: JavaDocAltShortcutEvent) => boolean,
      (view: EditorView) => boolean,
    ]> = [
      [isIncreaseFontSizeAltShortcut, fontSize.increase],
      [isDecreaseFontSizeAltShortcut, fontSize.decrease],
      [(event) => !event.altKey && isFontSizeShortcut(event, 'Equal', macPlatform), fontSize.increase],
      [(event) => !event.altKey && isFontSizeShortcut(event, 'Minus', macPlatform), fontSize.decrease],
      ...(!macPlatform ? [
        [isJavaDocAltShortcut, insertJavaDoc],
        [isLineDuplicateAltShortcut, duplicateLineOrSelection],
        [isLineDeleteAltShortcut, deleteLine],
        [isLineCutAltShortcut, cut],
        [isCopyAltShortcut, copySelection],
        [isPasteAltShortcut, pasteFromClipboard],
        [isSelectAllAltShortcut, selectAll],
        [isToggleCommentAltShortcut, toggleJavaComment],
        [isShortcutHelpAltShortcut, showShortcuts],
        [isSaveAltShortcut, save],
        [isRedoAltShortcut, redo],
        [isUndoAltShortcut, undo],
        [isCompleteStatementAltShortcut, completeJavaStatement],
        [isShowIntentionsAltShortcut, showIntentions],
        [isLineEndAltShortcut, moveToLineEnd],
        [isMoveLineUpAltShortcut, moveJavaStatementUp],
        [isMoveLineDownAltShortcut, moveJavaStatementDown],
        [isSettingsAltShortcut, showSettings],
        [isFileSearchAltShortcut, focusFileSearch],
        [isFindAltShortcut, openFind],
        [isGoToDefinitionAltShortcut, goToDefinitionAtCursor],
        [isShowProblemsTabAltShortcut, workspaceShortcut('show-problems-tab')],
        [isShowDescriptionTabAltShortcut, workspaceShortcut('show-description-tab')],
        [isShowTestsPanelAltShortcut, workspaceShortcut('show-tests-panel')],
        [isShowGitPanelAltShortcut, workspaceShortcut('show-git-panel')],
        [isGitCommitAltShortcut, workspaceShortcut('git-commit')],
      ] as Array<[(event: JavaDocAltShortcutEvent) => boolean, (view: EditorView) => boolean]> : []),
      [isProjectSearchAltShortcut, searchProject],
      [isParameterInfoAltShortcut, parameterInfo.show],
      [isReformatShortcut, reformat],
      [isIntroduceVariableShortcut, introduceVariable],
      [isExtractMethodShortcut, extractMethod],
      [isInlineFieldShortcut, inlineField],
      // The other workspace chords (Cmd+1/2/4/9/K on macOS, Ctrl+K elsewhere)
      // are not in the keymap: they reach the app's window handler, which would otherwise
      // run them a second time. This handler stops propagation.
      [isGitCommitPushShortcut, workspaceShortcut('git-commit-push')],
    ]

    const commandBindings = (
      keys: readonly string[],
      command: (view: EditorView) => boolean,
      preventDefault = true,
    ) => keys.map((key) => ({ key, run: command, preventDefault }))

    const state = EditorState.create({
      doc: '',
      extensions: [
        leetcoderTheme,
        fontSize.extension,
        syntaxHighlighting(leetcoderHighlight),
        java(),
        javaIterTemplateExtension,
        introduceVariableForTemplate.of((view, expression, keyTo) => (
          introduceJavaVariableForTemplate(view, expression, keyTo, callbacks.onRefactorError)
        )),
        psLibraryExtension,
        javaAutoImports,
        javaImportPruning,
        javaFolding,
        javaImportFolding,
        lineNumbers(),
        foldGutter(),
        highlightActiveLineGutter(),
        testMethodMarkers,
        failureMarkers,
        debugOutputHighlighting(callbacks.onRefactorError),
        failureDecorations,
        aiPendingExtension,
        diagnosticHoverTooltips,
        definitionHover,
        definitionJumps,
        javaSymbolHighlights,
        findInFile,
        gutter({
          class: 'cm-failure-gutter',
          markers: (view) => view.state.field(failureMarkers),
          domEventHandlers: {
            mousedown: (_view, _line, event) => {
              const target = event.target
              if (!(target instanceof Element) || !target.closest('.cm-failure-marker')) return false
              event.stopPropagation()
              return true
            },
            click: (view, line, event) => {
              const target = event.target
              if (!(target instanceof Element) || !target.closest('.cm-failure-marker')) return false
              event.preventDefault()
              event.stopPropagation()
              return showDiagnosticAtLine(view, view.state.doc.lineAt(line.from).number)
            },
          },
        }),
        gutter({
          class: 'cm-test-gutter',
          markers: (view) => buildTestRunMarkers(
            view.state.field(testMethodMarkers),
            shortcutLabel,
          ),
          domEventHandlers: {
            mousedown: (_view, _line, event) => {
              if (!testMethodFromGutterEvent(event)) {
                return false
              }
              event.stopPropagation()
              return true
            },
            click: (_view, _line, event) => {
              const methodName = testMethodFromGutterEvent(event)
              if (!methodName) {
                return false
              }
              event.stopPropagation()
              callbacks.onRunTestAtCursor?.(methodName)
              return true
            },
          },
        }),
        resettableHistory,
        drawSelection(),
        highlightActiveLine(),
        highlightSpecialChars(),
        inputMethodComposition(macPlatform),
        // Correct a stale native range before closeBrackets uses it.
        Prec.high(EditorView.inputHandler.of(handleJavaIdentifierCallInput)),
        EditorView.inputHandler.of(handleJavaCloserInput),
        closeBrackets(),
        javaBracketMatching(),
        indentUnit.of('    '),
        javaIndentation,
        EditorState.tabSize.of(4),
        EditorState.allowMultipleSelections.of(true),
        // The platform default adds a cursor on Ctrl/Cmd+click, which is the
        // go-to-definition click here and would leave the next key typing in
        // two places.
        EditorView.clickAddsSelectionRange.of((event) => event.altKey && event.shiftKey),
        indentOnInput(),
        javaReindentOnInput,
        javaIntentionsExtension,
        parameterInfo.extension,
        javaTypeLookup(callbacks.requestJavaTypeMembers),
        // Run before autocompletion's own Prec.highest Enter binding so an
        // accepted completion can also finish an already active live
        // template in the same key press.
        Prec.highest(keymap.of(commandBindings(showIntentionsShortcuts, showIntentions))),
        javaRenameExtension,
        fieldEnds,
        Prec.highest(keymap.of(commandBindings(finishTemplateShortcuts, finishJavaTemplate, false))),
        // An active template takes these keys before all others, so Tab has to be left to `expand-template`.
        snippetKeymap.of([
          { key: 'Shift-Tab', run: prevSnippetField },
          { key: 'Escape', run: (target) => closeCompletion(target) || clearSnippet(target) },
        ]),
        // Autocompletion's own Prec.highest keymap also binds Ctrl-Space to a
        // plain popup start; this command must run first.
        Prec.highest(keymap.of(commandBindings(completeShortcuts, startCompletionOrInsertSingle, false))),
        keymap.of([
          { key: 'Backspace', run: deleteJavaBracketPair },
          ...closeBracketsKeymap,
          { key: 'Backspace', run: smartBackspaceInIndentation },
          ...completionKeymap,
          { key: 'Enter', run: insertJavaNewline },
          { key: 'Tab', run: insertJavaTab },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        Prec.high(keymap.of([
          ...commandBindings(shortcutBindings('increase-editor-font-size'), fontSize.increase),
          ...commandBindings(shortcutBindings('decrease-editor-font-size'), fontSize.decrease),
          ...commandBindings(parameterInfoShortcuts, parameterInfo.show),
          ...commandBindings(bindings('expand-template'), replacingRestOfWord(expandJavaTemplateOnTab), false),
          // Run chords intentionally use Ctrl on both macOS and Linux.
          ...commandBindings(saveShortcuts, save),
          ...commandBindings(runTestAtCursorShortcuts, runTestAtCursor),
          ...commandBindings(runAllTestsShortcuts, run),
          ...commandBindings(javaDocShortcuts, insertJavaDoc, false),
          ...commandBindings(completeStatementShortcuts, completeJavaStatement),
          ...commandBindings(bindings('new-line-below'), startNewJavaLine),
          ...commandBindings(bindings('new-line-above'), startNewJavaLineAbove),
          ...commandBindings(lineEndShortcuts, moveToLineEnd),
          ...commandBindings(moveLineUpShortcuts, moveJavaStatementUp),
          ...commandBindings(moveLineDownShortcuts, moveJavaStatementDown),
          ...commandBindings(introduceVariableShortcuts, introduceVariable),
          ...commandBindings(extractMethodShortcuts, extractMethod),
          ...commandBindings(inlineFieldShortcuts, inlineField),
          ...commandBindings(renameMethodShortcuts, renameSymbol),
          ...commandBindings(nextErrorShortcuts, goToNextDiagnostic),
          ...commandBindings(bindings('goto-definition'), goToDefinitionAtCursor),
          ...commandBindings(bindings('go-back'), goBack),
          ...commandBindings(bindings('go-forward'), goForward),
          // Familiar line-editing shortcuts. CodeMirror's built-in
          // commands handle selected line blocks and multiple cursors while
          // preserving the document's configured line separator.
          ...commandBindings(duplicateLineShortcuts, duplicateLineOrSelection),
          ...commandBindings(deleteLineShortcuts, deleteLine),
          ...commandBindings(cutLineShortcuts, cut),
          ...commandBindings(copyShortcuts, copySelection),
          ...commandBindings(pasteShortcuts, pasteFromClipboard),
          ...commandBindings(selectAllShortcuts, selectAll),
          ...commandBindings(undoShortcuts, undo),
          ...commandBindings(redoShortcuts, redo),
          ...commandBindings(toggleCommentShortcuts, toggleJavaComment),
          ...commandBindings(showShortcutsBindings, showShortcuts),
          ...commandBindings(settingsShortcuts, showSettings),
          // The find bar's input runs this scope, so the shortcut refocuses it.
          ...commandBindings(findShortcuts, openFind).map((binding) => ({ ...binding, scope: 'editor search-panel' })),
          ...commandBindings(projectSearchShortcuts, searchProject),
          ...commandBindings(fileSearchShortcuts, focusFileSearch),
          ...commandBindings(reformatShortcuts, reformat),
        ])),
        EditorView.domEventHandlers({ paste: handleJavaPaste, copy: rememberNativeCopy, cut: rememberNativeCopy }),
        autocompletion({
          // A name being renamed is new text, so symbol suggestions would only
          // capture the Enter that accepts it.
          override: [insertSingleCompletion((context) => isJavaRenameActive(context.state)
            ? null
            : javaCompletionSource(context))],
          activateOnTyping: true,
          // As after the space that is typed behind it.
          activateOnCompletion: ({ label, type }) => type === 'keyword' && label === 'new',
          maxRenderedOptions: 24,
          // Enter and Tab right behind a fast word take the suggestion instead of ending the line.
          activateOnTypingDelay: 25,
          interactionDelay: 0,
        }),
        completionHistory,
        acceptedWordSpacing,
        // Keep tooltips outside the panes that clip the editor's contents.
        tooltips({ parent: parent.ownerDocument.body }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            const source = update.state.doc.toString()
            keepJavaTree(source, update.state)
            callbacks.onChange?.(source)
          }
          if (isJavaRenameActive(update.startState) && !isJavaRenameActive(update.state)) {
            callbacks.onRenameEnd?.()
          }
          if (update.docChanged || update.selectionSet) {
            callbacks.onCursorChange?.()
          }
        }),
        // CodeMirror's built-in keymap contains an Alt+ArrowRight movement
        // command. Run our physical-key fallbacks before that keymap so the
        // Linux Cmd-equivalent cannot be consumed as a group/line movement.
        // The same ordering also makes Option-letter shortcuts reliable on
        // macOS, where the browser reports a composed glyph in event.key.
        Prec.highest(EditorView.domEventHandlers({
          keydown: (event, view) => {
            const command = altShortcutCommands.find(([matches]) => matches(event))?.[1]
            if (!command) {
              return false
            }
            const handled = command(view)
            if (handled) {
              event.preventDefault()
              event.stopPropagation()
            }
            return handled
          },
        })),
        EditorView.domEventHandlers({
          mousedown: (event, view) => {
            if (event.button !== 0 || !isDefinitionClick(event)) {
              return false
            }
            // Moving the cursor now would highlight the name, which replaces
            // the pressed element, and the browser would not report a click.
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
            return position !== null && isDefinitionTarget(view.state, position)
          },
          click: (event, view) => {
            if (event.button !== 0 || !isDefinitionClick(event)) {
              return false
            }
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
            if (position === null) {
              return false
            }
            if (!goToDefinition(view, position, callbacks.onRefactorError)) {
              return false
            }
            event.preventDefault()
            view.focus()
            return true
          },
          contextmenu: (event, view) => {
            if (!callbacks.onContextMenu) return false
            event.preventDefault()
            const position = view.posAtCoords({ x: event.clientX, y: event.clientY })
            // Paste goes where the user clicked, unless they clicked their selection.
            if (position !== null
              && !view.state.selection.ranges.some((range) => range.from <= position && position <= range.to)) {
              view.dispatch({ selection: { anchor: position } })
            }
            const { state } = view
            const hasSelection = state.selection.ranges.some((range) => !range.empty)
            callbacks.onContextMenu({
              x: event.clientX,
              y: event.clientY,
              showContextActions: hasJavaIntentions(state) ? () => { showIntentions(view) } : null,
              cut: hasSelection ? () => { cut(view) } : null,
              copy: hasSelection ? () => { copySelection(view) } : null,
              paste: () => { pasteFromClipboard(view) },
              selectAll: () => { selectAll(view) },
              rename: canRenameJavaSymbol(state) ? () => { renameSymbol(view) } : null,
              run: findJavaTestMethodMarkers(state).length > 0 ? () => { runTestAtCursor(view) } : null,
              testMethod: findJavaTestMethodAt(state),
            })
            return true
          },
          mousemove: (event, view) => {
            updateDefinitionHover(view, event)
            return false
          },
          mouseout: (event, view) => {
            if (event.relatedTarget instanceof Node && view.dom.contains(event.relatedTarget)) {
              return false
            }
            clearDefinitionHover(view)
            return false
          },
        }),
      ],
    })

    this.view = new EditorView({ state, parent })
  }

  getValue(): string {
    return this.view.state.doc.toString()
  }

  /** Whether a name is being typed in place, so that the text is not finished. */
  isRenaming(): boolean {
    return isJavaRenameActive(this.view.state)
  }

  /** End a running rename as moving the cursor away does. */
  finishRename(): void {
    leaveJavaRename(this.view)
  }

  /** Load a document. A waiting AI request's lock belongs to the one before. */
  setValue(source: string): void {
    const current = this.getValue()
    if (source === current) {
      this.view.dispatch({ effects: clearAiPendingEffect, annotations: documentLoad.of(true) })
      resetUndoHistory(this.view)
      return
    }
    this.view.dispatch({
      changes: { from: 0, to: current.length, insert: source },
      selection: { anchor: 0 },
      effects: clearAiPendingEffect,
      annotations: [Transaction.addToHistory.of(false), documentLoad.of(true)],
    })
    resetUndoHistory(this.view)
    this.foldImports()
  }

  /**
   * Adopt a version of the same file that changed on disk.
   *
   * Unlike `setValue` this keeps the cursor, the scroll, and the undo history,
   * because the user did not navigate anywhere; another editor simply wrote the
   * file they are already looking at. Only the differing lines change, so all
   * three stay with the code they belong to.
   */
  reloadExternalValue(text: string): void {
    const current = this.getValue()
    // A line change that carried only the `\r` of a line break would add a line.
    const source = text.replace(/\r\n?/g, '\n')
    if (source === current) {
      return
    }
    this.view.dispatch({
      changes: lineDocumentChanges(current, source),
      // The lock was placed on the old text; the caller places it again.
      effects: clearAiPendingEffect,
      annotations: [Transaction.addToHistory.of(false), documentLoad.of(true)],
    })
    this.foldImports()
  }

  /**
   * Replace the document with `source` as one undo step. Only the differing
   * lines change, so the cursor and scroll stay with the code they were on.
   */
  replaceValue(source: string): void {
    const current = this.getValue()
    if (source === current) {
      return
    }
    this.view.dispatch({
      changes: lineDocumentChanges(current, source),
      userEvent: 'input.replace',
      annotations: isolateHistory.of('full'),
    })
  }

  /** Cheap enough to read on every edit, unlike the full context. */
  aiTestStub(): AiTestStub {
    return findBareJavaTest(this.getValue()).status
  }

  /** Cheap enough to read on every edit, like `aiTestStub`. */
  aiCaseTestAvailable(): boolean {
    return findAiCaseTestSlot(this.getValue()) !== null
  }

  aiTestContext(): AiTestContext {
    const source = this.getValue()
    return {
      stub: findBareJavaTest(source).status,
      methodHeaders: listJavaMethodHeaders(source),
      canAddCase: findAiCaseTestSlot(source) !== null,
    }
  }

  /**
   * Fill the bare `test()` stub with generated statements as one undo step,
   * ending any waiting request's lock and briefly marking the added lines.
   */
  applyAiTests(statements: readonly string[]): AiTestResult {
    return applyAiTestStatements(this.view, statements, (inserted) => [aiInsertionEffect(inserted.from, inserted.to)])
  }

  /** Add a new test method holding generated statements as one undo step, as `applyAiTests` does. */
  applyAiCaseTest(statements: readonly string[]): AiCaseTestResult {
    return applyAiCaseTestStatements(this.view, statements, (inserted) => [aiInsertionEffect(inserted.from, inserted.to)])
  }

  /**
   * The text `source` has after the fill `applyAiTests` or `applyAiCaseTest`
   * would make, imports included, for a file that is not open. The text is
   * null when the result is rejected.
   */
  fillAiTestsInSource(
    kind: AiPendingKind,
    source: string,
    statements: readonly string[],
  ): { result: AiTestResult | AiCaseTestResult; source: string | null } {
    const result = kind === 'case' ? planAiCaseTestInsertion(source, statements) : planAiTestInsertion(source, statements)
    if (!result.ok) return { result, source: null }
    // The same import rules as the open editor, which depend on the library metadata.
    const state = EditorState.create({
      doc: source,
      extensions: [java(), psLibraryExtension, javaAutoImports],
    }).update({ effects: setPsLibraryMetadata.of(readPsLibraryMetadata(this.view.state)) }).state
    const filled = state.update({
      changes: { from: result.from, to: result.to, insert: result.insert },
      userEvent: AI_TESTS_USER_EVENT,
    }).state
    return { result, source: filled.doc.toString() }
  }

  /**
   * Lock the test region a waiting AI request of `kind` will change and show
   * `status` in it, or move the shown status to its next step. Nothing is
   * locked when the request could not apply to this document.
   */
  showAiPending(kind: AiPendingKind, status: AiPendingStatus): void {
    const effect = aiPendingEffect(this.view.state, kind, status)
    if (effect) this.view.dispatch({ effects: effect })
  }

  /** Unlock the region of a waiting AI request and remove its status. */
  clearAiPending(): void {
    if (readAiPending(this.view.state)) this.view.dispatch({ effects: clearAiPendingEffect })
  }

  /** Collapse the leading import block, the way an IDE opens a file. */
  foldImports(): void {
    const block = foldableImportBlock(this.getValue())
    if (block) this.view.dispatch({ effects: foldEffect.of(block) })
  }

  focus(): void {
    this.view.focus()
  }

  /** Move the cursor to a 1-based source line/column and bring it into view. */
  revealLine(line: number, column?: number | null): void {
    const target = Math.max(1, Math.min(Math.trunc(line) || 1, this.view.state.doc.lines))
    const lineInfo = this.view.state.doc.line(target)
    const targetColumn = column === null || column === undefined
      ? 0
      : Math.max(0, Math.min(Math.trunc(column) - 1, lineInfo.length))
    this.view.dispatch({
      selection: { anchor: lineInfo.from + targetColumn },
      effects: EditorView.scrollIntoView(lineInfo.from + targetColumn, { y: 'center' }),
    })
    this.view.focus()
  }

  /** Replace source issues shown in the line gutter and editor background. */
  setIssues(issues: readonly EditorIssue[], options: { reveal?: boolean } = {}): void {
    this.view.dispatch({ effects: setEditorIssues.of(issues) })
    const first = issues[0]
    if (first && options.reveal !== false) {
      this.revealLine(first.line, first.column)
    }
  }

  setPsLibraryMetadata(metadata: PsLibraryMetadata | null): void {
    const current = readPsLibraryMetadata(this.view.state)
    if (current === metadata || (current && metadata && current.fingerprint === metadata.fingerprint)) return
    const state = this.view.state
    const selection = state.selection.main
    const beforeCursor = maskJavaCommentsAndLiterals(state.doc.toString()).slice(0, selection.head)
    // A request made before library loading can have already finished with no candidates.
    const waitingAtPs = metadata !== null && metadata.methods.length > 0 && selection.empty
      && /(?:^|[^\w$])Ps(?:\s*\.\s*[\w$]*)?$/.test(beforeCursor)
    const restartCompletion = completionStatus(state) !== null || waitingAtPs
    closeCompletion(this.view)
    this.view.dispatch({ effects: setPsLibraryMetadata.of(metadata) })
    if (restartCompletion) startCompletion(this.view)
  }

  destroy(): void {
    this.view.destroy()
  }
}
