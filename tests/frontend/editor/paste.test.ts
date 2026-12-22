import { history, undo } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { ensureSyntaxTree } from '@codemirror/language'
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import {
  escapeJavaStringContent,
  escapeJavaStringPaste,
  handleJavaPaste,
  pasteJavaClipboard,
  planJavaPaste,
} from '../../../src/editor/paste'
import { copySelectedText } from '../../../src/editor/editing'
import { isJavaRenameActive, javaRenameExtension, renameJavaSymbol } from '../../../src/editor/rename'
import { javaState } from './helpers'
import { inMethod, markedSource, markedState } from './marked'

function stateAt(source: string, anchor: number, head = anchor, allowMultipleSelections = false): EditorState {
  const state = javaState(source, allowMultipleSelections)
  return state.update({ selection: EditorSelection.single(anchor, head) }).state
}

function applyClipboardPaste(state: EditorState, text: string): EditorState {
  return state.update(planJavaPaste(state, text)).state
}

function editorHarness(initial: EditorState): {
  view: EditorView
  state: () => EditorState
  transactions: Transaction[]
} {
  let current = initial
  const transactions: Transaction[] = []
  const view = {
    get state() {
      return current
    },
    dispatch: (spec: Transaction | TransactionSpec) => {
      const transaction = spec instanceof Transaction ? spec : current.update(spec)
      transactions.push(transaction)
      current = transaction.state
    },
  } as unknown as EditorView
  return { view, state: () => current, transactions }
}

function nativePasteEvent(options: { plainText?: string; uriList?: string } = {}): ClipboardEvent {
  const { plainText = '', uriList = '' } = options
  return {
    clipboardData: {
      getData: vi.fn((type: string) => type === 'text/plain' ? plainText : type === 'text/uri-list' ? uriList : ''),
    },
    preventDefault: vi.fn(),
  } as unknown as ClipboardEvent
}

