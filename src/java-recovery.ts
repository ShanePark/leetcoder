import type { SyntaxNode, Tree } from '@lezer/common'
import { javaLanguage } from './java-language'
import { descendants, isSyntaxError } from './java-refactor/syntax'
import { scanJavaStatements, type JavaStatementScan, type UnfinishedCode } from './java-recovery/statements'

export interface JavaTextRange {
  from: number
  to: number
}

/**
 * The structure of a file that may hold statements which are still being
 * written. Without them the parser reads the code behind an unfinished
 * statement as a part of it.
 */
export class JavaSyntax {
  constructor(
    /**
     * The text that `tree` was read from: the source, with what is missing written over blanks, so that offsets are the same.
     * A token that nothing can complete is blanked or moved, so this text must never take the place of the source.
     */
    readonly source: string,
    readonly tree: Tree,
    /** The code that was completed, as it stands in the file, apart from statements that only lack their semicolon. */
    readonly unfinished: readonly JavaTextRange[],
    /** Where the parser still had to guess. */
    readonly errors: readonly number[],
    private readonly scan: JavaStatementScan | null,
  ) {}

  /** The statement still being written that a range takes in a part of. */
  unfinishedIn({ from, to }: JavaTextRange): JavaTextRange | null {
    return this.unfinished.find((part) => part.from < to && from < part.to) ?? null
  }

  /** Whether a range holds whole statements or members, as the brackets and lines of the file alone show them. */
  isWhole({ from, to }: JavaTextRange): boolean {
    if (!this.scan) return true
    const { starts, ends, braces } = this.scan
    const pairs = new Map([...braces].flatMap(([open, close]) => [[open, close], [close, open]]))
    return starts.has(from) && ends.has(to) && [...this.source.slice(from, to).matchAll(/[{}]/g)].every(({ index }) => {
      const partner = pairs.get(from + index)
      return partner !== undefined && from <= partner && partner < to
    })
  }

  /** Whether a node is all the code of a `case … ->`, and then whether its `switch` has a value. */
  caseAt({ from, parent }: SyntaxNode): 'value' | 'statement' | null {
    const hasValue = parent && parent.from < from ? this.scan?.cases.get(from) : undefined
    return hasValue === undefined ? null : hasValue ? 'value' : 'statement'
  }

  /**
   * Why the code at a node cannot be relied on, or null when it can. `range` is the part of it that has to be finished.
   * Without a known error the code may as well be Java that the parser does not support.
   */
  errorAt(node: SyntaxNode, range: JavaTextRange = node): { at: number; isKnown: boolean } | null {
    const part = this.unfinishedIn(range)
    if (part) return { at: part.to - 1, isKnown: true }
    const [inside] = descendants(node, isSyntaxError)
    if (!inside && this.isCertain(node)) return null
    const { oddBrace = -1 } = this.scan ?? {}
    if (oddBrace >= 0) return { at: oddBrace, isKnown: true }
    return { at: inside?.from ?? this.errors.filter((position) => position <= node.from).at(-1) ?? this.errors[0], isKnown: false }
  }

  /**
   * Whether a node and the statements around it, with their blocks, start and end where the brackets and lines of the file say so.
   * Where a class ends does not matter to the code in it, unless a brace too many may have ended it.
   */
  isCertain(node: SyntaxNode): boolean {
    if (!this.scan || this.errors.length === 0) return true
    const { starts, ends, braces, oddBrace } = this.scan
    const isTorn = (block: SyntaxNode): boolean => BLOCKS.has(block.name) && !this.isBlock(block, braces.get(block.from))
    if (descendants(node, isTorn).length > 0) return false
    let isCase = false
    for (let current: SyntaxNode | null = node; current?.parent; current = current.parent) {
      if (isTorn(current)) return false
      isCase ||= this.caseAt(current) !== null
      const { from, to, name, parent: list } = current
      if (!LISTS.has(list.name) || /^(?:[{};]|\w+Comment|EnumBodyDeclarations)$/.test(name)) continue
      const body = this.bodyAround(from)
      if (body === -1 ? oddBrace >= 0 && oddBrace < from : body !== (list.name === 'EnumBodyDeclarations' ? list.parent! : list).from) return false
      // The parser joins the code of `case 1 -> …` with its label.
      if (!isCase && !(starts.has(from) && (CLASSES.has(name) || ends.has(to)))) return false
      isCase = false
    }
    return true
  }

