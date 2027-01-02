/**
 * Keeps the block tree of a note sound. Yjs merges edits that do not fit together: two people who move one
 * block leave it listed twice, two who move blocks into each other cut a loop off the page, and a block removed
 * while another is put in it leaves that one listed by nobody.
 *
 * Only the gateway runs this, never a page. The editor itself passes through such states: a change of kind is
 * two updates, with the block's children listed twice or by nobody in between. So a break is repaired only if
 * it is still there, unchanged, a while later: `findBreaks`, wait, `findBreaks` again, and give `repairTree`
 * what is `stillBroken`. A block deeper than a note goes is a break too, mended the same way.
 *
 * A repair is nobody's change. It is made with `repairOrigin`, which keeps it out of history. What it answers
 * with says which child references it made anew: keep it with the change records, so that a later undo of a
 * move knows the block has not been moved by a person.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import { MAX_BLOCK_DEPTH } from "./block-depth.js"
import type { ChangeRecord, Copy, UnitId } from "./change-types.js"
import { addCopy } from "./change-values.js"
import { splitAt } from "./live-apply.js"
import { blocksOf, childList, childRefs, flavourOf, parentsOf, type Blocks } from "./change-tree.js"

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
  /** It stands deeper than a note goes. */
  deep?: true
}

const pagesOf = (blocks: Blocks): string[] =>
  [...blocks.keys()].filter((id) => flavourOf(blocks.get(id)) === PAGE).sort()

/** Where a block is first come to from a page: how far down, and under which block. */
interface Spot {
  depth: number
  under?: string
}

/** Every block that can be reached from a page, a level at a time, so that one comes after what it hangs from. */
function reachable(blocks: Blocks): Map<string, Spot> {
  const reached = new Map<string, Spot>(pagesOf(blocks).map((id) => [id, { depth: 0 }]))
  for (const [id, { depth }] of reached) {
    for (const child of childList(blocks, id)?.toArray() ?? []) {
      if (blocks.has(child) && !reached.has(child)) reached.set(child, { depth: depth + 1, under: id })
    }
  }
  return reached
}

const isDeep = (spot: Spot | undefined): boolean => !!spot && spot.depth > MAX_BLOCK_DEPTH

/** How many blocks stand deeper than a note goes. */
export const tooDeep = (doc: Y.Doc): number => [...reachable(blocksOf(doc)).values()].filter(isDeep).length

/**
 * Every block that is not listed exactly once under the page, every listing of a block that is not there, and every block
 * deeper than a note goes.
 */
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
    const deep = isDeep(reached.get(block))
    if (!(missing || cutOff || deep || listedBy.length !== wanted)) return []
    return [{ block, listedBy, cutOff, missing, ...(deep && { deep }) }]
  })
}

/** The breaks that have not changed between two looks. Each block has at most one. */
export function stillBroken(earlier: Break[], later: Break[]): Break[] {
  const was = new Map(earlier.map((one) => [one.block, one]))
  return later.filter((now) => isDeepStrictEqual(was.get(now.block), now))
}

const childOfPage = (blocks: Blocks, page: string, flavour: string): string | undefined =>
  childList(blocks, page)?.toArray().find((id) => flavourOf(blocks.get(id)) === flavour)

