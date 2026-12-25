import { StateEffect, StateField, type EditorState, type Extension, type Text, type Transaction } from '@codemirror/state'
import { ViewPlugin, type EditorView, type PluginValue, type ViewUpdate } from '@codemirror/view'
import type { JavaTypeMembers, JavaTypeMembersMetadata } from '../backend'
import { setPsLibraryMetadata } from '../completions/library'
import { createJavaTypeModel, type JavaTypeModel } from '../java-types'
import { documentLoad } from './document-load'

/** How long the document must rest before classes it mentions are looked up. */
export const TYPE_LOOKUP_DELAY_MS = 300

/**
 * Names asked for at once. The inspector keeps 128 types and answers only while it holds all requested ones, so a larger
 * request would never be answered.
 */
const MAX_NAMES_PER_LOOKUP = 64

type InspectTypes = (typeNames: string[]) => Promise<JavaTypeMembersMetadata>
type TypeLibrary = ReadonlyMap<string, JavaTypeMembers>

const NO_TYPES: TypeLibrary = new Map()

const addTypes = StateEffect.define<readonly JavaTypeMembers[]>()

/** Whether what has been looked up no longer counts: for another document, or because the project's class path changed. */
function startsOver(transaction: Transaction): boolean {
  return transaction.annotation(documentLoad) !== undefined || transaction.effects.some((effect) => effect.is(setPsLibraryMetadata))
}

/** Classes of the project's class path that the open document has led to. */
const typeLibrary = StateField.define<TypeLibrary>({
  create: () => NO_TYPES,
  update(value, transaction) {
    let library = startsOver(transaction) ? NO_TYPES : value
    for (const effect of transaction.effects) {
      if (effect.is(addTypes)) library = new Map([...library, ...effect.value.map((type) => [type.typeName, type] as const)])
    }
    return library
  },
})

const models = new WeakMap<Text, { library: TypeLibrary; model: JavaTypeModel }>()

/** The type model of a document version, shared by everything that asks for it. */
export function javaTypeModel(state: EditorState): JavaTypeModel {
  const library = state.field(typeLibrary, false) ?? NO_TYPES
  const known = models.get(state.doc)
  if (known?.library === library) return known.model
  const model = createJavaTypeModel(state.doc.toString(), { library: library.values() })
  models.set(state.doc, { library, model })
  return model
}

const lookups = new WeakMap<EditorView, TypeLookup>()

/** Supplies the type model with classes that neither the document nor the bundled library declares. */
class TypeLookup implements PluginValue {
  /** Names looked up since the last start, whether or not they were found. */
  private asked = new Set<string>()
  /** One request runs at a time, so that they do not push each other out of the inspector's cache. */
  private request: Promise<void> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly view: EditorView, private readonly inspect: InspectTypes) {
    lookups.set(view, this)
    this.schedule()
  }

  update(update: ViewUpdate): void {
    const isStart = update.transactions.some(startsOver)
    if (isStart) this.reset()
    // A class that has just been added may mention further ones.
    if (isStart || update.docChanged || update.startState.field(typeLibrary) !== update.state.field(typeLibrary)) this.schedule()
  }

  private schedule(): void {
    this.cancel()
    this.timer = setTimeout(() => void this.run(), TYPE_LOOKUP_DELAY_MS)
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  /** Forget the names and the request from before. */
  private reset(): void {
    this.asked = new Set()
    this.request = null
  }

  /** Wait for the request that is running; when it brings nothing, ask for the classes missing now. */
  async run(): Promise<boolean> {
    this.cancel()
    const { asked } = this
    const library = this.view.state.field(typeLibrary)
    const isChanged = (): boolean => asked !== this.asked || this.view.state.field(typeLibrary) !== library
    while (this.request) {
      await this.request
      if (isChanged()) return true
    }
    const names = javaTypeModel(this.view.state).missingTypes().filter((name) => !asked.has(name)).slice(0, MAX_NAMES_PER_LOOKUP)
    if (names.length === 0) return false
    const request = this.ask(names, asked)
    this.request = request
    await request
    return isChanged()
  }

  private async ask(names: string[], asked: Set<string>): Promise<void> {
    for (const name of names) asked.add(name)
    const types = await this.inspect(names).then((metadata) => metadata.types.filter((type) => type.available), () => [])
    // The lookup may have started over, or the view been closed, in the meantime.
    if (asked !== this.asked) return
    this.request = null
    if (types.length > 0) this.view.dispatch({ effects: addTypes.of(types) })
    // Names beyond the limit are left.
    else this.schedule()
  }

  destroy(): void {
    this.cancel()
    this.reset()
    lookups.delete(this.view)
  }
}

/**
 * Look up the classes that the last questions to the model led to without waiting for the document to rest. Resolves to
 * true when `javaTypeModel` knows more than before, so that asking it again is worthwhile.
 */
export function lookUpJavaTypes(view: EditorView): Promise<boolean> {
  return lookups.get(view)?.run() ?? Promise.resolve(false)
}

/** Keeps `javaTypeModel` informed about the project's own classes. */
export function javaTypeLookup(inspect?: InspectTypes): Extension {
  return inspect ? [typeLibrary, ViewPlugin.define((view) => new TypeLookup(view, inspect))] : typeLibrary
}
