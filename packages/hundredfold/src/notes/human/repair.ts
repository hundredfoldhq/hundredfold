/**
 * Keeps the block tree of a note sound. Yjs merges edits that do not fit together: two people who move one
 * block leave it listed twice, two who move blocks into each other cut a loop off the page, and a block removed
 * while another is put in it leaves that one listed by nobody.
 *
 * Only the gateway runs this, never a page. The editor itself passes through such states: a change of kind is
 * two updates, with the block's children listed twice or by nobody in between. So a break is repaired only if
 * it is still there, unchanged, a while later: `findBreaks`, wait, `findBreaks` again, and give `repairTree`
 * what is `stillBroken`.
 *
 * A repair is nobody's change. It is made with `repairOrigin`, which keeps it out of history. What it answers
 * with says which child references it made anew: keep it with the change records, so that a later undo of a
 * move knows the block has not been moved by a person.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { ChangeRecord, Copy, UnitId } from "./change-types.js"
import { addCopy } from "./change-values.js"
import { addRef, blocksOf, childList, childRefs, flavourOf, parentsOf, type Blocks } from "./change-tree.js"

export const repairOrigin = Object.freeze({ repair: true })

const PAGE = "affine:page"
const NOTE = "affine:note"
const SURFACE = "affine:surface"
/** Blocks that live only on the canvas. */
const CANVAS = new Set(["affine:frame", "affine:edgeless-text"])

export interface Break {
  block: string
  /** The blocks that list it, in order of id, once for each time. */
  listedBy: string[]
  /** It cannot be reached from the page. */
  cutOff: boolean
  /** There is no such block, only the listing. */
  missing: boolean
}

const pagesOf = (blocks: Blocks): string[] =>
  [...blocks.keys()].filter((id) => flavourOf(blocks.get(id)) === PAGE).sort()

function reachable(blocks: Blocks): Set<string> {
  const reached = new Set(pagesOf(blocks))
  for (const id of reached) {
    for (const child of childList(blocks, id)?.toArray() ?? []) if (blocks.has(child)) reached.add(child)
  }
  return reached
}

/** Every block that is not listed exactly once under the page, and every listing of a block that is not there. */
export function findBreaks(doc: Y.Doc): Break[] {
  const blocks = blocksOf(doc)
  if (!pagesOf(blocks).length) return []
  const parents = parentsOf(blocks)
  const reached = reachable(blocks)
  return [...new Set([...blocks.keys(), ...parents.keys()])].sort().flatMap((block) => {
    const missing = !blocks.has(block)
    const listedBy = [...(parents.get(block) ?? [])].sort()
    const cutOff = !missing && !reached.has(block)
    const wanted = flavourOf(blocks.get(block)) === PAGE ? 0 : 1
    return missing || cutOff || listedBy.length !== wanted ? [{ block, listedBy, cutOff, missing }] : []
  })
}

/** The breaks that have not changed between two looks. */
export function stillBroken(earlier: Break[], later: Break[]): Break[] {
  return later.filter((now) => earlier.some((was) => isDeepStrictEqual(was, now)))
}

const childOfPage = (blocks: Blocks, page: string, flavour: string): string | undefined =>
  childList(blocks, page)?.toArray().find((id) => flavourOf(blocks.get(id)) === flavour)

/** Lists `child` in `parent`, which is given a list if somebody has taken its own away. */
function listUnder(blocks: Blocks, parent: string, child: string): UnitId {
  if (!childList(blocks, parent)) blocks.get(parent)!.set("sys:children", new Y.Array<string>())
  return addRef(blocks, parent, child)
}

/** A note as the editor makes one. */
function makeNote(blocks: Blocks, page: string): string {
  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 10)
  const style = { borderRadius: 8, borderSize: 4, borderStyle: "none", shadowType: "--affine-note-shadow-box" }
  const entries: [string, unknown][] = [
    ["sys:id", id],
    ["sys:flavour", NOTE],
    ["sys:version", 1],
    ["sys:children", new Y.Array<string>()],
    ["prop:xywh", "[0,0,498,92]"],
    ["prop:background", "--affine-note-background-white"],
    ["prop:index", "a0"],
    ["prop:lockedBySelf", false],
    ["prop:hidden", false],
    ["prop:displayMode", "both"],
    ["prop:edgeless", new Y.Map([["style", new Y.Map(Object.entries(style))]])],
  ]
  blocks.set(id, new Y.Map(entries))
  listUnder(blocks, page, id)
  return id
}

const isPageLevel = (flavour: string): boolean => flavour === NOTE || flavour === SURFACE