describe('Java string paste escaping', () => {
  it('escapes the JSON array pasted into the full assertion example', () => {
    const source = 'assertThat(evaluate("(name)is(age)yearsold", Ps.strList(""))).isEqualTo("");'
    const position = source.indexOf('Ps.strList("') + 'Ps.strList("'.length
    const state = stateAt(source, position)
    const output = applyClipboardPaste(state, '[["name","bob"],["age","two"]]')

    expect(output.doc.toString()).toBe(
      String.raw`assertThat(evaluate("(name)is(age)yearsold", Ps.strList("[[\"name\",\"bob\"],[\"age\",\"two\"]]"))).isEqualTo("");`,
    )
    expect(ensureSyntaxTree(output, output.doc.length, 5000)?.toString()).toContain('StringLiteral')
  })

  it('escapes quotes and doubles backslashes, including literal backslash-u text', () => {
    const slash = '\\'
    const text = `quote "; slash ${slash}; literal ${slash}n; unicode escape text ${slash}u000a; 😀`

    expect(escapeJavaStringContent(text)).toBe(
      `quote ${slash}"; slash ${slash}${slash}; literal ${slash}${slash}n; unicode escape text ${slash}${slash}u000a; 😀`,
    )
  })

  it('preserves CR, LF, CRLF, tabs, and control characters with valid Java escapes', () => {
    const controls = '\r\n\t\b\f\0\u0001\u001f\u007f'

    expect(escapeJavaStringContent(controls)).toBe(String.raw`\r\n\t\b\f\000\001\037\177`)
    expect(escapeJavaStringContent('\r\n')).toBe(String.raw`\r\n`)
  })

  it('keeps an existing escaped quote intact while escaping a pasted quote', () => {
    const source = String.raw`String value = "before \"after";`
    const position = source.indexOf('after')
    const output = applyClipboardPaste(stateAt(source, position), '"')

    expect(output.doc.toString()).toBe(String.raw`String value = "before \"\"after";`)
  })

  it('escapes in an empty literal and at both content edges, but not on either quote', () => {
    const source = 'String value = "";'
    const openingQuote = source.indexOf('"')
    const content = openingQuote + 1
    const closingQuote = content

    expect(escapeJavaStringPaste('"', stateAt(source, content))).toBe(String.raw`\"`)
    expect(escapeJavaStringPaste('"', stateAt(source, openingQuote))).toBeNull()
    expect(escapeJavaStringPaste('"', stateAt(source, closingQuote + 1))).toBeNull()

    const nonempty = 'String value = "abc";'
    const bodyStart = nonempty.indexOf('"') + 1
    const bodyEnd = nonempty.lastIndexOf('"')
    expect(escapeJavaStringPaste('"', stateAt(nonempty, bodyStart))).toBe(String.raw`\"`)
    expect(escapeJavaStringPaste('"', stateAt(nonempty, bodyEnd))).toBe(String.raw`\"`)
  })

  it('supports a backward selection contained in string content', () => {
    const source = 'String value = "alpha beta";'
    const from = source.indexOf('alpha')
    const to = from + 'alpha beta'.length
    const output = applyClipboardPaste(stateAt(source, to, from), '"quoted"')

    expect(output.doc.toString()).toBe(String.raw`String value = "\"quoted\"";`)
  })

  it('leaves a whole-literal selection and a selection crossing the closing quote unchanged', () => {
    const source = 'String value = "abc";'
    const openingQuote = source.indexOf('"')
    const closingQuote = source.lastIndexOf('"')
    const inside = openingQuote + 1

    expect(escapeJavaStringPaste('"', stateAt(source, openingQuote, closingQuote + 1))).toBeNull()
    expect(escapeJavaStringPaste('"', stateAt(source, inside, closingQuote + 1))).toBeNull()
  })

  it('does not allow a paste to split an existing source escape', () => {
    const escapedNewline = String.raw`String value = "before \nafter";`
    const newlineSlash = escapedNewline.indexOf(String.raw`\n`)
    expect(escapeJavaStringPaste('"', stateAt(escapedNewline, newlineSlash + 1))).toBeNull()

    const escapedBackslashes = String.raw`String value = "\\";`
    const firstSlash = escapedBackslashes.indexOf('\\')
    expect(escapeJavaStringPaste('x', stateAt(escapedBackslashes, firstSlash + 1))).toBeNull()
    expect(escapeJavaStringPaste('x', stateAt(escapedBackslashes, firstSlash + 2))).toBe('x')

    const unicodeEscape = String.raw`String value = "\u0041";`
    const unicodeStart = unicodeEscape.indexOf(String.raw`\u0041`)
    expect(escapeJavaStringPaste('x', stateAt(unicodeEscape, unicodeStart + 3))).toBeNull()
    expect(escapeJavaStringPaste('x', stateAt(unicodeEscape, unicodeStart + 6))).toBe('x')

    const translatedBackslash = String.raw`String value = "\u005cn";`
    const translatedBackslashStart = translatedBackslash.indexOf(String.raw`\u005c`)
    expect(escapeJavaStringPaste('"', stateAt(translatedBackslash, translatedBackslashStart + 6))).toBeNull()

    const translatedQuoteExpression = String.raw`String value = "\u0022 + "next";`
    const afterPlus = translatedQuoteExpression.indexOf('+') + 1
    expect(escapeJavaStringPaste('"x" + ', stateAt(translatedQuoteExpression, afterPlus))).toBeNull()

    const ineligibleUnicode = String.raw`String value = "\\u0022";`
    expect(escapeJavaStringPaste('"', stateAt(ineligibleUnicode, ineligibleUnicode.lastIndexOf('"'))))
      .toBe(String.raw`\"`)

    for (const lineTerminator of [String.raw`\u000a`, String.raw`\u000d`]) {
      const apparentString = `String value = "first${lineTerminator}second";`
      expect(escapeJavaStringPaste('x', stateAt(apparentString, apparentString.indexOf('second')))).toBeNull()
    }

    const octalEscape = String.raw`String value = "\123";`
    expect(escapeJavaStringPaste('x', stateAt(octalEscape, octalEscape.indexOf('23')))).toBeNull()

    expect(escapeJavaStringPaste('"', stateAt(escapedNewline, newlineSlash + 1, newlineSlash + 2))).toBeNull()
    expect(escapeJavaStringPaste('"', stateAt(escapedNewline, newlineSlash, newlineSlash + 2)))
      .toBe(String.raw`\"`)
  })

  it('allows insertion before or after a complete existing escape without changing it', () => {
    const source = String.raw`String value = "before \nafter";`
    const escapeStart = source.indexOf(String.raw`\n`)
    const escapeEnd = escapeStart + 2

    expect(applyClipboardPaste(stateAt(source, escapeStart), '"').doc.toString())
      .toBe(String.raw`String value = "before \"\nafter";`)
    expect(applyClipboardPaste(stateAt(source, escapeEnd), '"').doc.toString())
      .toBe(String.raw`String value = "before \n\"after";`)
  })

  it('leaves comments, character literals, text blocks, and code unchanged', () => {
    const code = 'String value = "abc";'
    expect(escapeJavaStringPaste('"', stateAt(code, code.indexOf('value')))).toBeNull()

    const lineComment = 'String value = 0; // quote " here'
    expect(escapeJavaStringPaste('"', stateAt(lineComment, lineComment.indexOf('"')))).toBeNull()

    const blockComment = '/* quote " here */ String value = 0;'
    expect(escapeJavaStringPaste('"', stateAt(blockComment, blockComment.indexOf('"')))).toBeNull()

    const charLiteral = "char value = 'a';"
    expect(escapeJavaStringPaste('"', stateAt(charLiteral, charLiteral.indexOf("'") + 1))).toBeNull()

    const stringWithCommentMarkers = 'String value = "/* //";'
    expect(escapeJavaStringPaste('"', stateAt(stringWithCommentMarkers, stringWithCommentMarkers.indexOf('/*') + 1)))
      .toBe(String.raw`\"`)

    const textBlock = 'String value = """\ntext\n""";'
    const textPosition = textBlock.indexOf('text')
    expect(escapeJavaStringPaste('"\n', stateAt(textBlock, textPosition))).toBeNull()
  })

  it('escapes multi-selections only when every range is in ordinary string content', () => {
    const source = 'String first = ""; String second = "";'
    const state = javaState(source, true).update({
      selection: EditorSelection.create([
        EditorSelection.cursor(source.indexOf('"') + 1),
        EditorSelection.cursor(source.lastIndexOf('""') + 1),
      ]),
    }).state
    const pasted = applyClipboardPaste(state, '"')

    expect(pasted.doc.toString()).toBe(String.raw`String first = "\""; String second = "\"";`)

    const mixed = javaState(source, true).update({
      selection: EditorSelection.create([
        EditorSelection.cursor(source.indexOf('"') + 1),
        EditorSelection.cursor(source.indexOf('first')),
      ]),
    }).state
    expect(escapeJavaStringPaste('"', mixed)).toBeNull()
    expect(applyClipboardPaste(mixed, '"').doc.toString()).toBe('String "first = """; String second = "";')
  })

  it('leaves unterminated strings unchanged and parses long valid literals before deciding', () => {
    const incomplete = javaState('Ps.strList("')
    expect(escapeJavaStringPaste('"', incomplete)).toBeNull()

    const source = `String value = "${'x'.repeat(80_000)}";\n${'class Tail { int value; }\n'.repeat(1_000)}`
    const state = EditorState.create({
      doc: source,
      extensions: [java()],
      selection: { anchor: source.indexOf('x') + 2 },
    })
    expect(escapeJavaStringPaste('"', state)).toBe(String.raw`\"`)
    expect(ensureSyntaxTree(state, state.selection.main.to, 50)).not.toBeNull()
  })

  it('retains multiline JavaDoc formatting when the paste is outside a string', () => {
    const source = '/**\n * text\n */\nclass Solution {}'
    const position = source.indexOf('text') + 'text'.length
    const state = stateAt(source, position)

    expect(applyClipboardPaste(state, 'one\n\ntwo\n\n').doc.toString()).toBe(source.replace('text', 'textone\n * \n * two'))
  })
})

