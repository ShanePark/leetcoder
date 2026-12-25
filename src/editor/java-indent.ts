import { ensureSyntaxTree, indentService } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { readJavaSyntax } from '../java-recovery'
import {
  javaEmptyLineColumn, type JavaLines, javaTokenAround, javaTokenAt, javaTokenColumn,
} from '../java-format/indentation'
import { type JavaNode, javaRoot } from '../java-format/tree'

/** Time to finish parsing, in milliseconds, before leaving the line to the default indentation. */
const PARSE_BUDGET = 50

/** One tree serves every line when a whole range is indented. */
const roots = new WeakMap<Tree, JavaNode>()

function rootOf(state: EditorState, tree: Tree): JavaNode {
  let root = roots.get(tree)
  if (!root) roots.set(tree, root = javaRoot(state.doc.toString(), tree))
  return root
}

/** The same with every unfinished statement completed, unless the code at a position is left out then. Takes the whole file. */
function completedRootOf(state: EditorState, tree: Tree, position: number): JavaNode {
  const whole = ensureSyntaxTree(state, state.doc.length, PARSE_BUDGET)
  const syntax = whole && readJavaSyntax(state.doc.toString(), whole)
  return rootOf(state, syntax && syntax.source[position] === state.sliceDoc(position, position + 1) ? syntax.tree : tree)
}

/** Indents a new or changed line the way Reformat would. */
export const javaIndentation = indentService.of((context, position) => {
  const { state } = context
  const tree = ensureSyntaxTree(state, state.doc.lineAt(position).to, PARSE_BUDGET)
  if (!tree) return undefined

  const root = rootOf(state, tree)
  const around = javaTokenAround(root, position)
  // Null keeps the indentation of the line above.
  if (around?.isComment || around?.name === 'TextBlock') return null

  const lines: JavaLines = {
    startsLine: (node) => {
      const line = state.doc.lineAt(node.from)
      return line.text.slice(0, node.from - line.from).trim() === ''
    },
    column: (node) => context.column(node.from),
  }
  const offset = context.textAfterPos(position).search(/\S/)
  // A new line continues the statement above that is still being written, but code that stands there already does not.
  const token = offset < 0 ? null : javaTokenAt(completedRootOf(state, tree, position + offset), position + offset)
  return token ? javaTokenColumn(token, lines) : javaEmptyLineColumn(root, position, lines)
})
