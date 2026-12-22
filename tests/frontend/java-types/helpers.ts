import { createJavaTypeModel, type JavaType, type JavaTypeModel, type JavaTypeModelOptions } from '../../../src/java-types'

/** A model of source whose cursor is written as `¦`. */
export function at(marked: string, options?: JavaTypeModelOptions): { model: JavaTypeModel; source: string; position: number } {
  const position = marked.indexOf('¦')
  if (position < 0) throw new Error('The source has no cursor.')
  const source = marked.replace('¦', '')
  return { model: createJavaTypeModel(source, options), source, position }
}

/** A model of source with one range written as `«...»`. */
export function marked(text: string, options?: JavaTypeModelOptions): { model: JavaTypeModel; source: string; range: { from: number; to: number } } {
  const from = text.indexOf('«')
  const to = text.indexOf('»') - 1
  if (from < 0 || to < 0) throw new Error('The source has no marked range.')
  const source = text.replace('«', '').replace('»', '')
  return { model: createJavaTypeModel(source, options), source, range: { from, to } }
}

/** Statements inside a method of `Solution`, after optional other members. */
export function inMethod(statements: string, members = ''): string {
  return `class Solution {\n${members}\n    void solve() {\n        ${statements}\n    }\n}\n`
}

/** A type with simple names, showing type arguments that are not known as `_`. */
export function text(type: JavaType | null | undefined): string | null {
  if (!type) return null
  switch (type.kind) {
    case 'primitive':
    case 'typeVariable': return type.name
    case 'array': return `${text(type.element)}[]`
    case 'wildcard': return type.bound ? `? ${type.variance} ${text(type.bound)}` : '?'
    case 'class': {
      const name = type.name.slice(type.name.lastIndexOf('.') + 1)
      return type.args.length > 0 ? `${name}<${type.args.map(text).join(', ')}>` : name
    }
    case 'unknown': return '_'
    default: return type.kind
  }
}

/** The type of the marked expression. */
export function typeOf(source: string, options?: JavaTypeModelOptions): string | null {
  const { model, range } = marked(source, options)
  return text(model.typeOf(range))
}

/** The type of the expression at the end of `statements`, as the initializer of a `var`. */
export function typeIn(statements: string, expression: string, members = ''): string | null {
  return typeOf(inMethod(`${statements}\n        var result = «${expression}»;`, members))
}