/** A note as the editor makes one, not yet listed anywhere. */
function newNote(blocks: Blocks): string {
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

/** The blocks under a page that others are put in, each looked for once. */
interface Homes {
  page: string
  surface?: string
  note?: string
}

function homesOf(blocks: Blocks, page: string): Homes {
  return { page, surface: childOfPage(blocks, page, SURFACE), note: childOfPage(blocks, page, NOTE) }
}

/** `homeFor`, given what is under the page. `make` adds a note when one is wanted and there is none. */
function homeAmong(blocks: Blocks, id: string, homes: Homes, make: () => string): string {
  const block = blocks.get(id) as Y.Map<unknown>
  if (isPageLevel(flavourOf(block))) return homes.page
  if (onCanvas(block)) return homes.surface ?? homes.page
  return (homes.note ??= make())
}

/** Gives `parent` a list again if somebody has taken its own away. */
function openList(blocks: Blocks, parent: string): Y.Array<string> {
  if (!childList(blocks, parent)) blocks.get(parent)!.set("sys:children", new Y.Array<string>())
  return childList(blocks, parent)!
}

/**
 * Where a block with nowhere to go is put: a note or the surface under the page, a canvas block on the surface,
 * anything else in the first note, which is made if there is none.
 */
export function homeFor(blocks: Blocks, id: string): string | null {
  const page = pagesOf(blocks)[0]
  if (!page) return null
  return homeAmong(blocks, id, homesOf(blocks, page), () => {
    const note = newNote(blocks)
    openList(blocks, page).push([note])
    return note
  })
}

interface Walk {
  tr: Y.Transaction
  blocks: Blocks
  wanted: Set<string>
  reached: Set<string>
  /** By block, the references taken away from it. */
  dropped: Map<string, UnitId[]>
  copies: Copy[]
}

/** Entries written one after another by one writer, as `[writer, first clock, how many]`. */
function runsOf(refs: UnitId[]): [number, number, number][] {
  const runs: [number, number, number][] = []
  for (const [client, clock] of refs) {
    const last = runs.at(-1)
    if (last && last[0] === client && last[1] + last[2] === clock) last[2]++
    else runs.push([client, clock, 1])
  }
  return runs
}

/** Deletes the entries of a list with these ids, splitting them apart first (`live-apply.ts`) rather than by index. */
function takeOut(tr: Y.Transaction, list: Y.Array<string>, refs: UnitId[]): void {
  const runs = runsOf(refs)
  const points = new Map<number, number[]>()
  for (const [client, clock, len] of runs) {
    const there = points.get(client)
    if (there) there.push(clock, clock + len)
    else points.set(client, [clock, clock + len])
  }
  splitAt(tr, points)
  for (const [client, clock, len] of runs) {
    const range = { clients: new Map([[client, [{ clock, len }]]]) }
    Y.iterateDeletedStructs(tr, range as Parameters<typeof Y.iterateDeletedStructs>[1], (item) => (item as Y.Item).delete(tr))
  }
  // The list's own shortcuts to places in it, which deleting by id does not move.
  const marks = (list as unknown as { _searchMarker: unknown[] | null })._searchMarker
  if (marks) marks.length = 0
}

/** Walks down from `from`, taking out each wanted reference to a block already reached or gone. */
function claim({ tr, blocks, wanted, reached, dropped }: Walk, from: string): void {
  const queue = [from]
  reached.add(from)
  for (let next = 0; next < queue.length; next++) {
    const list = childList(blocks, queue[next])
    if (!list) continue
    const extra: UnitId[] = []
    for (const { child, ref } of childRefs(list)) {
      if (blocks.has(child) && !reached.has(child) && flavourOf(blocks.get(child)) !== PAGE) {
        reached.add(child)
        queue.push(child)
        continue
      }
      if (!wanted.has(child)) continue
      extra.push(ref)
      const refs = dropped.get(child)
      if (refs) refs.push(ref)
      else dropped.set(child, [ref])
    }
    if (extra.length) takeOut(tr, list, extra)
  }
}

/** A block of the loop that `start` hangs from, found by going up until a block comes round again. */
function loopAbove(parents: Map<string, string[]>, start: string): string {
  const seen = new Set<string>()
  let current = start
  while (!seen.has(current)) {
    seen.add(current)
    current = (parents.get(current) as string[])[0]
  }
  return current
}

/**
 * The blocks cut off from the page, in the order they are taken: a note or surface first, then the top of a loose
 * branch, then one in a loop. Each is asked for once the one before has claimed what hangs from it.
 */
function* looseBlocks(blocks: Blocks, reached: Set<string>): Generator<string> {
  const cut = [...blocks.keys()].filter((id) => !reached.has(id)).sort()
  const listed = new Set(cut.flatMap((id) => childList(blocks, id)?.toArray() ?? []))
  const pageLevel = cut.filter((id) => isPageLevel(flavourOf(blocks.get(id))))
  for (const id of [...pageLevel, ...cut.filter((id) => !listed.has(id))]) if (!reached.has(id)) yield id
  // What is left hangs from a loop, and whoever lists it is left too, so their lists are as they were.
  const parents = parentsOf(blocks)
  for (const id of cut) if (!reached.has(id)) yield loopAbove(parents, id)
}

/** A block with somewhere to go, and the references taken away from it by the time its place was found. */
interface Placed {
  child: string
  refs: UnitId[]
}

/** Lists `placed` in `home`, all at once. */
function attach({ blocks, copies }: Walk, home: string, placed: Placed[]): void {
  const list = openList(blocks, home)
  const at = list.length
  list.push(placed.map(({ child }) => child))
  // Each was listed only inside the loop it has been taken out of: the same block, under a new reference.
  childRefs(list).slice(at).forEach(({ ref: fresh }, index) => {
    for (const ref of placed[index].refs) addCopy(copies, ref, fresh)
  })
}

function mend(walk: Walk): void {
  const { blocks, wanted, reached, dropped } = walk
  const pages = pagesOf(blocks)
  for (const page of pages) claim(walk, page)
  if (!pages.length) return
  const homes = homesOf(blocks, pages[0])
  const found = new Map<string, Placed[]>()
  const put = (home: string, child: string): void => {
    const placed = { child, refs: [...(dropped.get(child) ?? [])] }
    const there = found.get(home)
    if (there) there.push(placed)
    else found.set(home, [placed])
  }
  const make = (): string => {
    const note = newNote(blocks)
    put(homes.page, note)
    return note
  }
  for (const loose of looseBlocks(blocks, reached)) {
    claim(walk, loose)
    if (!wanted.has(loose)) continue
    const home = homeAmong(blocks, loose, homes, make)
    // A note made just now is to be listed already, not one more block to find a place for.
    reached.add(home)
    const flavour = flavourOf(blocks.get(loose))
    if (flavour === NOTE) homes.note ??= loose
    if (flavour === SURFACE) homes.surface ??= loose
    put(home, loose)
  }
  for (const [home, placed] of found) attach(walk, home, placed)
}

/**
 * What hangs deeper than a note goes from `holder`, a block at the last level, taken out of where it is: in the order it
 * is read. `was` takes the listing each was taken from.
 */
function takeBelow({ tr, blocks }: Walk, holder: string, reached: Map<string, Spot>, was: Map<string, UnitId>): string[] {
  const order: string[] = []
  // Walked in the order it is read.
  const left = [holder]
  while (left.length) {
    const id = left.pop()!
    if (id !== holder) order.push(id)
    const list = childList(blocks, id)
    if (!list) continue
    const taken: ReturnType<typeof childRefs> = []
    for (const one of childRefs(list)) {
      // Only what is first come to past the bound, not what a listing too new to mend also names.
      if (!isDeep(reached.get(one.child)) || was.has(one.child)) continue
      was.set(one.child, one.ref)
      taken.push(one)
    }
    if (!taken.length) continue
    takeOut(tr, list, taken.map(({ ref }) => ref))
    for (const { child } of taken.reverse()) left.push(child)
  }
  return order
}

/**
 * Lists after each of `holders`, in the list of the block they hang from, what is taken from below it. That list is read
 * once and filled from its end, so that no place still to be filled moves: very many may stand side by side.
 */
function liftUnder(walk: Walk, under: string, holders: string[], reached: Map<string, Spot>, was: Map<string, UnitId>): void {
  const after = new Map(holders.map((id) => [id, takeBelow(walk, id, reached, was)]))
  const list = childList(walk.blocks, under)!
  const now = list.toArray()
  for (let at = now.length - 1; at >= 0; at--) {
    const order = after.get(now[at])
    after.delete(now[at])
    if (order?.length) list.insert(at + 1, order)
  }
  for (const { child, ref } of childRefs(list)) {
    const from = was.get(child)
    if (from) addCopy(walk.copies, from, ref)
  }
}

/** Puts what stands deeper than a note goes at the last level, each after the block there that it hung from. */
function raise(walk: Walk): void {
  const reached = reachable(walk.blocks)
  const holders = new Map<string, string[]>()
  for (const [id, { depth, under }] of reached) {
    if (depth !== MAX_BLOCK_DEPTH) continue
    const there = holders.get(under!)
    if (there) there.push(id)
    else holders.set(under!, [id])
  }
  const was = new Map<string, UnitId>()
  for (const [under, ids] of holders) liftUnder(walk, under, ids, reached, was)
}

/**
 * Repairs the blocks in `only`, by default everything that is broken. Extra and dangling references go, and
 * what is cut off is put back. No block and no content is deleted. Nothing is written where nothing is broken.
 */
export function repairTree(doc: Y.Doc, only: Break[] = findBreaks(doc)): ChangeRecord {
  const copies: Copy[] = []
  if (only.length) {
    const found = {
      blocks: blocksOf(doc),
      wanted: new Set(only.map((one) => one.block)),
      reached: new Set<string>(),
      dropped: new Map<string, UnitId[]>(),
      copies,
    }
    doc.transact((tr) => {
      mend({ tr, ...found })
      // After the rest: what was cut off and is put back may hang further down than it did.
      raise({ tr, ...found })
    }, repairOrigin)
  }
  return { version: 1, steps: [], copies, replaced: [], returned: { ids: [], was: [] }, stated: true }
}
