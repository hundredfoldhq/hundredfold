/** The block tree of a note: a map of blocks, each with a list of its children's ids. */
import * as Y from "yjs"
import type { Place, UnitId } from "./change-types.js"
import { live, units, type Sequence } from "./change-values.js"

export type Blocks = Y.Map<Y.Map<unknown>>

/** How many siblings on each side a place remembers. */
const SIBLINGS = 32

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

export function isWithin(blocks: Blocks, id: string, ancestor: string): boolean {
  const seen = new Set<string>()
  const queue = [ancestor]
  while (queue.length) {
    const next = queue.pop() as string
    if (next === id) return true
    if (seen.has(next)) continue
    seen.add(next)
    queue.push(...(childList(blocks, next)?.toArray() ?? []))
  }
  return false
}

/** Where `siblings[index]` stands. */
export function placeOf(parent: string, siblings: ChildRef[], index: number): Place {
  const near = (side: ChildRef[]): string[] => side.slice(0, SIBLINGS).map((entry) => entry.child)
  const prev = near(siblings.slice(0, index).reverse())
  return { parent, ref: siblings[index].ref, index, prev, next: near(siblings.slice(index + 1)) }
}

/** After the nearest earlier sibling that is there, else before the nearest later one. */
export function indexFor(children: string[], place: Place): number {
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

export function removeRefs(blocks: Blocks, child: string): void {
  for (const parent of parentsOf(blocks).get(child) ?? []) {
    const list = childList(blocks, parent) as Y.Array<string>
    for (let i = list.length - 1; i >= 0; i--) {
      if (list.get(i) === child) list.delete(i, 1)
    }
  }
}

const PAGE = "affine:page"

/** Where a block with nowhere to go is put: the first note block, else the page. */
export function fallbackParent(blocks: Blocks): string | null {
  const page = [...blocks.keys()].filter((id) => flavourOf(blocks.get(id)) === PAGE).sort()[0]
  if (!page) return null
  const note = childList(blocks, page)?.toArray().find((id) => flavourOf(blocks.get(id)) === "affine:note")
  return note ?? page
}

/** Walks down from `from`, taking out every reference to a block already reached or gone. */
function claim(blocks: Blocks, from: string, reached: Set<string>): void {
  const queue = [from]
  reached.add(from)
  for (let next = 0; next < queue.length; next++) {
    const list = childList(blocks, queue[next])
    if (!list) continue
    const extra: number[] = []
    list.toArray().forEach((child, index) => {
      if (!blocks.has(child) || reached.has(child) || flavourOf(blocks.get(child)) === PAGE) {
        extra.push(index)
        return
      }
      reached.add(child)
      queue.push(child)
    })
    for (const index of extra.reverse()) list.delete(index, 1)
  }
}

/** A block cut off from the page: the top of a loose branch if there is one, else one in a loop. */
function nextLoose(blocks: Blocks, reached: Set<string>): string {
  const loose = [...blocks.keys()].filter((id) => !reached.has(id)).sort()
  const listed = new Set(loose.flatMap((id) => childList(blocks, id)?.toArray() ?? []))
  return loose.find((id) => !listed.has(id)) ?? loose[0]
}

/**
 * Makes the tree sound again after edits that Yjs merged but that do not fit together: two people who moved
 * one block leave it listed twice, and two who moved blocks into each other cut a loop off the page.
 * It drops extra and dangling references and reattaches what is cut off. No block and no content is deleted.
 * One copy of the document should run it, over changes that have arrived whole.
 */
export function repairTree(doc: Y.Doc, origin?: unknown): void {
  const blocks = blocksOf(doc)
  const home = fallbackParent(blocks)
  if (!home) return
  doc.transact(() => {
    const reached = new Set<string>()
    const pages = [...blocks.keys()].filter((id) => flavourOf(blocks.get(id)) === PAGE).sort()
    for (const page of pages) claim(blocks, page, reached)
    while (reached.size < blocks.size) {
      const loose = nextLoose(blocks, reached)
      addRef(blocks, home, loose)
      claim(blocks, loose, reached)
    }
  }, origin)
}
