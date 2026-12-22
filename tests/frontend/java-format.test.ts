import { describe, expect, it } from 'vitest'

import { importBlockRange, javaFormatEdits, removeUnusedJavaTypeImports } from '../../src/java-format'
import type { JavaFormatOptions } from '../../src/java-format/whitespace'
import { javaLanguage } from '../../src/java-language'

const HEADER = 'package shane.leetcode.problems.easy;\n\n'

function format(source: string, options?: JavaFormatOptions): string {
  let formatted = source
  for (const edit of javaFormatEdits(source, javaLanguage.parser.parse(source), options).reverse()) {
    formatted = formatted.slice(0, edit.from) + edit.insert + formatted.slice(edit.to)
  }
  return formatted
}

/** Statements inside a method, written and expected without the lines around them. */
function formatStatements(...lines: string[]): string[] {
  const formatted = format(['class A {', 'void f() {', ...lines, '}', '}', ''].join('\n')).split('\n')
  expect(formatted.slice(0, 2)).toEqual(['class A {', '    void f() {'])
  expect(formatted.slice(-3)).toEqual(['    }', '}', ''])
  return formatted.slice(2, -3).map((line) => line.replace(/^ {8}/, ''))
}

describe('import block range', () => {
  it('spans the leading run of imports without their last line break', () => {
    const source = `${HEADER}import java.util.ArrayList;\nimport java.util.List;\n\nclass Q1 {\n}\n`
    const block = importBlockRange(source)
    expect(block).not.toBeNull()
    expect(block!.count).toBe(2)
    expect(source.slice(block!.from, block!.to)).toBe(
      'import java.util.ArrayList;\nimport java.util.List;',
    )
  })

  it('treats blank lines between imports as part of the same block', () => {
    const source = `${HEADER}import java.util.List;\n\nimport static org.assertj.core.api.Assertions.assertThat;\n\nclass Q1 {}\n`
    expect(importBlockRange(source)?.count).toBe(2)
  })

  it('spans comments between and beside imports', () => {
    const source = 'import java.util.List; // a\n// b\n/* c */\nimport java.util.Set; // d\n\nclass Q1 {}\n'
    const block = importBlockRange(source)!
    expect(block.count).toBe(2)
    expect(source.slice(block.from, block.to)).toBe(source.slice(0, source.indexOf('\n\nclass')))
  })

  it('stops at the first line of code and returns null without imports', () => {
    const split = `${HEADER}import java.util.List;\n\nclass Q1 {}\nimport java.util.Set;\n`
    expect(importBlockRange(split)?.count).toBe(1)
    expect(importBlockRange(`${HEADER}class Q1 {}\n`)).toBeNull()
  })
})