describe('Java string paste paths', () => {
  it('handles native paste only when an ordinary string needs escaping', () => {
    const source = 'String value = "";'
    const state = stateAt(source, source.indexOf('"') + 1)
    const editor = editorHarness(state)
    const event = nativePasteEvent({ plainText: 'a "quote"' })

    expect(handleJavaPaste(event, editor.view)).toBe(true)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(editor.state().doc.toString()).toBe(String.raw`String value = "a \"quote\"";`)
    expect(editor.transactions[0].annotation(Transaction.userEvent)).toBe('input.paste')
    expect(editor.transactions[0].scrollIntoView).toBe(true)
  })

  it('uses text/uri-list when text/plain is empty', () => {
    const source = 'String value = "";'
    const state = stateAt(source, source.indexOf('"') + 1)
    const editor = editorHarness(state)
    const event = nativePasteEvent({ uriList: 'https://example.test/a?x="b"' })

    expect(handleJavaPaste(event, editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(String.raw`String value = "https://example.test/a?x=\"b\"";`)
  })

  it('lets built-in paste proceed for unchanged, non-string, missing, and read-only cases', () => {
    const source = 'String value = "";'
    const inside = stateAt(source, source.indexOf('"') + 1)
    const unchanged = nativePasteEvent({ plainText: 'plain text' })
    expect(handleJavaPaste(unchanged, editorHarness(inside).view)).toBe(false)
    expect(unchanged.preventDefault).not.toHaveBeenCalled()

    const outside = nativePasteEvent({ plainText: '"' })
    expect(handleJavaPaste(outside, editorHarness(stateAt(source, source.indexOf('value'))).view)).toBe(false)
    expect(outside.preventDefault).not.toHaveBeenCalled()

    const missingClipboard = { clipboardData: null, preventDefault: vi.fn() } as unknown as ClipboardEvent
    expect(handleJavaPaste(missingClipboard, editorHarness(inside).view)).toBe(false)

    const readOnly = EditorState.create({
      doc: source,
      extensions: [java(), EditorState.readOnly.of(true)],
      selection: { anchor: source.indexOf('"') + 1 },
    })
    const readOnlyEvent = nativePasteEvent({ plainText: '"' })
    expect(handleJavaPaste(readOnlyEvent, editorHarness(readOnly).view)).toBe(false)
    expect(readOnlyEvent.preventDefault).not.toHaveBeenCalled()
  })

  it('routes custom clipboard paste through string escaping and keeps the action undoable', async () => {
    const source = 'assertThat(evaluate("(name)is(age)yearsold", Ps.strList(""))).isEqualTo("");'
    const position = source.indexOf('Ps.strList("') + 'Ps.strList("'.length
    const withHistory = EditorState.create({
      doc: source,
      extensions: [java(), history()],
      selection: { anchor: position },
    })
    const editor = editorHarness(withHistory)
    const text = '[["name","bob"],["age","two"]]'

    expect(pasteJavaClipboard(editor.view, { readText: async () => text })).toBe(true)
    await Promise.resolve()
    expect(editor.state().doc.toString()).toBe(
      String.raw`assertThat(evaluate("(name)is(age)yearsold", Ps.strList("[[\"name\",\"bob\"],[\"age\",\"two\"]]"))).isEqualTo("");`,
    )
    expect(editor.transactions[0].annotation(Transaction.userEvent)).toBe('input.paste')
    expect(undo(editor.view)).toBe(true)
    expect(editor.state().doc.toString()).toBe(source)
  })
})

describe('Java code paste', () => {
  const paste = (marked: string, text: string): string => {
    const state = markedState(marked)
    return markedSource(state.update(planJavaPaste(state, text)).state)
  }

  it.each([
    ['int x = 1;\nif (x > 0) {\n    foo();\n}'],
    ['            int x = 1;\n            if (x > 0) {\n                foo();\n            }'],
    ['int x = 1;\n            if (x > 0) {\n                foo();\n            }'],
    ['\tint x = 1;\r\n\tif (x > 0) {\r\n\t\tfoo();\r\n\t}'],
  ])('puts the block %j at the indentation of its new place', (text) => {
    expect(paste(inMethod('while (n > 0) {\n    |\n}'), text))
      .toBe(inMethod('while (n > 0) {\n    int x = 1;\n    if (x > 0) {\n        foo();\n    }|\n}'))
  })

  it('indents a method pasted into a class and empties its blank lines', () => {
    expect(paste('class A {\n|\n}\n', 'int f() {\n    \n    return 1;\n}'))
      .toBe('class A {\n    int f() {\n\n        return 1;\n    }|\n}\n')
  })

  it('is not misled by lines commented out at their start', () => {
    expect(paste('class A {\n    |\n}\n', 'void f() {\n//        a();\n            b();\n        }'))
      .toBe('class A {\n    void f() {\n//        a();\n        b();\n    }|\n}\n')
  })

  it('keeps the indentation of the code after a pasted line end', () => {
    expect(paste(inMethod('|bar();'), 'foo();\n')).toBe(inMethod('foo();\n|bar();'))
  })

  it('keeps the relative indentation and the lines of a text block', () => {
    const text = 'foo(a,\n      b);\nString s = """\n  text\n """;'
    expect(paste('class A {\n    void m() {\n        |\n    }\n}\n', text))
      .toBe('class A {\n    void m() {\n        foo(a,\n              b);\n        String s = """\n  text\n """;|\n    }\n}\n')
  })

  it.each([['  '], ['\t'], ['   ']])('indents each line of code that is indented with %j', (unit) => {
    const block = (indent: string): string => [
      '/**', ' * Counts.', ' */', 'int f(int n) {', '~if (n > 0)', '~~return 1;', '~switch (n) {', '~~case 1:',
      '~~~foo(n)', '~~~~~.bar();', '~~default:', '~}', '', '~return 2; // two', '}',
    ].map((line) => line.replaceAll('~', indent)).join('\n')
    const placed = block('    ').split('\n').map((line) => line && `    ${line}`).join('\n')
    expect(paste('class A {\n    |\n}\n', block(unit))).toBe(`class A {\n${placed}|\n}\n`)
    expect(paste('class A {\n|\n}\n', `${block(unit)}\n`)).toBe(`class A {\n${placed}\n|\n}\n`)
  })

  it('indents the lines below a first one pasted into a line', () => {
    expect(paste(inMethod('if (n > 0) |'), '{\n  foo();\n  if (n > 1) {\n    bar();\n  }\n}'))
      .toBe(inMethod('if (n > 0) {\n    foo();\n    if (n > 1) {\n        bar();\n    }\n}|'))
  })

  it('keeps the lines of a text block when it indents the code around it', () => {
    expect(paste(inMethod('|'), 'if (n > 0) {\n  foo("""\n  a\n    b""");\n  bar();\n}'))
      .toBe(inMethod('if (n > 0) {\n    foo("""\n#  a\n#    b""");\n    bar();\n}|').replace(/^ *#/gm, ''))
  })

  it('keeps how the lines of a statement are aligned when the statements stand right', () => {
    const text = 'if (n > 0 &&\n    n < 9) {\n    foo(a,\n        b);\n}'
    expect(paste(inMethod('|'), text)).toBe(inMethod(`${text}|`))
  })

  it.each([
    ['if (n > ) {\n  foo();\n}'],
    ['foo();\n}\nbar() {\n  foo();'],
    ['if (n > 0) {\n  foo();\n}\nfor (int a : b) {'],
  ])('moves the incomplete code %j as it is', (text) => {
    expect(paste(inMethod('|'), text)).toBe(inMethod(`${text}|`))
  })

  it.each([
    ['/* one| */', ' two', '/* one two| */'],
    ['/* | */', 'one\n    two\n      three', '/* one\ntwo\n  three| */'],
    ['/*\n   | */', '  one\n  two\n', '/*\n   one\n   two\n   | */'],
    ['/*\n * |\n */', 'one\n\ntwo', '/*\n * one\n *\n * two|\n */'],
    ['foo(); /* | */', 'one\ntwo', 'foo(); /* one\n       two| */'],
  ])('keeps a paste into the comment %j at its column', (before, text, after) => {
    expect(paste(inMethod(before), text)).toBe(inMethod(after))
  })

  it('leaves a paste inside a line as it is', () => {
    expect(paste(inMethod('foo(|);'), 'a[0]')).toBe(inMethod('foo(a[0]|);'))
  })

  it.each([
    ['foo("|");', 'a"\nb', 'foo("a\\"\\n" +\n        "b|");'],
    ["char c = '|';", "'", "char c = '\\'|';"],
    ['// |', 'one\n  two\n', '// one\n// two|'],
    ['// |', 'one\n// two', '// one\n// two|'],
  ])('keeps the text of %j a literal or comment', (before, text, after) => {
    expect(paste(inMethod(before), text)).toBe(inMethod(after))
  })
})

describe('paste of what the editor copied', () => {
  async function copyAndPaste(marked: string, place: number[]): Promise<string> {
    const editor = editorHarness(markedState(marked))
    let clipboard = ''
    copySelectedText(editor.state(), { writeText: async (text) => { clipboard = text } })
    editor.view.dispatch({ selection: EditorSelection.create(place.map((at) => EditorSelection.cursor(at))) })
    pasteJavaClipboard(editor.view, { readText: async () => clipboard })
    await Promise.resolve()
    return markedSource(editor.state())
  }

  it('puts a line copied without a selection above the cursor line', async () => {
    const source = inMethod('foo();\nif (n > 0) {\n    bar();\n}')
    const marked = source.replace('foo', 'f|oo')
    expect(await copyAndPaste(marked, [source.indexOf('ar();')]))
      .toBe(inMethod('foo();\nif (n > 0) {\n    foo();\n    b|ar();\n}'))
  })

  it('gives each cursor its own copied selection', async () => {
    const marked = inMethod('foo(«a»);\nbar(«b»);\nbaz(, );')
    const source = marked.replace(/[«»]/g, '')
    const at = source.indexOf('baz(') + 4
    expect(await copyAndPaste(marked, [at, at + 2])).toBe(inMethod('foo(a);\nbar(b);\nbaz(a|, b|);'))
  })

  it('pastes other clipboard text at the cursor', () => {
    const state = markedState(inMethod('foo(|);'))
    copySelectedText(state, { writeText: async () => {} })
    expect(markedSource(state.update(planJavaPaste(state, 'x')).state)).toBe(inMethod('foo(x|);'))
  })
})

describe('pasting a name while renaming', () => {
  const source = 'class A {\n    int f(int value) { return value; }\n}'

  function pasted(text: string): EditorState {
    const { view, state } = editorHarness(EditorState.create({
      doc: source,
      selection: { anchor: source.lastIndexOf('value') },
      extensions: [java(), history(), javaRenameExtension],
    }))
    renameJavaSymbol(view)
    view.dispatch(planJavaPaste(view.state, text))
    expect(isJavaRenameActive(state())).toBe(true)
    return state()
  }

  it.each(['total', '  total', 'total\n', '\n    total\n\n'])('takes %j', (text) => {
    expect(pasted(text).doc.toString()).toBe(source.replaceAll('value', 'total'))
  })

  it.each(['two words', 'two\nlines'])('refuses %j', (text) => {
    expect(pasted(text).doc.toString()).toBe(source)
  })
})