/** On the canvas: a kind that is only ever there, or one that has a size there. */
function onCanvas(block: Y.Map<unknown>): boolean {
  if (CANVAS.has(flavourOf(block))) return true
  const size = String(block.get("prop:xywh") ?? "").match(/-?[\d.]+/g)
  return !!size && (Number(size[2]) > 0 || Number(size[3]) > 0)
}

/** Whether `block` may stand directly under `parent`, as far as the page goes. */
export const mayStand = (blocks: Blocks, block: string, parent: string): boolean => {
  if (flavourOf(blocks.get(parent)) !== PAGE) return true
  return isPageLevel(flavourOf(blocks.get(block)))
}

/**
 * Where a block with nowhere to go is put: a note or the surface under the page, a canvas block on the surface,
 * anything else in the first note, which is made if there is none.
 */
export function homeFor(blocks: Blocks, id: string): string | null {
  const page = pagesOf(blocks)[0]
  if (!page) return null
  const block = blocks.get(id) as Y.Map<unknown>
  if (isPageLevel(flavourOf(block))) return page
  if (onCanvas(block)) return childOfPage(blocks, page, SURFACE) ?? page
  return childOfPage(blocks, page, NOTE) ?? makeNote(blocks, page)
}

interface Walk {
  blocks: Blocks
  wanted: Set<string>
  reached: Set<string>
  /** By block, the references taken away from it. */
  dropped: Map<string, UnitId[]>
  copies: Copy[]
}

/** Walks down from `from`, taking out each wanted reference to a block already reached or gone. */
function claim({ blocks, wanted, reached, dropped }: Walk, from: string): void {
  const queue = [from]
  reached.add(from)
  for (let next = 0; next < queue.length; next++) {
    const list = childList(blocks, queue[next])
    if (!list) continue
    const extra: number[] = []
    childRefs(list).forEach(({ child, ref }, index) => {
      if (blocks.has(child) && !reached.has(child) && flavourOf(blocks.get(child)) !== PAGE) {
        reached.add(child)
        queue.push(child)
        return
      }
      if (!wanted.has(child)) return
      extra.push(index)
      dropped.set(child, [...(dropped.get(child) ?? []), ref])
    })
    for (const index of extra.reverse()) list.delete(index, 1)
  }
}

/** A block of the loop that `start` hangs from, found by going up until a block comes round again. */
function loopAbove(blocks: Blocks, start: string): string {
  const parents = parentsOf(blocks)
  const seen = new Set<string>()
  let current = start
  while (!seen.has(current)) {
    seen.add(current)
    current = (parents.get(current) as string[])[0]
  }
  return current
}

/** A block cut off from the page: a note or surface first, then the top of a loose branch, then one in a loop. */
function nextLoose(blocks: Blocks, reached: Set<string>): string {
  const loose = [...blocks.keys()].filter((id) => !reached.has(id)).sort()
  const listed = new Set(loose.flatMap((id) => childList(blocks, id)?.toArray() ?? []))
  return (
    loose.find((id) => isPageLevel(flavourOf(blocks.get(id)))) ??
    loose.find((id) => !listed.has(id)) ??
    loopAbove(blocks, loose[0])
  )
}

function attach({ blocks, reached, dropped, copies }: Walk, loose: string): void {
  const home = homeFor(blocks, loose)
  if (!home) return
  // A note made just now is under the page already, not one more block to find a place for.
  reached.add(home)
  const fresh = listUnder(blocks, home, loose)
  // It was listed only inside the loop it has been taken out of: the same block, under a new reference.
  for (const ref of dropped.get(loose) ?? []) addCopy(copies, ref, fresh)
}

function mend(walk: Walk): void {
  const { blocks, wanted, reached } = walk
  for (const page of pagesOf(blocks)) claim(walk, page)
  while ([...blocks.keys()].some((id) => !reached.has(id))) {
    const loose = nextLoose(blocks, reached)
    claim(walk, loose)
    if (wanted.has(loose)) attach(walk, loose)
  }
}

/**
 * Repairs the blocks in `only`, by default everything that is broken. Extra and dangling references go, and
 * what is cut off is put back. No block and no content is deleted. Nothing is written where nothing is broken.
 */
export function repairTree(doc: Y.Doc, only: Break[] = findBreaks(doc)): ChangeRecord {
  const copies: Copy[] = []
  if (only.length) {
    const walk: Walk = {
      blocks: blocksOf(doc),
      wanted: new Set(only.map((one) => one.block)),
      reached: new Set(),
      dropped: new Map(),
      copies,
    }
    doc.transact(() => mend(walk), repairOrigin)
  }
  return { version: 1, steps: [], copies, replaced: [], returned: { ids: [], was: [] }, stated: true }
}
