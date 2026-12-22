import { javaLanguage as stockJavaLanguage } from '@codemirror/lang-java'
import { describe, expect, it } from 'vitest'
import { javaLanguage } from '../../src/java-language'

function errorCount(source: string, language = javaLanguage): number {
  let errors = 0
  language.parser.parse(source).iterate({ enter: (node) => { if (node.type.isError) errors += 1 } })
  return errors
}

function nodeNameAt(source: string, text: string): string {
  return javaLanguage.parser.parse(source).resolveInner(source.indexOf(text) + 1).name
}

const inMethod = (body: string) => `class A {\n    void f() {\n        ${body}\n    }\n}\n`

describe('Java parser', () => {
  it.each([
    'exports', 'module', 'open', 'opens', 'provides', 'requires', 'to', 'transitive', 'uses', 'with',
  ])('reads `%s` as an ordinary name', (name) => {
    const source = inMethod(`int ${name} = 1; ${name}++; edge.${name} = ${name}(${name});`)
    expect(errorCount(source)).toBe(0)
    expect(nodeNameAt(source, `${name} = 1`)).toBe('Definition')
  })

  it('still reads real keywords and `var`', () => {
    expect(nodeNameAt(inMethod('return;'), 'return')).toBe('return')
    expect(errorCount(inMethod('var list = new ArrayList<Integer>();'))).toBe(0)
    expect(errorCount(inMethod('int class = 1;'))).toBeGreaterThan(0)
  })

  it('leaves the stock parser unchanged', () => {
    expect(errorCount(inMethod('int to = 1;'), stockJavaLanguage)).toBeGreaterThan(0)
  })
})
