import type { ClassTable } from './classes'
import type { JavaNode } from './syntax'
import { isComplete, withoutCaptures, type JavaType } from './types'

/** Writes types as source text, using the names that already mean them where the text goes. */
export class TypeNames {
  constructor(private readonly classes: ClassTable) {}

  format(type: JavaType, place: JavaNode): string {
    return this.write(withoutCaptures(type), place)
  }

  private write(type: JavaType, place: JavaNode): string {
    switch (type.kind) {
      case 'primitive':
      case 'typeVariable': return type.name
      case 'array': return `${this.write(type.element, place)}[]`
      case 'wildcard': return type.bound ? `? ${type.variance} ${this.write(type.bound, place)}` : '?'
      case 'class': {
        const anonymous = this.classes.info(type.name)
        if (anonymous?.form === 'anonymous') return anonymous.supertypes[0] ? this.write(anonymous.supertypes[0], place) : 'Object'
        const { text } = this.className(type.name, place)
        // A type argument nobody knows cannot be written; the raw type still compiles.
        if (type.args.length === 0 || !type.args.every(isComplete)) return text
        return `${text}<${type.args.map((arg) => this.write(arg, place)).join(', ')}>`
      }
      case 'void': return 'void'
      default: return 'Object'
    }
  }

  /** The shortest text that names a class at `place`, and the import it relies on. */
  private className(name: string, place: JavaNode): { text: string; imported: string | null } {
    const simpleName = name.slice(name.lastIndexOf('.') + 1)
    const meaning = this.classes.resolveName(simpleName, place)
    if (meaning?.kind === 'class' && meaning.name === name) {
      return { text: simpleName, imported: name.includes('.') && !this.classes.isImported(name) && !this.classes.nodeOf(name) ? name : null }
    }
    const outer = this.classes.info(name)?.outer
    if (outer) {
      const { text, imported } = this.className(outer, place)
      return { text: `${text}.${simpleName}`, imported }
    }
    // The simple name means another class here.
    if (meaning) return { text: name, imported: null }
    return { text: simpleName, imported: name.includes('.') && !this.classes.isImported(name) ? name : null }
  }

  /** Imports that `format` relies on and the file does not have. */
  imports(type: JavaType, place: JavaNode): string[] {
    const result = new Set<string>()
    const visit = (part: JavaType): void => {
      if (part.kind === 'array') visit(part.element)
      else if (part.kind === 'wildcard' && part.bound) visit(part.bound)
      else if (part.kind === 'class') {
        const info = this.classes.info(part.name)
        if (info?.form === 'anonymous') return info.supertypes.slice(0, 1).forEach(visit)
        const { imported } = this.className(part.name, place)
        if (imported) result.add(imported)
        if (part.args.every(isComplete)) part.args.forEach(visit)
      }
    }
    visit(withoutCaptures(type))
    return [...result].sort()
  }
}
