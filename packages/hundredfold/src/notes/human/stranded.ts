/**
 * What arrives for something an undo or another person took away, and stays in the note where nobody sees it: words
 * in a table cell whose row or column is gone, and a connector, group or mind map naming a shape that is gone.
 * Nothing is moved or removed. Whoever made it is told.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import { elementsOf, linesOf, namedBy } from "./change-hanging.js"
import type { Span, UnitId } from "./change-types.js"
import { blocksOf, type Blocks } from "./change-tree.js"
import { isPlainId } from "./live-refs.js"
import type { Author, Unplaced } from "./live-types.js"
import type { Gone, Taken } from "./taken-out.js"

/** Who made what the records know of, and whoever sent the update for the rest. */
export interface Authors {
  /**
   * Who typed `id`, how many characters from it on are theirs too: at least the one, and whether that is known, or they
   * are only put down to whoever sent the update. A copy is its first typist's.
   */
  stretch(id: UnitId): [by: Author, length: number, known: boolean]
  /** Who wrote `id`, which a copy is whoever made it. */
  wrote(id: UnitId): Author
  drew(surface: string, element: string): Author
  sender: Author
}

export interface Arrival {
  added: Span[]
  taken: Taken
}

/** The items the update added that the note still holds. */
function addedItems(doc: Y.Doc, added: Span[]): Y.Item[] {
  const items: Y.Item[] = []
  for (const [client, start, length] of added) {
    for (let clock = start; clock < start + length; ) {
      const struct: unknown = Y.getItem(doc.store, Y.createID(client, clock))
      const { id, length: size } = struct as Y.Item
      if (struct instanceof Y.Item && !struct.deleted) items.push(struct)
      clock = id.clock + size
    }
  }
  return items
}

/** A row or column of the cell at `key` that is not in the table any more. */
function cellUnseen(table: Y.Map<unknown>, key: string): boolean {
  const lines = linesOf(key)
  if (lines.length !== 2) return false
  return lines.some((line) => {
    const [axis, id] = line.split(" ")
    return !table.has(`prop:${axis}.${id}.${axis === "rows" ? "rowId" : "columnId"}`)
  })
}

/** The table and key of `type`, if it is the text of a cell nobody can see. */
function unseenCell(blocks: Blocks, type: unknown): { block: string } | null {
  if (!(type instanceof Y.Text) || !type._item) return null
  const table = type._item.parent as Y.Map<unknown>
  if (table._item?.parent !== (blocks as unknown)) return null
  return cellUnseen(table, type._item.parentSub!) ? { block: table._item!.parentSub! } : null
}

function report(by: Author, block: string, text: string, unknownTypist?: true): Unplaced {
  return { by, block: isPlainId(block) ? block : null, text, ...(unknownTypist && { unknownTypist }) }
}

interface Words {
  by: Author
  words: string
  unknownTypist?: true
}

/** The words in `items`, each typist's apart, and apart from those whose typist is not known. */
function wordsIn(items: readonly Y.Item[], authors: Authors): Words[] {
  const found: Words[] = []
  for (const item of items) {
    if (!(item.content instanceof Y.ContentString)) continue
    for (let at = 0; at < item.content.str.length; ) {
      const [by, length, known] = authors.stretch([item.id.client, item.id.clock + at])
      const words = item.content.str.slice(at, (at += length))
      const theirs = found.find((one) => !one.unknownTypist === known && isDeepStrictEqual(one.by, by))
      if (theirs) theirs.words += words
      else found.push({ by, words, ...(!known && { unknownTypist: true as const }) })
    }
  }
  return found
}

/** The words that can be read in `text`. */
function wordsOf(text: Y.Text, authors: Authors): Words[] {
  const items: Y.Item[] = []
  for (let item = text._start; item; item = item.right) if (!item.deleted) items.push(item)
  return wordsIn(items, authors)
}

/** Words the update put into a cell that is not seen. */
function typedUnseen(blocks: Blocks, items: Y.Item[], authors: Authors): Unplaced[] {
  return items.flatMap((item) => {
    const cell = item.content instanceof Y.ContentString && unseenCell(blocks, item.parent)
    if (!cell) return []
    return wordsIn([item], authors).map(({ by, words, unknownTypist }) => report(by, cell.block, words, unknownTypist))
  })
}

/** Words that were in a row or column the update removed, and are left behind: its sender had not seen them. */
function leftUnseen(blocks: Blocks, gone: Gone, authors: Authors): Unplaced[] {
  if (gone.kind !== "line") return []
  const table = blocks.get(gone.block)
  return [...(table?.entries() ?? [])].flatMap(([key, value]) => {
    const inLine = linesOf(key).includes(`${gone.axis} ${gone.id}`)
    if (!inLine || !(value instanceof Y.Text) || !value.length || !cellUnseen(table!, key)) return []
    return wordsOf(value, authors).map(({ by, words, unknownTypist }) => report(by, gone.block, words, unknownTypist))
  })
}