describe('unused import removal', () => {
  it('drops a catalog import once its last reference is gone', () => {
    const source = `${HEADER}import java.util.ArrayList;\nimport java.util.List;\n\nclass Q1 {\n    List<Integer> values = new ArrayList<>();\n}\n`
    const withoutList = source.replace('    List<Integer> values = new ArrayList<>();\n', '')
    expect(removeUnusedJavaTypeImports(source)).toBe(source)
    expect(removeUnusedJavaTypeImports(withoutList)).toBe(
      `${HEADER}class Q1 {\n}\n`,
    )
  })

  it('keeps a longer type that merely contains the name', () => {
    const source = `${HEADER}import java.util.List;\n\nclass Q1 {\n    LinkedList<Integer> values;\n}\n`
    expect(removeUnusedJavaTypeImports(source)).toBe(`${HEADER}class Q1 {\n    LinkedList<Integer> values;\n}\n`)
  })

  it('does not count references inside comments or string literals', () => {
    const source = `${HEADER}import java.util.List;\n\nclass Q1 {\n    // returns a List\n    String label = "List";\n}\n`
    expect(removeUnusedJavaTypeImports(source)).not.toContain('import java.util.List;')
  })

  it('leaves static, wildcard, and hand-written imports alone', () => {
    const source = `${HEADER}import java.util.concurrent.Phaser;\nimport java.util.*;\n\nimport static org.assertj.core.api.Assertions.assertThat;\n\nclass Q1 {}\n`
    expect(removeUnusedJavaTypeImports(source)).toBe(source)
  })

  it('keeps a type that the caller protects', () => {
    const source = `${HEADER}import java.util.List;\n\nclass Q1 {\n    Lis\n}\n`
    expect(removeUnusedJavaTypeImports(source, (type) => type.startsWith('Lis'))).toBe(source)
    expect(removeUnusedJavaTypeImports(source, (type) => type.startsWith('Set'))).not.toContain('import java.util.List;')
  })

  it('takes the blank line of a section that goes', () => {
    const source = `${HEADER}import java.util.List;\n\nclass Q1 {}\n`
    expect(removeUnusedJavaTypeImports(source)).toBe(`${HEADER}class Q1 {}\n`)
    expect(removeUnusedJavaTypeImports('import java.util.List;\n\nclass Q1 {}\n')).toBe('class Q1 {}\n')

    const rest = 'import static org.assertj.core.api.Assertions.assertThat;\n\nclass Q1 {}\n'
    expect(removeUnusedJavaTypeImports(`import org.junit.jupiter.api.Test;\n\nimport java.util.List;\n\n${rest}`))
      .toBe(`import org.junit.jupiter.api.Test;\n\n${rest}`)
  })

  it.each(['{@link List}', '{@linkplain List#of() lists}', '@see List#add(Object)', '@throws List', '@see Map#of(List)'])(
    'counts %s in JavaDoc as a reference',
    (tag) => {
      const source = `import java.util.List;\n\n/**\n * ${tag}\n */\nclass Q1 {\n}\n`
      expect(removeUnusedJavaTypeImports(source)).toBe(source)
    },
  )
})

describe('import organization', () => {
  it('sorts and de-duplicates ordinary imports and moves static imports last', () => {
    const body = 'class Q1 {\n    List<Integer> values = new ArrayList<>();\n}\n'
    const source = `${HEADER}import static org.assertj.core.api.Assertions.assertThat;\nimport java.util.List;\nimport java.util.ArrayList;\nimport java.util.List;\n\n${body}`
    expect(format(source)).toBe(
      `${HEADER}import java.util.ArrayList;\nimport java.util.List;\n\nimport static org.assertj.core.api.Assertions.assertThat;\n\n${body}`,
    )
  })

  it('separates other packages, the JDK, and static imports', () => {
    const source = [
      'import java.util.Map;',
      'import static org.assertj.core.api.Assertions.assertThat;',
      'import java.util.HashMap;',
      'import javax.annotation.Nullable;',
      'import org.junit.jupiter.api.Test;',
      'import io.github.shanepark.Ps;',
      'class Q1 {',
      '    Map<Integer, Integer> counts = new HashMap<>(Ps.size());',
      '}',
      '',
    ].join('\n')
    const formatted = format(source)
    expect(formatted.slice(0, formatted.indexOf('class'))).toBe([
      'import io.github.shanepark.Ps;',
      'import org.junit.jupiter.api.Test;',
      '',
      'import javax.annotation.Nullable;',
      'import java.util.HashMap;',
      'import java.util.Map;',
      '',
      'import static org.assertj.core.api.Assertions.assertThat;',
      '',
      '',
    ].join('\n'))
    expect(format(formatted)).toBe(formatted)
  })

  it('prunes but does not sort imports with comments between or beside them', () => {
    const source = 'import java.util.Set;\n// lists\nimport java.util.List;\nimport java.util.ArrayList; // backing\n\nclass Q1 {\n    List<Integer> a = new ArrayList<>();\n}\n'
    expect(format(source)).toBe(source.replace('import java.util.Set;\n', ''))
  })

  it('leaves the imports alone while a comment or a string has no end', () => {
    const body = 'class Q1 {\n    int a; /* List\n    List<Integer> b;\n}\n'
    const source = `import java.util.List;\nimport java.util.ArrayList;\n\n${body}`
    expect(removeUnusedJavaTypeImports(source)).toBe(source)
    expect(format(source)).toContain('import java.util.List;')
  })
})

