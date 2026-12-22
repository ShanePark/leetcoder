import { completionStatus } from '@codemirror/autocomplete'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { EditorState, StateEffect, type Transaction } from '@codemirror/state'
import { type EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { addJavaTypeImports, JAVA_TYPE_IMPORTS, javaIdentifierAt } from '../completions'
import { psLibraryAvailable } from '../completions/library'
import { JAVA_HELPER_NODE_TYPES } from '../completions/model'
import { importBlockRange, referencedImportTypes, removeUnusedJavaTypeImports } from '../java-format'
import { readJavaSyntax } from '../java-recovery'
import { documentLoad } from './document-load'
import { minimalDocumentChange } from './editing'
import { importFoldEffects } from './import-folding'

/** Bound on finishing the parse of the document for one edit. */
const PARSE_BUDGET_MS = 1000

/** Characters up to which a document is parsed again within one keystroke. */
const TYPING_PARSE_LENGTH = 5_000

function previousNonWhitespace(source: string, position: number): string {
  let cursor = position - 1
  while (cursor >= 0 && /\s/.test(source[cursor])) cursor -= 1
  return cursor >= 0 ? source[cursor] : ''
}

function nextNonWhitespace(source: string, position: number): string {
  let cursor = position
  while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1
  return cursor < source.length ? source[cursor] : ''
}

function referencedJavaImportTypes(state: EditorState, tree: Tree): Set<string> {
  const source = state.doc.toString()
  const definitions = new Set<string>()
  const typeParameters = new Set<string>()
  tree.iterate({
    enter(node) {
      if (node.name !== 'Definition') return
      const name = source.slice(node.from, node.to)
      definitions.add(name)
      if (node.node.parent?.name === 'TypeParameter') typeParameters.add(name)
    },
  })

  const typeNames = new Set<string>()
  tree.iterate({
    enter(node) {
      const name = source.slice(node.from, node.to)
      if (!JAVA_TYPE_IMPORTS[name] || typeParameters.has(name)) return
      if ((name === 'Ps' || JAVA_HELPER_NODE_TYPES.has(name)) && !psLibraryAvailable(state)) return

      if (node.name === 'TypeName') {
        // The final component of a fully qualified type is also a TypeName.
        // Only an unqualified first component should request an import.
        if (previousNonWhitespace(source, node.from) !== '.') typeNames.add(name)
        return
      }

      // Static factories and utilities such as List.of() and Arrays.sort()
      // are parsed as Identifier receivers rather than TypeName nodes.
      if (node.name === 'Identifier'
        && !definitions.has(name)
        && previousNonWhitespace(source, node.from) !== '.'
        && nextNonWhitespace(source, node.to) === '.') {
        typeNames.add(name)
      }
    },
  })
  return typeNames
}

/** Names of the types whose imports this editor added, or would have. */
const autoImportedTypes = StateEffect.define<ReadonlySet<string>>()

/**
 * The tree to look for types in. The tree of a long document may stop short of
 * code that a paste, a completion, or a refactoring inserts, and nothing would
 * ask for its imports until the next edit. Typing keeps the current tree there
 * so that no keystroke waits on the parser. Below a half-typed statement the
 * parser can also take the inserted type for a part of an expression.
 */
function treeForImports({ state }: Transaction, isTyping: boolean): Tree {
  if (isTyping && state.doc.length > TYPING_PARSE_LENGTH) return syntaxTree(state)
  const tree = ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET_MS) ?? syntaxTree(state)
  return isTyping ? tree : readJavaSyntax(state.doc.toString(), tree).tree
}

/** Whether the edit is a keystroke: a typed character, or a line break with its indentation. */
function isKeystroke(transaction: Transaction): boolean {
  if (transaction.isUserEvent('input.type')) return true
  let insertsWord = false
  transaction.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    insertsWord ||= /\w/.test(inserted.toString())
  })
  return !insertsWord
}

export const javaAutoImports = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.docChanged || !transaction.isUserEvent('input')) return transaction

  const source = transaction.newDoc.toString()
  const isTyping = isKeystroke(transaction)
  const types = referencedJavaImportTypes(transaction.state, treeForImports(transaction, isTyping))
  const updated = addJavaTypeImports(source, types)
  // Other insertions, such as a completion, may have added an import themselves.
  if (updated === source && isTyping) return transaction

  const changes = transaction.state.changes(minimalDocumentChange(source, updated))
  return [
    transaction,
    {
      changes,
      effects: [
        autoImportedTypes.of(types),
        ...importFoldEffects(transaction.startState, transaction.changes.compose(changes), updated),
      ],
      sequential: true,
    },
  ]
})

/**
 * Imports stop being useful once their last reference is gone. Pruning waits
 * for a short pause instead of running on every keystroke so an import does
 * not vanish and come back while its type name is retyped, and it leaves the
 * type currently under the cursor alone for the same reason.
 *
 * An import that was never used since the document was loaded stays: the user
 * may have written it ahead of the code that needs it.
 */
const IMPORT_PRUNE_DELAY_MS = 700

export const javaImportPruning = ViewPlugin.fromClass(class {
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Types that had a reference at some point, or null before the first edit. */
  private usedTypes: Set<string> | null = null

  constructor(private readonly view: EditorView) {}

  update(update: ViewUpdate): void {
    if (!update.docChanged) {
      return
    }
    this.cancel()
    if (update.transactions.some((transaction) => transaction.annotation(documentLoad))) {
      this.usedTypes = null
      return
    }
    this.usedTypes ??= referencedImportTypes(update.startState.doc.toString())
    for (const transaction of update.transactions) {
      for (const effect of transaction.effects) {
        if (effect.is(autoImportedTypes)) effect.value.forEach((type) => this.usedTypes!.add(type))
      }
    }
    // An undo that brings an import back must not remove it again, which would
    // also discard the redo history.
    if (update.transactions.some((transaction) => transaction.isUserEvent('undo') || transaction.isUserEvent('redo'))) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.prune()
    }, IMPORT_PRUNE_DELAY_MS)
  }

  destroy(): void {
    this.cancel()
  }

  private cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
    }
    this.timer = null
  }

  private prune(): void {
    const { state } = this.view
    if (completionStatus(state) === 'active') {
      return
    }
    const source = state.doc.toString()
    const usedTypes = this.usedTypes ??= new Set()
    referencedImportTypes(source).forEach((type) => usedTypes.add(type))

    const { head } = state.selection.main
    const block = importBlockRange(source)
    if (!block || (head >= block.from && head <= block.to)) {
      return
    }
    const typing = javaIdentifierAt(source, head)?.name
    const updated = removeUnusedJavaTypeImports(source, (type) => (
      !usedTypes.has(type) || (typing !== undefined && type.startsWith(typing))
    ))
    if (updated === source) {
      return
    }
    const changes = state.changes(minimalDocumentChange(source, updated))
    this.view.dispatch({
      changes,
      effects: importFoldEffects(state, changes, updated),
      userEvent: 'delete.import',
    })
  }
})