  /** The opening brace of the innermost body around a position, or -1 when no sure one is known. */
  private bodyAround(position: number): number {
    return [...this.scan!.braces].reduce((inner, [open, close]) => (open > inner && open < position && position < close ? open : inner), -1)
  }

  /** Whether a block ends at its closing brace, or with a file that does not close it. */
  private isBlock({ to }: JavaTextRange, close = -1): boolean {
    return close === to - 1 || (close === this.source.length && this.source.slice(to).trim() === '')
  }
}

const BLOCKS = new Set(['Block', 'ConstructorBody', 'SwitchBlock'])
/** Nodes that hold statements or members. */
const LISTS = new Set([...BLOCKS, 'ClassBody', 'InterfaceBody', 'EnumBodyDeclarations', 'Program'])
const CLASSES = new Set(['ClassDeclaration', 'InterfaceDeclaration', 'EnumDeclaration', 'AnnotationTypeDeclaration'])

const known = new WeakMap<Tree, JavaSyntax>()

/** Positions of syntax errors, also of those that are only a missing semicolon. */
function errorsIn(tree: Tree): number[] {
  const errors: number[] = []
  tree.iterate({
    enter: (part) => {
      const { type, name, from, to } = part
      // Asking every part for its node would take longer than the search.
      if (type.isError ? from === to || isSyntaxError(part.node) : name === 'AssignmentExpression' && isMisread(part.node)) errors.push(from)
    },
  })
  return errors
}

/** Whether an assignment is a declaration that was read as one to `List<String> x`. */
function isMisread(node: SyntaxNode): boolean {
  return !/^(?:Identifier|FieldAccess|ArrayAccess|ParenthesizedExpression|⚠)$/.test(node.firstChild!.name)
}

/**
 * Read a file with every unfinished statement completed. A completion only
 * counts when the parser gets further with it. A sound file costs nothing but
 * the search for errors in its tree.
 */
export function readJavaSyntax(source: string, tree: Tree = javaLanguage.parser.parse(source)): JavaSyntax {
  let syntax = known.get(tree)
  if (!syntax) known.set(tree, syntax = recover(source, tree))
  return syntax
}

function recover(source: string, original: Tree): JavaSyntax {
  let errors = errorsIn(original)
  if (errors.length === 0) return new JavaSyntax(source, original, [], errors, null)

  const scan = scanJavaStatements(source)
  let text = scan.unfinished.reduce(complete, source)
  let tree = javaLanguage.parser.parse(text)
  const written = (parts: readonly UnfinishedCode[]): JavaTextRange[] => parts.filter((part) => !part.isOnlySemicolon)
    .map(({ from, to }) => ({ from, to: from + source.slice(from, to).trimEnd().length }))
  if (errorsIn(tree).length === 0) return new JavaSyntax(text, tree, written(scan.unfinished), [], scan)

  const kept: UnfinishedCode[] = []
  text = source
  tree = original
  for (const part of scan.unfinished) {
    const next = complete(text, part)
    const nextTree = javaLanguage.parser.parse(next)
    const nextErrors = errorsIn(nextTree)
    const before = errors.filter((position) => position >= part.from)
    const left = nextErrors.filter((position) => position >= part.from)
    if (left.length >= before.length && !(left[0] > before[0])) continue
    text = next
    tree = nextTree
    errors = nextErrors
    kept.push(part)
  }
  return new JavaSyntax(text, tree, written(kept), errors, scan)
}

function complete(source: string, { from, to, completed }: UnfinishedCode): string {
  return source.slice(0, from) + completed + source.slice(to)
}