describe('whitespace', () => {
  it('trims trailing spaces, keeps up to two blank lines, and ends with one line break', () => {
    expect(format('class Q1 {   \n\n\n\n    int a;\n}\n\n\n')).toBe('class Q1 {\n\n\n    int a;\n}\n')
    expect(format('\n\nclass Q1 {\n}')).toBe('class Q1 {\n}\n')
    expect(format('\n\n  \n')).toBe('')
  })

  it.each([
    ['int value = a( 1,2  );', 'int value = a(1, 2);'],
    ['// a( 1,2  )  ', '// a( 1,2  )'],
    ['String text = "a( 1,2  )";', 'String text = "a( 1,2  )";'],
    ['int value = a(1, /* 2,  3 */ 4  );', 'int value = a(1, /* 2,  3 */ 4);'],
    ['for(int i=n-1; i>=0; i--){}', 'for (int i = n - 1; i >= 0; i--) {\n}'],
    ['for (;;) {\n}', 'for (; ; ) {\n}'],
    ['for(int n:nums)sum+=n;', 'for (int n : nums) sum += n;'],
    ['if(a&&!b){\n}else   if(c){\n}else{\n}', 'if (a && !b) {\n} else if (c) {\n} else {\n}'],
    ['do{\na++;\n}while(a<3);', 'do {\n    a++;\n} while (a < 3);'],
    ['try{\na();\n}catch(Exception e){\n}finally{\n}', 'try {\n    a();\n} catch (Exception e) {\n} finally {\n}'],
    ['List<List<Integer>>values=new ArrayList< >( );', 'List<List<Integer>> values = new ArrayList<>();'],
    ['Map<String,int[]> m;', 'Map<String, int[]> m;'],
    ['int shifted = a>>1;', 'int shifted = a >> 1;'],
    ['int b = - 1;', 'int b = -1;'],
    ['int b = - -a - -1;', 'int b = - -a - -1;'],
    ['int b = a - - a + + a;', 'int b = a - -a + +a;'],
    ['a ++;', 'a++;'],
    ['double d = 1e-3;', 'double d = 1e-3;'],
    ['int[] a = new int[] {1,2 };', 'int[] a = new int[]{1, 2};'],
    ['int [] a = { };', 'int[] a = {};'],
    ['long b = (long)a*( a+1 );', 'long b = (long) a * (a + 1);'],
    ['run(x->x+1,String :: valueOf);', 'run(x -> x + 1, String::valueOf);'],
    ['int b = a<0?-1:1;', 'int b = a < 0 ? -1 : 1;'],
    ['boolean b = o   instanceof   String;', 'boolean b = o instanceof String;'],
    ['outer:for(;;)continue   outer;', 'outer: for (; ; ) continue outer;'],
    ['return;', 'return;'],
    ['throw   new Error( );', 'throw new Error();'],
  ])('writes %j as %j', (source, expected) => {
    expect(formatStatements(...source.split('\n')).join('\n')).toBe(expected)
  })

  it('gives every statement and member its own line', () => {
    expect(format('class A { int a; int b; void f() { a++; b++; } }')).toBe([
      'class A {',
      '    int a;',
      '    int b;',
      '',
      '    void f() {',
      '        a++;',
      '        b++;',
      '    }',
      '}',
      '',
    ].join('\n'))
    expect(formatStatements('switch (a) { case 1: b(); break; default: }')).toEqual([
      'switch (a) {',
      '    case 1:',
      '        b();',
      '        break;',
      '    default:',
      '}',
    ])
    expect(formatStatements('if (a) { b(); } else { }')).toEqual(['if (a) {', '    b();', '} else {', '}'])
  })

  it('keeps short bodies on one line where they are an expression', () => {
    const statements = [
      'if (a) b();',
      'run(() -> { a++; });',
      'run(() -> {});',
      'Object o = new Object() {};',
      'int[][] grid = {{1, 2}, {3}};',
    ]
    expect(formatStatements(...statements)).toEqual(statements)
    const type = 'enum Color { RED, GREEN }\n'
    expect(format(type)).toContain('RED, GREEN')
    expect(format('enum Color{RED,GREEN;}\n')).toBe('enum Color {RED, GREEN;}\n')
    expect(format('enum Color{\nRED;}\n')).toBe('enum Color {\n    RED;\n}\n')
    expect(format('enum Color{RED;int a;}\n')).toBe('enum Color {RED;\n    int a;\n}\n')
  })

  it('keeps the type arguments of a qualified type with many names', () => {
    const statements = [
      'org.a.b.c.D<String> x = g(1);',
      'org.a.b.c.D<org.a.b.c.E<String>> x;',
      'for (org.a.b.c.D<String> x = g(1); i < 3; i++) {',
      '}',
    ]
    expect(formatStatements(...statements)).toEqual(statements)
    expect(formatStatements('boolean x = org.a.b.c.D<k;')).toEqual(['boolean x = org.a.b.c.D < k;'])
  })

  it('separates members with a blank line, above their comments and annotations', () => {
    const source = [
      'package a;',
      'import java.util.List;',
      'class A {',
      '    List<Integer> a;',
      '    int b; // note',
      '    // first',
      '    /** Second. */',
      '    @Test',
      '',
      '    void f() {',
      '    }',
      '    void g() {',
      '    }',
      '    static {',
      '    }',
      '}',
      'class B {',
      '}',
      '',
    ].join('\n')
    expect(format(source)).toBe([
      'package a;',
      '',
      'import java.util.List;',
      '',
      'class A {',
      '    List<Integer> a;',
      '    int b; // note',
      '',
      '    // first',
      '    /** Second. */',
      '    @Test',
      '    void f() {',
      '    }',
      '',
      '    void g() {',
      '    }',
      '',
      '    static {',
      '    }',
      '}',
      '',
      'class B {',
      '}',
      '',
    ].join('\n'))
  })

  it('indents wrapped lines by eight columns and keeps the breaks', () => {
    const lines = [
      'int value =',
      '        first',
      '                + second;',
      'return Arrays.stream(values)',
      '        .map(x -> {',
      '            return x + 1;',
      '        })',
      '        .sum();',
    ]
    expect(formatStatements(...lines.map((line) => line.trim()))).toEqual(lines)
  })

  it('joins detached assignment operators and statement terminators', () => {
    expect(formatStatements('next', '    = value;', 'sum += next', '    ;', 'return sum', '    ;')).toEqual([
      'next = value;', 'sum += next;', 'return sum;',
    ])
  })

  it('keeps empty statements and breaks next to comments', () => {
    const lines = [
      'value // assignment explanation',
      '        = first;',
      'value /* assignment explanation */',
      '        += second;',
      'value += first // trailing explanation',
      ';',
      'if (ready)',
      '    ;',
      'while (ready)',
      '    ;',
    ]
    expect(formatStatements(...lines).map((line) => line.trim())).toEqual(lines.map((line) => line.trim()))
  })

  it('moves the lines of a comment together and keeps commented-out code in the first column', () => {
    const source = [
      'class A {',
      '  /**',
      '    * One.',
      '     */',
      '  void f() {',
      '//        a();',
      '      /* x',
      '           y */',
      '  }',
      '}',
      '',
    ].join('\n')
    expect(format(source)).toBe([
      'class A {',
      '    /**',
      '     * One.',
      '     */',
      '    void f() {',
      '//        a();',
      '        /* x',
      '             y */',
      '    }',
      '}',
      '',
    ].join('\n'))
  })

  it('leaves a text block as it is', () => {
    const block = '"""\na( 1,2  )   \n\n\n\n  b( 3,4  )\n"""'
    expect(format(`class A {\nString s=${block};\n}\n`)).toBe(`class A {\n    String s = ${block};\n}\n`)

    const escaped = block.replace('b(', '\\""" b(')
    expect(format(`class A {\n    String s = ${escaped};\n}\n`)).toContain(escaped)
  })
})

