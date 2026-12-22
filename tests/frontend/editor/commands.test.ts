import { closeBrackets, insertBracket } from '@codemirror/autocomplete'
import { moveLineDown, moveLineUp } from '@codemirror/commands'
import { java } from '../../../src/java-language'
import { indentUnit } from '@codemirror/language'
import { EditorSelection, EditorState, type Transaction, type TransactionSpec } from '@codemirror/state'
import { runScopeHandlers, type EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import {
  completeJavaStatement,
  handleJavaIdentifierCallInput,
  javaIdentifierCallKeymap,
  isCompleteStatementAltShortcut,
  isLineEndAltShortcut,
  planJavaStatementCompletion,
  prepareSelectedJavaIdentifierCall,
  moveToJavaLineEnd,
} from '../../../src/editor'
import { runEditorCommand, javaState } from './helpers'
import { reformatJavaDocument } from '../../../src/editor/editing/commands'
import { javaIndentation } from '../../../src/editor/java-indent'

describe('reformat incomplete Java blocks', () => {
  const formatState = (source: string): EditorState => EditorState.create({
    doc: source,
    extensions: [java(), indentUnit.of('    '), EditorState.tabSize.of(4)],
  })

  it('aligns the test method closing brace without completing its unfinished assertion', () => {
    const source = [
      'class Solution {',
      '    @Test',
      '    public void test() {',
      '        assertThat()',
      '    }',
      '',
      '    public int maxSum(List<Integer> nums, int k) {',
      '        long MOD = 1;',
      '        long a = MOD << 40; // 1099511627776',
      '        long b = a << 40; // 256',
      '        return -1;',
      '    }',
      '}',
      '',
    ].join('\n')
    const state = runEditorCommand(formatState(source), reformatJavaDocument)
    expect(state.sliceDoc()).toBe(source)
    expect(runEditorCommand(state, reformatJavaDocument).sliceDoc()).toBe(source)
  })

  it.each(['call()', 'call(', 'int value ='])('aligns nested block braces after %s', (statement) => {
    const source = [
      'class Solution {',
      '    void test() {',
      '        if (ready) {',
      `            ${statement}`,
      '        }',
      '    }',
      '',
      '    int next() {',
      '        return 1;',
      '    }',
      '}',
      '',
    ].join('\n')
    const state = runEditorCommand(formatState(source), reformatJavaDocument)
    expect(state.doc.toString()).toBe(source)
    expect(runEditorCommand(state, reformatJavaDocument).doc.toString()).toBe(source)
  })

  it('ignores braces in comments, strings, and text blocks', () => {
    const source = [
      'class Solution {',
      '    void test() {',
      '        String text = "}";',
      '        String block = """',
      '            }',
      '            """;',
      '        /*',
      '           }',
      '        */',
      '        // {',
      '        call()',
      '    }',
      '}',
      '',
    ].join('\n')
    const state = runEditorCommand(formatState(source), reformatJavaDocument)
    expect(state.doc.toString()).toBe(source)
  })

  it('preserves CRLF and comments after a recovered block closer', () => {
    const source = 'class S {\r\n    void test() {\r\n        call()\r\n    } // unfinished\r\n}\r\n'
    const initial = EditorState.create({
      doc: source,
      extensions: [java(), indentUnit.of('    '), EditorState.lineSeparator.of('\r\n')],
    })
    const state = runEditorCommand(initial, reformatJavaDocument)
    expect(state.sliceDoc()).toBe(source)
    expect(runEditorCommand(state, reformatJavaDocument).sliceDoc()).toBe(source)
  })

  it('preserves valid switch, lambda, array, and multiline method closers', () => {
    const source = [
      'class S {',
      '    int[] values = {',
      '            1, 2',
      '    };',
      '',
      '    void test(',
      '            int value) {',
      '        switch (value) {',
      '            case 1:',
      '                run(() -> {',
      '                    call();',
      '                });',
      '                break;',
      '        }',
      '        if (ready) {',
      '            call();',
      '        } else {',
      '            next();',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n')
    const state = runEditorCommand(formatState(source), reformatJavaDocument)
    expect(state.doc.toString()).toBe(source)
  })
})

describe('Java method-call parentheses', () => {
  it('handles the physical opening-parenthesis keymap before closeBrackets', () => {
    const source = 'assertThat(firstStableIndex)'
    const from = source.indexOf('firstStableIndex')
    const to = from + 'firstStableIndex'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
      extensions: [java(), closeBrackets(), javaIdentifierCallKeymap],
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    const handled = runScopeHandlers(view, {
      key: '(',
      keyCode: 57,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')

    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('assertThat(firstStableIndex())')
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(to + 1)
  })

  it('handles Shift+9 when the browser reports the digit instead of `(`', () => {
    const source = 'assertThat(firstStableIndex)'
    const from = source.indexOf('firstStableIndex')
    const to = from + 'firstStableIndex'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
      extensions: [java(), closeBrackets(), javaIdentifierCallKeymap],
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    const handled = runScopeHandlers(view, {
      key: '9',
      keyCode: 57,
      shiftKey: true,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
    } as KeyboardEvent, 'editor')

    expect(handled).toBe(true)
    expect(state.doc.toString()).toBe('assertThat(firstStableIndex())')
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(to + 1)
  })

  it('uses the current cursor when completion leaves a stale native input range', () => {
    const source = 'assertThat(firstStableIndex)'
    const from = source.indexOf('firstStableIndex')
    const to = from + 'firstStableIndex'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: to },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    // This is the native range observed in the failure: the editor cursor is
    // after the method name, while the browser still reports its start.
    expect(state.update({ changes: { from, to: from, insert: '(' } }).state.doc.toString())
      .toBe('assertThat((firstStableIndex)')
    expect(handleJavaIdentifierCallInput(view, from, from, '(')).toBe(true)
    expect(state.doc.toString()).toBe('assertThat(firstStableIndex())')
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(to + 1)
  })

  it('handles the real opening-parenthesis input callback for a selected identifier', () => {
    const source = 'assertThat(firstStableIndex)'
    const from = source.indexOf('firstStableIndex')
    const to = from + 'firstStableIndex'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(handleJavaIdentifierCallInput(view, from, to, '(')).toBe(true)
    expect(state.doc.toString()).toBe('assertThat(firstStableIndex())')
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(to + 1)
  })

  it('collapses a selected identifier before closeBrackets inserts the call pair', () => {
    const source = 'assertThat(firstStableIndex)'
    const from = source.indexOf('firstStableIndex')
    const to = from + 'firstStableIndex'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
      extensions: [java(), closeBrackets()],
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(prepareSelectedJavaIdentifierCall(view)).toBe(true)
    expect(state.selection.main.empty).toBe(true)
    expect(state.selection.main.head).toBe(to)
    const bracket = insertBracket(state, '(')
    expect(bracket).not.toBeNull()
    state = bracket!.state

    expect(state.doc.toString()).toBe('assertThat(firstStableIndex())')
    expect(state.selection.main.head).toBe(to + 1)
  })

  it('leaves an explicit non-identifier selection available for normal wrapping', () => {
    const state = EditorState.create({
      doc: 'left + right',
      selection: { anchor: 0, head: 'left + right'.length },
      extensions: [java(), closeBrackets()],
    })
    const view = { state, dispatch: () => {} } as unknown as EditorView
    expect(prepareSelectedJavaIdentifierCall(view)).toBe(false)
    expect(insertBracket(state, '(')?.state.doc.toString()).toBe('(left + right)')
  })

  it('does not intercept a non-identifier input selection', () => {
    const source = 'assertThat(left + right)'
    const from = source.indexOf('left')
    const to = source.indexOf('right') + 'right'.length
    let state = EditorState.create({
      doc: source,
      selection: { anchor: from, head: to },
    })
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => {
        state = state.update(spec).state
      },
    } as unknown as EditorView

    expect(handleJavaIdentifierCallInput(view, from, to, '(')).toBe(false)
    expect(state.doc.toString()).toBe(source)
    expect(state.selection.main.from).toBe(from)
    expect(state.selection.main.to).toBe(to)
  })
})

describe('line movement commands', () => {
  it('moves a single line and a selected line block without copying content', () => {
    const source = 'one\ntwo\nthree\nfour'
    const single = runEditorCommand(
      EditorState.create({ doc: source, selection: { anchor: source.indexOf('two') } }),
      moveLineUp,
    )
    expect(single.doc.toString()).toBe('two\none\nthree\nfour')

    const blockFrom = source.indexOf('two')
    const blockTo = source.indexOf('four')
    const block = runEditorCommand(
      EditorState.create({ doc: source, selection: EditorSelection.single(blockFrom, blockTo) }),
      moveLineDown,
    )
    expect(block.doc.toString()).toBe('one\nfour\ntwo\nthree')
    expect(block.doc.lines).toBe(4)
  })
})

describe('Complete Current Statement', () => {
  const streamDeclaration = [
    '        List<Integer> list = Arrays.stream(nums)',
    '                .boxed()',
    '                .sorted((a, b) -> {',
    '                    int aDigitSum = digitSum(a);',
    '                    int bDigitSum = digitSum(b);',
    '                    if (aDigitSum == bDigitSum) {',
    '                        return a - b;',
    '                    }',
    '                    return aDigitSum - bDigitSum;',
    '                }).collect(Collectors.toList())',
  ].join('\n')

  it.each(['\n', '\r\n'])('completes a multiline lambda chain with %j line endings', (lineBreak) => {
    const source = [
      'class Solution {',
      '    public int minSwaps(int[] nums) {',
      '        assertThat(nums).isNotEmpty();',
      streamDeclaration,
      '        Map<Integer, Integer> valueIndexMap = new HashMap<>();',
      '        Map<Integer, Integer> indexValueMap = new HashMap<>();',
      '        return 0;',
      '    }',
      '}',
    ].join('\n').replaceAll('\n', lineBreak)
    const terminal = '}).collect(Collectors.toList())'
    const end = source.indexOf(terminal) + terminal.length
    expect(planJavaStatementCompletion(source, end)).toMatchObject({
      semicolonFrom: end, semicolon: ';', closing: '', cursor: end + 1,
    })
    // EditorState normalizes line endings, so command offsets use its document.
    const normalized = javaState(source).doc.toString()
    const normalizedEnd = normalized.indexOf(terminal) + terminal.length
    for (const position of [normalizedEnd, normalizedEnd - 1, normalized.indexOf('Collectors.toList')]) {
      const state = runEditorCommand(
        javaState(normalized).update({ selection: { anchor: position } }).state,
        completeJavaStatement,
      )
      expect(state.doc.toString()).toBe(`${normalized.slice(0, normalizedEnd)};${normalized.slice(normalizedEnd)}`)
      expect(state.selection.main.head).toBe(normalizedEnd + 1)
      expect(runEditorCommand(state, completeJavaStatement).doc.toString()).toBe(state.doc.toString())
    }
  })

  it('ignores delimiter punctuation in comments within a multiline chain', () => {
    const declaration = streamDeclaration.replace('.boxed()', '.boxed() // unmatched ) } ;')
    const source = `class S {\n    void f() {\n${declaration}   // keep\n    }\n}`
    const position = source.indexOf('   // keep')
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(`${source.slice(0, position)};${source.slice(position)}`)
    expect(state.selection.main.head).toBe(position + 1)
  })

  it.each([
    'for (int i = 0; i < nums.length; i++) { map.put(nums[i], i); }',
    'if (ready) { call(); }',
  ])('completes a multiline chain after a completed block: %s', (block) => {
    const source = `class S {\n    void f() {\n        ${block}\n${streamDeclaration}\n    }\n}`
    const position = source.indexOf('Collectors.toList())') + 'Collectors.toList())'.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(`${source.slice(0, position)};${source.slice(position)}`)
  })

  it('ignores balanced block comments in a multiline chain', () => {
    const declaration = streamDeclaration.replace('.boxed()', '.boxed() /* unmatched ) } ; */')
    const source = `class S {\n    void f() {\n${declaration}\n    }\n}`
    const position = source.indexOf('Collectors.toList())') + 'Collectors.toList())'.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(`${source.slice(0, position)};${source.slice(position)}`)
  })

  it.each([
    'int[] values = new int[]{\n            1, 2\n        }',
    'Runnable task = new Runnable() {\n            public void run() { call(); }\n        }',
  ])('keeps expression bodies ending with a brace in their declaration', (declaration) => {
    const source = `class S {\n    void f() {\n        ${declaration}\n    }\n}`
    const position = source.indexOf(declaration) + declaration.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(`${source.slice(0, position)};${source.slice(position)}`)
  })

  it('completes an unfinished return inside the lambda without completing the outer chain', () => {
    const source = `class S {\n    void f() {\n${streamDeclaration}\n    }\n}`
      .replace('return aDigitSum - bDigitSum;', 'return aDigitSum - bDigitSum')
    const position = source.indexOf('return aDigitSum - bDigitSum') + 'return aDigitSum - bDigitSum'.length
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(`${source.slice(0, position)};${source.slice(position)}`)
    expect(state.selection.main.head).toBe(position + 1)
  })

  it('does not complete a preceding statement from an empty or comment-only line', () => {
    for (const blank of ['        ', '        // keep']) {
      const source = `class S {\n    void f() {\n${streamDeclaration}\n${blank}\n    }\n}`
      const position = source.indexOf(`\n${blank}\n`) + 1 + blank.length
      expect(planJavaStatementCompletion(source, position)).toBeNull()
    }
  })

  it('adds a missing semicolon without inserting a line break', () => {
    const source = 'class Solution {\n    void solve() {\n        return answer\n    }\n}'
    const position = source.indexOf('return answer') + 'return answer'.length
    const plan = planJavaStatementCompletion(source, position)

    expect(plan?.semicolon).toBe(';')
    expect(plan?.closing).toBe('')
    expect(plan?.cursor).toBe(position + 1)

    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(
      'class Solution {\n    void solve() {\n        return answer;\n    }\n}',
    )
    expect(state.selection.main.head).toBe(position + 1)
  })

  it('does not duplicate an existing semicolon', () => {
    const complete = 'class S {\n    void f() {\n        call();\n    }\n}'
    const completePosition = complete.indexOf('call') + 4
    const completed = runEditorCommand(
      javaState(complete).update({ selection: { anchor: completePosition } }).state,
      completeJavaStatement,
    )
    expect(completed.doc.toString()).toBe(complete)
    expect(completed.selection.main.head).toBe(complete.indexOf('call();') + 'call();'.length)

    expect(planJavaStatementCompletion('// return value', 8)).toBeNull()
  })

  it('opens a nested if block and places the cursor on its indented empty line in one edit', () => {
    const source = [
      'class S {',
      '    int f(String s, String sorted) {',
      '        for (int i = 0; i < s.length(); i++) {',
      '            if(s.charAt(i) != sorted.charAt(i))',
      '        }',
      '        return -1;',
      '    }',
      '}',
    ].join('\n')
    const header = 'if(s.charAt(i) != sorted.charAt(i))'
    const position = source.indexOf(header) + header.length
    let state = javaState(source).update({ selection: { anchor: position } }).state
    const transactions: Transaction[] = []
    const view = {
      get state() { return state },
      dispatch: (spec: TransactionSpec) => {
        const transaction = state.update(spec)
        transactions.push(transaction)
        state = transaction.state
      },
    } as unknown as EditorView

    expect(completeJavaStatement(view)).toBe(true)
    const bodyIndent = '            ' + state.facet(indentUnit)
    expect(state.doc.toString()).toBe(source.replace(header, `${header} {\n${bodyIndent}\n            }`))
    expect(state.selection.main.head).toBe(position + ' {\n'.length + bodyIndent.length)
    expect(transactions).toHaveLength(1)
    expect(transactions[0].isUserEvent('input.completeStatement')).toBe(true)
    expect(planJavaStatementCompletion(state.doc.toString(), state.selection.main.head)).toBeNull()
  })

  it.each(['    ', '\t'])('uses the configured indentation unit %j and preserves trailing comments', (unit) => {
    const source = 'class S {\n    void f() {\n        if (ready) // keep\n    }\n}'
    const position = source.indexOf('if (ready)') + 'if (ready)'.length
    const state = runEditorCommand(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), indentUnit.of(unit)],
    }), completeJavaStatement)
    expect(state.doc.toString()).toBe(source.replace('if (ready) // keep', `if (ready) { // keep\n        ${unit}\n        }`))
    expect(state.selection.main.head).toBe(position + ' { // keep\n        '.length + unit.length)
  })

  it.each(['', ' // keep'])('closes an unfinished if condition and opens its body in the same command%s', (comment) => {
    const header = 'if (sorted.charAt(0) == s.charAt(s.length() - 1) && sorted.charAt(0) != sorted.charAt(1)'
    const source = `class S {\n    void f() {\n        ${header}${comment}\n    }\n}`
    const position = source.indexOf(header) + header.length
    const plan = planJavaStatementCompletion(source, position)
    expect(plan?.closing).toBe(')')
    expect(plan?.semicolon).toBe('')
    expect(plan?.block).toBeDefined()
    const state = runEditorCommand(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), indentUnit.of('    ')],
    }), completeJavaStatement)
    expect(state.doc.toString()).toBe(source.replace(`${header}${comment}`, `${header}) {${comment}\n            \n        }`))
    expect(state.selection.main.head).toBe(position + `) {${comment}\n            `.length)
  })

  it('preserves unique symbol expansion while closing an if header and opening its body', () => {
    const source = 'class S {\n    void f(boolean ready) {\n        if (rea\n    }\n}'
    const position = source.indexOf('if (rea') + 'if (rea'.length
    const state = runEditorCommand(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), indentUnit.of('    ')],
    }), completeJavaStatement)
    expect(state.doc.toString()).toBe(source.replace('if (rea', 'if (ready) {\n            \n        }'))
    expect(state.selection.main.head).toBe(source.indexOf('if (rea') + 'if (ready) {\n            '.length)
  })

  it.each([')', ''])('opens an empty if before a following sibling loop with header ending %j', (closing) => {
    const header = `if (s.charAt(0) == min || s.charAt(n - 1) == max${closing}`
    const following = '\n\n        for (int i = 1; i < n - 1; i++) {\n            if (s.charAt(i) == min || s.charAt(i) == max) {\n                return 2;\n            }\n        }\n        return 3;\n    }\n}'
    const source = `class S {\n    int f(String s) {\n        ${header}${following}`
    const position = source.indexOf(header) + header.length
    const state = runEditorCommand(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), indentUnit.of('    ')],
    }), completeJavaStatement)
    const insertion = `${closing ? '' : ')'} {\n            \n        }`
    expect(state.doc.toString()).toBe(source.slice(0, position) + insertion + following)
    expect(state.selection.main.head).toBe(position + `${closing ? '' : ')'} {\n            `.length)
  })

  it.each(['        ', '\t\t', '    '])('skips comments and compares following sibling indentation by columns: %j', (followingIndent) => {
    const source = `class S {\n    void f() {\n        if (ready)\n\n            // unrelated comment\n        /* another comment */\n${followingIndent}call();\n    }\n}`
    const position = source.indexOf('if (ready)') + 'if (ready)'.length
    const state = runEditorCommand(EditorState.create({
      doc: source,
      selection: { anchor: position },
      extensions: [java(), indentUnit.of('    ')],
    }), completeJavaStatement)
    expect(state.doc.toString()).toBe(source.replace('if (ready)', 'if (ready) {\n            \n        }'))
  })

  it.each([
    'if (ready) { call(); }',
    'if (ready) call();',
    'if (ready) if (other)',
    'if (ready)\n            call();',
    'if (ready)\n            // keep\n            call();',
    'if (ready)\n        // keep\n\n            call();',
    'if (ready)\n\t\t\tcall();',
    'if (ready)\n        {\n            call();\n        }',
    'if (ready)\n    {\n            call();\n    }',
    'if (ready)\n        // keep\n    else call();',
    'if (ready)\n        else call();',
    'for (int i = 0; i < 3; i++)',
    'while (ready)',
  ])('preserves existing bodies and other control headers: %s', (statement) => {
    const source = `class S {\n    void f() {\n        ${statement}\n    }\n}`
    const position = source.indexOf(statement) + statement.split('\n')[0].length
    expect(planJavaStatementCompletion(source, position)).toBeNull()
  })

  it('accepts array initializers that end with a closing brace', () => {
    for (const statement of ['int[] xs = {1, 2}', 'return new int[]{1, 2}']) {
      const source = `class S {\n    void f() {\n        ${statement}\n    }\n}`
      const position = source.indexOf(statement) + statement.length
      const state = runEditorCommand(
        javaState(source).update({ selection: { anchor: position } }).state,
        completeJavaStatement,
      )

      expect(state.doc.toString()).toBe(
        `class S {\n    void f() {\n        ${statement};\n    }\n}`,
      )
    }
  })

  it('rejects syntactically incomplete statements instead of adding a semicolon', () => {
    for (const statement of ['foo =', 'foo +', 'int x =', 'return foo +']) {
      const source = `class S {\n    void f() {\n        ${statement}\n    }\n}`
      const position = source.indexOf(statement) + statement.length

      expect(planJavaStatementCompletion(source, position)).toBeNull()

      const state = javaState(source).update({ selection: { anchor: position } }).state
      let dispatched = false
      const view = {
        state,
        dispatch: () => {
          dispatched = true
        },
      } as unknown as EditorView
      expect(completeJavaStatement(view)).toBe(false)
      expect(dispatched).toBe(false)
    }
  })

  it('closes an incomplete call before adding its semicolon', () => {
    const statement = 'assertThat(uniformArray(new int[]{4,6})).isTrue('
    const source = `class S {\n    void f() {\n        ${statement}\n    }\n}`
    const position = source.indexOf(statement) + statement.length
    const plan = planJavaStatementCompletion(source, position)

    expect(plan?.closing).toBe(')')
    expect(plan?.semicolon).toBe(';')

    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    const completed = `class S {\n    void f() {\n        ${statement});\n    }\n}`
    expect(state.doc.toString()).toBe(completed)
    expect(state.selection.main.head).toBe(source.indexOf(statement) + `${statement});`.length)
  })

  it('closes an incomplete control header without adding a semicolon', () => {
    const statement = 'if(!isOverval(rec1[1], rec1[3], rec2[1], rec2[3])'
    const source = `class S {\n    boolean f(int[] rec1, int[] rec2) {\n        ${statement}\n            return false;\n    }\n}`
    const position = source.indexOf(statement) + statement.length
    const plan = planJavaStatementCompletion(source, position)

    expect(plan?.closing).toBe(')')
    expect(plan?.semicolon).toBe('')
    expect(plan?.cursor).toBe(position + 1)

    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(
      `class S {\n    boolean f(int[] rec1, int[] rec2) {\n        ${statement})\n            return false;\n    }\n}`,
    )
    expect(state.selection.main.head).toBe(position + 1)
  })

  it('closes an incomplete call before an existing semicolon and leaves the cursor after it', () => {
    const statement = 'assertThat(value).isTrue(;'
    const source = `class S {\n    void f() {\n        ${statement}\n    }\n}`
    const position = source.indexOf(statement) + statement.length - 1
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )

    expect(state.doc.toString()).toBe(
      `class S {\n    void f() {\n        assertThat(value).isTrue();\n    }\n}`,
    )
    expect(state.selection.main.head).toBe(source.indexOf(statement) + statement.length + 1)
  })

  it('inserts a semicolon before trailing spaces and line comments', () => {
    const source = 'class S {\n    void f() {\n        return answer   // c\n    }\n}'
    const statement = 'return answer'
    const position = source.indexOf(statement) + statement.length
    const plan = planJavaStatementCompletion(source, position)

    expect(plan?.semicolonFrom).toBe(source.indexOf('   // c'))

    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      completeJavaStatement,
    )
    expect(state.doc.toString()).toBe(
      'class S {\n    void f() {\n        return answer;   // c\n    }\n}',
    )
    expect(state.selection.main.head).toBe(source.indexOf(statement) + 'return answer;'.length)
  })

  describe('expands a unique visible symbol prefix', () => {
    const method = (body: string[]): string => [
      'class Solution {',
      '    public int sumCounts(List<Integer> nums) {',
      ...body.map((line) => `        ${line}`),
      '    }',
      '}',
    ].join('\n')
    // The statement under test is the last occurrence, after any declarations it abbreviates.
    const complete = (source: string, statement: string): EditorState => runEditorCommand(
      javaState(source).update({
        selection: { anchor: source.lastIndexOf(statement) + statement.length },
      }).state,
      completeJavaStatement,
    )
    const replaceLast = (source: string, search: string, replacement: string): string => {
      const index = source.lastIndexOf(search)
      return `${source.slice(0, index)}${replacement}${source.slice(index + search.length)}`
    }

    it('completes the name before adding the semicolon in one undoable change', () => {
      const source = method([
        'int answer = 0;',
        'for (int num : nums) {',
        '    answer += num;',
        '}',
        'return ans',
      ])
      const position = source.indexOf('return ans') + 'return ans'.length
      const transactions: Transaction[] = []
      let state = javaState(source).update({ selection: { anchor: position } }).state
      const view = {
        get state() {
          return state
        },
        dispatch: (spec: TransactionSpec) => {
          const transaction = state.update(spec)
          transactions.push(transaction)
          state = transaction.state
        },
      } as unknown as EditorView

      expect(completeJavaStatement(view)).toBe(true)
      expect(transactions).toHaveLength(1)
      expect(transactions[0].isUserEvent('input.completeStatement')).toBe(true)
      expect(state.doc.toString()).toBe(source.replace('return ans', 'return answer;'))
      expect(state.selection.main.head).toBe(source.indexOf('return ans') + 'return answer;'.length)
    })

    it('combines the expansion with missing closing delimiters', () => {
      const source = method(['int answer = 0;', 'foo(ans'])
      const state = complete(source, 'foo(ans')

      expect(state.doc.toString()).toBe(source.replace('foo(ans', 'foo(answer);'))
      expect(state.selection.main.head).toBe(source.indexOf('foo(ans') + 'foo(answer);'.length)

      const before = method(['int answer = 0;', 'foo(ans;'])
      const closed = complete(before, 'foo(ans')
      expect(closed.doc.toString()).toBe(before.replace('foo(ans;', 'foo(answer);'))
      expect(closed.selection.main.head).toBe(before.indexOf('foo(ans') + 'foo(answer);'.length)
    })

    it('expands parameters and fields', () => {
      const parameter = method(['return nu'])
      expect(complete(parameter, 'return nu').doc.toString())
        .toBe(parameter.replace('return nu', 'return nums;'))

      const field = 'class S {\n    int total;\n    int f() {\n        return tot\n    }\n}'
      expect(complete(field, 'return tot').doc.toString())
        .toBe(field.replace('return tot', 'return total;'))
    })

    it('keeps ambiguous, declared, and unmatched names unchanged', () => {
      for (const [body, statement] of [
        [['int answer = 0;', 'List<Integer> ansList = nums;', 'return ans'], 'return ans'],
        [['int ans = 0;', 'int answer = 0;', 'return ans'], 'return ans'],
        [['int answer = 0;', 'return xyz'], 'return xyz'],
        [['int answer = 0;', '// int ansOld = 0;', 'return answer'], 'return answer'],
      ] as const) {
        const source = method([...body])
        expect(complete(source, statement).doc.toString())
          .toBe(replaceLast(source, statement, `${statement};`))
      }
    })

    it('ignores symbols declared later, out of scope, or only in comments', () => {
      for (const body of [
        ['for (int num : nums) {', '    Set<Integer> set = new HashSet<>();', '}', 'return se'],
        ['if (nums.isEmpty()) {', '    int seen = 0;', '}', 'return se'],
        ['for (int seen = 0; seen < 3; seen++) {', '}', 'return se'],
        ['return se', 'int seen = 0;'],
        ['// int seen = 0;', 'return se'],
      ]) {
        const source = method(body)
        expect(complete(source, 'return se').doc.toString())
          .toBe(source.replace('return se', 'return se;'))
      }
    })

    it('does not expand members, declared names, keywords, or names before the cursor end', () => {
      for (const [body, statement] of [
        [['int answer = 0;', 'return nums.ans'], 'return nums.ans'],
        [['int answer = 0;', 'int ans'], 'int ans'],
        [['boolean truth = true;', 'return true'], 'return true'],
      ] as const) {
        const source = method([...body])
        expect(complete(source, statement).doc.toString())
          .toBe(replaceLast(source, statement, `${statement};`))
      }

      const source = method(['int answer = 0;', 'return ans + 1'])
      // The cursor is after `ans`, but the statement continues past it.
      const position = source.indexOf('return ans') + 'return ans'.length
      expect(planJavaStatementCompletion(source, position)?.identifier).toBeUndefined()
    })
  })

  it('matches only Shift+Option+Enter', () => {
    const shortcut = { code: 'Enter', shiftKey: true, altKey: true, metaKey: false, ctrlKey: false }
    expect(isCompleteStatementAltShortcut(shortcut)).toBe(true)
    expect(isCompleteStatementAltShortcut({ ...shortcut, shiftKey: false })).toBe(false)
    expect(isCompleteStatementAltShortcut({ ...shortcut, code: 'NumpadEnter' })).toBe(false)
    expect(isCompleteStatementAltShortcut({ ...shortcut, metaKey: true })).toBe(false)
  })
})

