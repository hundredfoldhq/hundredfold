/** The block tree of a note: a map of blocks, each with a list of its children's ids. */
import * as Y from "yjs"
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

/** Where `siblings[index]` stands. */
export function placeOf(parent: string, siblings: ChildRef[], index: number): Place {
  // Only the neighbours kept are gone through: a whole list for each of its blocks would take their square.
  const prev: string[] = []
  for (let i = index - 1; i >= 0 && prev.length < SIBLINGS; i--) prev.push(siblings[i].child)
  const next = siblings.slice(index + 1, index + 1 + SIBLINGS).map((entry) => entry.child)
  return { parent, ref: siblings[index].ref, index, prev, next }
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

/** Lists `child` in `parent` and answers with the new reference. */
export function addRef(blocks: Blocks, parent: string, child: string, index?: number): UnitId {
  const list = childList(blocks, parent) as Y.Array<string>
  const at = index ?? list.length
  list.insert(at, [child])
  return childRefs(list)[at].ref
}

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