describe('code the parser cannot read', () => {
  it('indents a switch with arrows and leaves its content alone', () => {
    const lines = [
      'int b = switch (a) {',
      '    case 1->2;',
      '    case 3, 4 -> {',
      '        yield a+1;',
      '    }',
      '    default ->  5;',
      '};',
    ]
    expect(formatStatements(...lines.map((line) => line.trim()))).toEqual(lines)
    expect(formatStatements(...lines, 'a=1;').at(-1)).toBe('a = 1;')
  })

  it.each([
    ['an unclosed string', 'class A {\n  String s = "a  b;\n  int  c;\n}\n', 'a  b;'],
    ['an unclosed comment', 'class A {\n  int a;\n  /* b  c\n  int  d;\n}\n', '  /* b  c\n  int  d;\n}\n'],
    ['a string the parser reads as code', 'class A {\n  int a = b(new int[]{, 1}, c("[0,1],[1,2]"));\n}\n', '"[0,1],[1,2]"'],
    ['an unclosed text block', 'class A {\n  String s = """\n  a  b\n\n\n\n}\n', '"""\n  a  b\n\n\n\n}\n'],
  ])('leaves the text of %s alone', (_label, source, text) => {
    expect(format(source)).toContain(text)
  })

  it.each([
    ['class A {\n    void f() {\n        if (a) {\n            b();\n'],
    ['class A {\n    void f() {\n        int b = a +\n        if (c) {\n        }\n    }\n}\n'],
    ['class A {\n    void f() {\n        call(a,\n    }\n\n    int g() {\n    }\n}\n'],
    ['class A {\n    foo bar baz\n\n    void f() {\n    }\n}\n'],
  ])('does not move the code around an unfinished part in %j', (source) => {
    expect(format(source)).toBe(source)
  })

  it.each([
    'int  x =', 'sum  +=', 'int x  = sum +', 'String t  = "ab', 'if (sum  > ', 'help(1, ', 'use(', 'list.add(', 'int[] a  = {1, ', 'int x = k  > 1 ? ', 'for (int i = 0; ', 'help(1)',
  ])('formats the statements around %j and keeps it', (line) => {
    const source = ['class A {', '  void f() {', '    a=1;', `    ${line}`, '    for (int i = 0;i<n;i++) {', '    b=i;', '    }', '    if(c) {', '      d=1;', '    }', '  }', '}', '']
    expect(format(source.join('\n')).split('\n')).toEqual([
      'class A {', '    void f() {', '        a = 1;', `        ${line}`, '        for (int i = 0; i < n; i++) {', '            b = i;', '        }', '        if (c) {', '            d = 1;', '        }', '    }', '}', '',
    ])
  })

  it('does not tear a statement where an unfinished one cannot be completed', () => {
    expect(formatStatements('String t = "ab', 'for (int i = 0;i<n;i++) {', 'b=i;', '}')).toContain('for (int i = 0;i<n;i++) {')
  })

  it('never joins two words', () => {
    const words = (source: string): string[] => source.split(/\W+/).filter(Boolean)
    for (const source of ['class A { int  a  b  c; else  return  x }', 'public  static  foo  class', 'new  int  x  [  ]']) {
      expect(words(format(source))).toEqual(words(source))
    }
  })
})

describe('formatting selected lines', () => {
  const source = 'import java.util.Set;\nclass A {\nint  a;\nvoid f( ) {\nint  b=1;\n\n\n\nint  c=2;   \nint  d=3;\n}\n}\n'

  it('changes only the lines in the range', () => {
    const range = { from: source.indexOf('int  b'), to: source.indexOf('\nint  d') }
    expect(format(source, { range })).toBe(
      source.replace('int  b=1;\n\n\n\nint  c=2;   \n', '    int b = 1;\n\n\n    int c = 2;\n'),
    )
  })
})
