/** The block tree of a note: a map of blocks, each with a list of its children's ids. */
import * as Y from "yjs"
import { ChildList } from "./change-list.js"
import type { Place, UnitId } from "./change-types.js"
import { live, units, type Sequence } from "./change-values.js"

export type Blocks = Y.Map<Y.Map<unknown>>

/** How many siblings on each side a place remembers. */
export const SIBLINGS = 32

export const blocksOf = (doc: Y.Doc): Blocks => doc.getMap("blocks")

export const flavourOf = (block: Y.Map<unknown> | undefined): string =>
  String(block?.get("sys:flavour") ?? "")

export function childList(blocks: Blocks, id: string): Y.Array<string> | null {
  const list = blocks.get(id)?.get("sys:children")
  return list instanceof Y.Array ? (list as Y.Array<string>) : null
}

export interface ChildRef {
  child: string
  ref: UnitId
}

export function childRefs(list: Y.Array<string>): ChildRef[] {
  return [...units(list as unknown as Sequence, live)].map((unit) => ({
    child: unit.value as string,
    ref: [unit.client, unit.clock] as UnitId,
  }))
}

/** For each referenced block, every block that lists it. A sound note has one. */
export function parentsOf(blocks: Blocks): Map<string, string[]> {
  const parents = new Map<string, string[]>()
  for (const id of blocks.keys()) {
    for (const child of childList(blocks, id)?.toArray() ?? []) {
      const list = parents.get(child)
      if (list) list.push(id)
      else parents.set(child, [id])
    }
  }
  return parents
}

/** How many blocks are looked for one at a time before the whole tree is read after all. */
const LOOKED_FOR = 4

/** The first block that lists each one, as `parentsOf` has them. */
export type Parents = (child: string) => string | undefined

const lists = (list: Y.Array<string>, child: string): boolean => {
  for (let item = list._start; item; item = item.right) {
    if (!item.deleted && item.countable && item.content.getContent().includes(child)) return true
  }
  return false
}

/**
 * The first block that lists `child`. A climb ends at the page, which nothing lists, so every block is looked at: by
 * the map's own entries, since its `keys` makes a list of them all each time.
 */
function listing(blocks: Blocks, child: string): string | undefined {
  for (const [id, item] of blocks._map) {
    if (item.deleted) continue
    const block: unknown = item.content.getContent()[item.length - 1]
    const list: unknown = block instanceof Y.Map ? block.get("sys:children") : undefined
    if (list instanceof Y.Array && lists(list as Y.Array<string>, child)) return id
  }
  return undefined
}

/**
 * Looks for a parent only when one is asked for. Reading the whole tree makes something for every block of it, and
 * a key press asks after one or two, so those are looked for without; whoever asks after many has it read once.
 */
export function parentsRead(blocks: Blocks): Parents {
  const found = new Map<string, string | undefined>()
  let all: Map<string, string[]> | undefined
  return (child) => {
    if (found.has(child)) return found.get(child)
    if (!all && found.size >= LOOKED_FOR) all = parentsOf(blocks)
    if (all) return all.get(child)?.[0]
    const parent = listing(blocks, child)
    found.set(child, parent)
    return parent
  }
}

/** Where `siblings[index]` stands. */
export function placeOf(parent: string, siblings: ChildRef[] | ChildList, index: number): Place {
  // Only the neighbours kept are gone through: a whole list for each of its blocks would take their square.
  const from = Math.max(index - SIBLINGS, 0)
  const near = siblings instanceof ChildList
    ? siblings.names(from, index + 1 + SIBLINGS)
    : siblings.slice(from, index + 1 + SIBLINGS).map((entry) => entry.child)
  const prev = near.slice(0, index - from).reverse()
  const next = near.slice(index - from + 1)
  return { parent, ref: (siblings.at(index) as ChildRef).ref, index, prev, next }
}

/** After the nearest earlier sibling that is there, else before the nearest later one. */
export function indexFor(children: string[], place: Pick<Place, "prev" | "next">): number {
  for (const sibling of place.prev) {
    const at = children.indexOf(sibling)
    if (at >= 0) return at + 1
  }
  for (const sibling of place.next) {
    const at = children.indexOf(sibling)
    if (at >= 0) return at
  }
  return place.prev.length === 0 ? 0 : children.length
}

/**
 * Lists `children` in `parent`, side by side, and answers with the new references. Those that go side by side are to
 * be listed in one call: a long list written an entry at a time takes far more memory than it holds.
 */
export function addRefs(blocks: Blocks, parent: string, children: string[], index?: number): UnitId[] {
  const list = childList(blocks, parent) as Y.Array<string>
  list.insert(index ?? list.length, children)
  // Written by this document, so their ids are the last it has given out. Reading the list for them would take a long
  // list's length squared where many are listed.
  const doc = blocks.doc as Y.Doc
  const first = Y.getState(doc.store, doc.clientID) - children.length
  return children.map((_, i) => [doc.clientID, first + i])
}

/** Lists `child` in `parent` and answers with the new reference. */
export const addRef = (blocks: Blocks, parent: string, child: string, index?: number): UnitId =>
  addRefs(blocks, parent, [child], index)[0]

/**
 * Takes `child` out of every block that lists it. Finding those reads the whole tree, so a caller taking out
 * many blocks gives them.
 */
export function removeRefs(blocks: Blocks, child: string, parents = parentsOf(blocks).get(child)): void {
  for (const parent of parents ?? []) {
    const list = childList(blocks, parent) as Y.Array<string>
    // All read at once: Yjs walks the list for each one asked for.
    const ids = list.toArray()
    for (let i = ids.length - 1; i >= 0; i--) {
      if (ids[i] === child) list.delete(i, 1)
    }
  }
}
