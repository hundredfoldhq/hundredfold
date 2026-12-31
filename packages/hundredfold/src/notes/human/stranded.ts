/**
 * What arrives for something an undo or another person took away, and stays in the note where nobody sees it: words
 * in a table cell whose row or column is gone, and a connector, group or mind map naming a shape that is gone.
 * Nothing is moved or removed. Whoever made it is told.
 */
import * as Y from "yjs"
import { elementsOf, linesOf, namedBy } from "./change-hanging.js"
import type { Span, UnitId } from "./change-types.js"
import { blocksOf, type Blocks } from "./change-tree.js"
import { isPlainId } from "./live-refs.js"
import type { Author, Unplaced } from "./live-types.js"
import type { Gone, Taken } from "./taken-out.js"

/** Who made what the records know of, and whoever sent the update for the rest. */
export interface Authors {
  typed(id: UnitId): Author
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

function report(by: Author, block: string, text: string): Unplaced {
  return { by, block: isPlainId(block) ? block : null, text }
}

/** Words the update put into a cell that is not seen. */
function typedUnseen(blocks: Blocks, items: Y.Item[], authors: Authors): Unplaced[] {
  return items.flatMap((item) => {
    const cell = item.content instanceof Y.ContentString && unseenCell(blocks, item.parent)
    if (!cell) return []
    return [report(authors.typed([item.id.client, item.id.clock]), cell.block, (item.content as Y.ContentString).str)]
  })
}

/** Words that were in a row or column the update removed, and are left behind: its sender had not seen them. */
function leftUnseen(blocks: Blocks, gone: Gone, authors: Authors): Unplaced[] {
  if (gone.kind !== "line") return []
  const table = blocks.get(gone.block)
  return [...(table?.entries() ?? [])].flatMap(([key, value]) => {
    const inLine = linesOf(key).includes(`${gone.axis} ${gone.id}`)
    if (!inLine || !(value instanceof Y.Text) || !value.length || !cellUnseen(table!, key)) return []
    const { client, clock } = value._start!.id
    return [report(authors.typed([client, clock]), gone.block, value.toString())]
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

/** Elements the update made or changed, or left naming what it removed, that now name something gone. */
function namingNothing(blocks: Blocks, items: Y.Item[], removed: Gone[], authors: Authors): Unplaced[] {
  const touched = new Map<Y.Map<unknown>, Element>()
  for (const item of items) {
    const element = elementAround(item)
    if (element) touched.set(element.map, element)
  }
  const gone = new Set(removed.flatMap((one) => (one.kind === "named" ? [one.id] : [])))
  // Only where the update took something away can one it did not touch name what is gone.
  const found = gone.size ? everyElement(blocks) : [...touched.values()]
  return found.flatMap((element) => {
    const names = missing(blocks, element)
    if (!names.length || !(touched.has(element.map) || names.some((name) => gone.has(name)))) return []
    // What this update drew or changed is its sender's; what it left naming nothing is whoever drew it.
    const by = touched.has(element.map) ? authors.sender : authors.drew(element.surface, element.map._item!.parentSub!)
    const words = element.map.get("text")
    return [report(by, element.surface, words instanceof Y.Text ? words.toString() : "")]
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