describe('Move to line end', () => {
  it('moves to the current line end without crossing its newline', () => {
    const source = 'class S {\n    void f() {\n        call();\n        next();\n    }\n}'
    const position = source.indexOf('call') + 2
    const state = runEditorCommand(
      javaState(source).update({ selection: { anchor: position } }).state,
      moveToJavaLineEnd,
    )
    expect(state.selection.main.head).toBe(source.indexOf('call();') + 'call();'.length)
    expect(state.doc.toString()).toBe(source)
  })

  it('indents a whitespace-only Java line when the language can determine it', () => {
    const source = 'class S {\n    void f() {\n\n    }\n}'
    const blank = source.indexOf('\n\n') + 1
    const state = EditorState.create({
      doc: source,
      selection: { anchor: blank },
      extensions: [java(), javaIndentation, indentUnit.of('    '), EditorState.tabSize.of(4)],
    })
    const moved = runEditorCommand(state, moveToJavaLineEnd)
    expect(moved.doc.toString()).toBe('class S {\n    void f() {\n        \n    }\n}')
    expect(moved.selection.main.head).toBe(blank + 8)
  })

  it('matches only the plain Option+Right Arrow form', () => {
    const shortcut = { code: 'ArrowRight', shiftKey: false, altKey: true, metaKey: false, ctrlKey: false }
    expect(isLineEndAltShortcut(shortcut)).toBe(true)
    expect(isLineEndAltShortcut({ ...shortcut, code: 'ArrowLeft' })).toBe(false)
    expect(isLineEndAltShortcut({ ...shortcut, shiftKey: true })).toBe(false)
    expect(isLineEndAltShortcut({ ...shortcut, ctrlKey: true })).toBe(false)
  })
})