interface Element {
  surface: string
  map: Y.Map<unknown>
}

/** The item of the shared type that holds `item`. */
const above = (item: Y.Item): Y.Item | null => (item.parent as Y.AbstractType<unknown>)._item

/** The canvas element that `item` is, if it is one: an entry of the surface's `prop:elements.value`. */
function elementIs(item: Y.Item): Element | null {
  const holder = above(item)
  if (holder?.parentSub !== "value" || !(item.content instanceof Y.ContentType)) return null
  const box = above(holder)
  if (box?.parentSub !== "prop:elements") return null
  const surface = above(box)?.parentSub
  const map: unknown = item.content.type
  return surface && map instanceof Y.Map ? { surface, map } : null
}

/** The canvas element that `item` is, or is inside of. */
function elementAround(item: Y.Item): Element | null {
  for (let one: Y.Item | null = item; one; one = above(one)) {
    const element = elementIs(one)
    if (element) return element
  }
  return null
}

function everyElement(blocks: Blocks): Element[] {
  return [...blocks.keys()].flatMap((surface) => {
    return [...(elementsOf(blocks, surface)?.values() ?? [])].map((map) => ({ surface, map }))
  })
}

/** What `element` names that is not in the note. */
function missing(blocks: Blocks, { surface, map }: Element): string[] {
  return namedBy(map, [surface]).flatMap(({ name }) => {
    const there = typeof name !== "string" || blocks.has(name) || elementsOf(blocks, surface)!.has(name)
    return there ? [] : [name]
  })
}

/** What the update did to an element: drew it or changed what it names, and the words it typed in it. */
interface Touched extends Element {
  renamed: boolean
  typed: Y.Item[]
}

/** The keys of an element under which it names others (`namedBy`). */
const NAMING = new Set(["source", "target", "children"])

/** The key of the element `map` under which `item` is, or null if it is the element itself. */
function keyIn(map: Y.Map<unknown>, item: Y.Item): string | null {
  for (let one: Y.Item | null = item; one; one = above(one)) if (one.parent === map) return one.parentSub
  return null
}

function touchedBy(items: Y.Item[]): Map<Y.Map<unknown>, Touched> {
  const touched = new Map<Y.Map<unknown>, Touched>()
  for (const item of items) {
    const element = elementAround(item)
    if (!element) continue
    const found = touched.get(element.map) ?? { ...element, renamed: false, typed: [] }
    const key = keyIn(element.map, item)
    found.renamed ||= key === null || NAMING.has(key)
    if (key === "text" && item.content instanceof Y.ContentString) found.typed.push(item)
    touched.set(element.map, found)
  }
  return touched
}

/**
 * Elements the update drew, renamed an end or a member of, or left naming what it removed, that name something gone:
 * each is reported as it comes to that. After that only the words typed in it are, as they are seen by nobody either:
 * a move, or a change of its colour, says nothing new.
 */
function namingNothing(blocks: Blocks, items: Y.Item[], removed: Gone[], authors: Authors): Unplaced[] {
  const touched = touchedBy(items)
  const gone = new Set(removed.flatMap((one) => (one.kind === "named" ? [one.id] : [])))
  // Only where the update took something away can one it did not touch name what is gone.
  const found = gone.size ? everyElement(blocks) : [...touched.values()]
  return found.flatMap((element) => {
    const names = missing(blocks, element)
    if (!names.length) return []
    const by = touched.get(element.map)
    /** Each typist's words to them, and `to` told of it whether any are theirs or not. */
    const told = (to: Author): Unplaced[] => {
      const words = element.map.get("text")
      const said = words instanceof Y.Text ? wordsOf(words, authors) : []
      if (!said.some((one) => isDeepStrictEqual(one.by, to))) said.unshift({ by: to, words: "" })
      return said.map((one) => report(one.by, element.surface, one.words, one.unknownTypist))
    }
    if (by?.renamed) return told(authors.sender)
    // What this update left naming nothing is whoever drew it.
    if (names.some((name) => gone.has(name))) return told(authors.drew(element.surface, element.map._item!.parentSub!))
    return wordsIn(by?.typed ?? [], authors).map((one) => report(one.by, element.surface, one.words, one.unknownTypist))
  })
}

export function stranded(doc: Y.Doc, { added, taken }: Arrival, authors: Authors): Unplaced[] {
  const blocks = blocksOf(doc)
  const items = addedItems(doc, added)
  return [
    ...typedUnseen(blocks, items, authors),
    ...(taken.removed ?? []).flatMap((gone) => leftUnseen(blocks, gone, authors)),
    ...namingNothing(blocks, items, taken.removed ?? [], authors),
  ]
}
