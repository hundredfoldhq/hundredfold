/** Undoes what a step did to the block tree. The rules are in `changes.ts`. */
import { isDeepStrictEqual } from "node:util"
import type { Added, Move, Place, Ref, Removed, Snap } from "./change-types.js"
import {
  build,
  contentIds,
  filtered,
  idsIn,
  linkCopies,
  live,
  plain,
  snapshot,
  spanIds,
  unitKey,
  untouched,
} from "./change-values.js"
import {
  addRef,
  childList,
  childRefs,
  indexFor,
  parentsOf,
  removeRefs,
} from "./change-tree.js"
import { hanging, takeAway, unframe, type Thing } from "./change-hanging.js"
import { entryOf } from "./change-record.js"
import { homeFor, mayStand } from "./repair.js"
import { current } from "./change-undo-content.js"
import type { UndoContext } from "./change-context.js"

/** Blocks whose place was dealt with as a change of kind. */
export interface Swapped {
  old: Set<string>
  fresh: Set<string>
  /** By new id, what the change started with, and every id the block had on the way. */
  pairs: Map<string, { gone: Removed; came: Added; chain: string[] }>
}

const withEntry = (snap: Snap, key: string, value: Snap): Snap =>
  snap.kind !== "map"
    ? snap
    : { kind: "map", entries: snap.entries.map(([name, was]) => [name, name === key ? value : was]) }

const without = (snap: Snap, keys: string[]): unknown =>
  snap.kind === "map" ? plain({ kind: "map", entries: snap.entries.filter(([name]) => !keys.includes(name)) }) : null

/** A block with no children, its text and settings as `snap` has them. */
function createBlock(context: UndoContext, id: string, snap: Snap): void {
  const childless = withEntry(snap, "sys:children", { kind: "list", runs: [] })
  context.blocks.set(id, build(childless) as never)
  linkCopies(childless, context.blocks.get(id), context.restored)
}

/** Settings as the change left them: the new block as made, with what the change set on it afterwards. */
function expected(context: UndoContext, came: Added): Snap {
  if (came.snap.kind !== "map") return came.snap
  const entries = new Map(came.snap.entries)
  for (const { values } of context.record.steps) {
    for (const change of values) {
      if (change.path.length !== 1 || change.path[0] !== came.id) continue
      if (change.after) entries.set(change.key, change.after)
      else entries.delete(change.key)
    }
  }
  return { kind: "map", entries: [...entries] }
}

/** The old kind with the new block's text as it is now, or null if the kind has to stay. */
function oldKind(context: UndoContext, gone: Removed, came: Added): Snap | null {
  const block = context.blocks.get(came.id)
  if (!block || context.blocks.has(gone.id)) return null
  const skip = ["prop:text", "sys:children"]
  const now = snapshot(block, live)
  if (!isDeepStrictEqual(without(now, skip), without(expected(context, came), skip))) return null
  const text = entryOf(now, "prop:text")
  return text ? withEntry(gone.snap, "prop:text", text) : filtered(gone.snap, current(context, gone.id))
}

/** Keeps `parents` true when `old` hands its place and its children to `fresh`. */
function handOver(parents: Map<string, string[]>, old: string, fresh: string, children: string[]): void {
  const above = parents.get(old)
  parents.delete(old)
  if (above) parents.set(fresh, above)
  for (const child of children) {
    const listed = parents.get(child) ?? []
    parents.set(child, listed.map((parent) => (parent === old ? fresh : parent)))
  }
}

/**
 * Puts the old block where the new one stands, with the new one's children. `parents` is who lists whom, read
 * once for all the blocks a change swapped.
 */
function swapBack(
  context: UndoContext,
  { gone, came, snap }: { gone: Removed; came: Added; snap: Snap },
  parents: Map<string, string[]>,
): void {
  const { blocks } = context
  const children = childRefs(childList(blocks, came.id) as never)
  createBlock(context, gone.id, snap)
  for (const parent of parents.get(came.id) ?? []) {
    const refs = childRefs(childList(blocks, parent) as never)
    const index = refs.findIndex((entry) => entry.child === came.id)
    const ref = addRef(blocks, parent, gone.id, index)
    // A move the change made of the new block is now a move of the old one.
    context.restored(refs[index].ref, ref)
    if (gone.place) context.restored(gone.place.ref, ref)
  }
  removeRefs(blocks, came.id, parents.get(came.id))
  blocks.delete(came.id)
  for (const { child, ref } of children) context.restored(ref, addRef(blocks, gone.id, child))
  handOver(
    parents,
    came.id,
    gone.id,
    children.map(({ child }) => child),
  )
  context.renames.set(came.id, gone.id)
  context.swapped.push([came.id, gone.id])
}

/** A block converted twice in one change went from its first id to its last. */
function chains(replaced: [string, string][]): Map<string, string[]> {
  const byLast = new Map<string, string[]>()
  for (const [oldId, newId] of replaced) {
    const chain = byLast.get(oldId) ?? [oldId]
    byLast.delete(oldId)
    byLast.set(newId, [...chain, newId])
  }
  return byLast
}

/** What a block converted twice was called in between is what it is called now. */
function renameBetween(context: UndoContext, chain: string[], now: string): void {
  for (const id of chain.slice(1, -1)) context.renames.set(id, now)
}

export function undoKindChanges(context: UndoContext): Swapped {
  const swapped: Swapped = { old: new Set(), fresh: new Set(), pairs: new Map() }
  const steps = context.record.steps
  // The first of each id, as searching the steps in turn would find it.
  const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((one) => [one.id, one] as const).reverse())
  const removed = byId(steps.flatMap((step) => step.removed))
  const added = byId(steps.flatMap((step) => step.added))
  const parents = parentsOf(context.blocks)
  for (const [newId, chain] of chains(context.record.replaced)) {
    const [gone, came] = [removed.get(chain[0]), added.get(newId)]
    // A change that removed the new block too just removed the old one.
    if (!gone || !came || removed.has(newId)) continue
    for (const id of chain.slice(0, -1)) swapped.old.add(id)
    for (const id of chain.slice(1)) swapped.fresh.add(id)
    swapped.pairs.set(newId, { gone, came, chain })
    const snap = oldKind(context, gone, came)
    renameBetween(context, chain, snap ? gone.id : newId)
    if (snap) {
      swapBack(context, { gone, came, snap }, parents)
      continue
    }
    // The kind stays: what belonged under the old block belongs under the new one.
    context.renames.set(gone.id, newId)
    if (context.blocks.has(newId)) context.leave(newId, "setting")
    else context.leave(gone.id, "gone")
  }
  return swapped
}

interface Placement {
  id: string
  place: Place
  up: string[]
  /** For a block that is to be moved back: the reference the change left it with. */
  to?: Ref
}

/** What the whole change did to one block that was there before it. */
interface Net {
  /** Where it stood before the change. */
  from?: Place
  up: string[]
  /** The reference the change left it with. */
  to?: Ref
  removed?: Removed
}

function netRemoval(nets: Map<string, Net>, block: Removed): void {
  // `up` goes with `from`: both are from where the change first found the block.
  const net = nets.get(block.id) ?? { from: block.place, up: block.up }
  nets.set(block.id, { ...net, removed: block, to: undefined })
}

function netMove(nets: Map<string, Net>, { id, from, up = [], to }: Move): void {
  const net = nets.get(id) ?? { from, up }
  // A change of kind lists a child under the new block before it drops the old one, so losing some
  // other reference says nothing about the one the block was left with.
  const lostIt = from && net.to && unitKey(from.ref) === unitKey(net.to.ref)
  const start = net.from ? net : { from, up }
  nets.set(id, { ...net, from: start.from, up: start.up, to: to ?? (lostIt ? undefined : net.to) })
}

/** The parents above `parent` as the change found them, not as its earlier moves had left them. */
function rootward(nets: Map<string, Net>, parent: string, up: string[]): string[] {
  let chain = [parent, ...up]
  const found: string[] = []
  let current = parent
  for (;;) {
    const moved = nets.get(current)
    if (moved?.from) chain = [current, moved.from.parent, ...moved.up]
    const next = chain[chain.indexOf(current) + 1]
    if (!next || next === parent || found.includes(next)) return found
    found.push(next)
    current = next
  }
}

/**
 * A change that moved a block twice is one move, from where it began to where it ended: undone a step at a
 * time it could stop halfway, somewhere the block only passed through.
 */
function netChanges(context: UndoContext): Map<string, Net> {
  const nets = new Map<string, Net>()
  const added = new Set<string>()
  const putIn = new Set(context.record.steps.flatMap((step) => spanIds(step.puts).map(unitKey)))
  // A block the change made and took away again is gone, unless it went with somebody else's work in it.
  const passing = (block: Removed) =>
    added.has(block.id) && contentIds(block.snap).every((id) => putIn.has(unitKey(id)))
  for (const step of context.record.steps) {
    for (const block of step.added) added.add(block.id)
    for (const block of step.removed) if (!passing(block)) netRemoval(nets, block)
    // A block the change made has no earlier place to go back to.
    for (const move of step.moves) if (!added.has(move.id) || nets.has(move.id)) netMove(nets, move)
  }
  const above = [...nets].flatMap(([id, { from, up }]) => (from ? [[id, rootward(nets, from.parent, up)] as const] : []))
  for (const [id, up] of above) nets.set(id, { ...(nets.get(id) as Net), up })
  return nets
}

/** The reference this change made, if nobody has moved the block since. */
function refStill(context: UndoContext, id: string, to: Ref): { parent: string; index: number } | null {
  const wanted = unitKey(context.follow(to.ref))
  for (const parent of parentsOf(context.blocks).get(id) ?? []) {
    const refs = childRefs(childList(context.blocks, parent) as never)
    const index = refs.findIndex((entry) => entry.child === id && unitKey(entry.ref) === wanted)
    if (index >= 0) return { parent, index }
  }
  return null
}

/** A moved block that is still where the change put it, and has somewhere to go back to. */
function lift(context: UndoContext, moved: string, { from, to }: Net): Placement | null {
  // One whose kind somebody has changed since is now its replacement.
  const id = context.block(moved)
  if (!from || !context.blocks.has(id)) return null
  const placement = { id, place: from, up: [] }
  // A block whose old parent is gone, or that somebody else has moved since, stays where it is.
  if (context.blocks.has(context.block(from.parent))) {
    if (!to && !parentsOf(context.blocks).has(id)) return placement
    if (to && refStill(context, id, to)) return { ...placement, to }
  }
  context.leave(id, "moved")
  return null
}

/** The parent a block is to be put back under: its own, else the nearest one above that is left. */
function homeOf(context: UndoContext, { id, place, up }: Placement): string | null {
  const home = [place.parent, ...up].map((parent) => context.block(parent)).find((parent) => context.blocks.has(parent))
  return home ?? homeFor(context.blocks, id)
}

/**
 * Where each block that can go back is to go. That is judged against the tree as it will be, with every other
 * block that goes back in its new place, so that blocks the change swapped round can all return. One that would
 * be inside itself stays.
 */
function settle(context: UndoContext, placements: Placement[]): Map<string, string> {
  const parents = parentsOf(context.blocks)
  const homes = new Map<string, string>()
  for (const placement of placements) {
    const home = homeOf(context, placement)
    if (home) homes.set(placement.id, home)
  }
  const above = (id: string): string | undefined => homes.get(id) ?? parents.get(id)?.[0]
  const inItself = ({ id }: Placement): boolean => {
    const seen = new Set<string>()
    for (let up = above(id); up && !seen.has(up); up = above(up)) {
      if (up === id) return true
      seen.add(up)
    }
    return false
  }
  for (;;) {
    const stuck = placements.filter((placement) => homes.has(placement.id) && inItself(placement))
    if (!stuck.length) return homes
    // A moved block can stay where it is; one brought back has nowhere to stay.
    const one = stuck.find((placement) => placement.to) ?? stuck[0]
    // Asked only of a block that must go somewhere: asking can make a note.
    const fallback = one.to ? null : homeFor(context.blocks, one.id)
    if (fallback && homes.get(one.id) !== fallback) homes.set(one.id, fallback)
    else homes.delete(one.id)
  }
}

/** Takes a block out of where the change put it. */
function takeOut(context: UndoContext, { id, to }: Placement): void {
  const left = to && refStill(context, id, to)
  if (left) childList(context.blocks, left.parent)?.delete(left.index, 1)
}

function putBack(context: UndoContext, { id, place }: Placement, home: string): void {
  // With its note gone the nearest block above is the page, which holds no content of its own.
  const parent = mayStand(context.blocks, id, home) ? home : (homeFor(context.blocks, id) ?? home)
  if (parent !== context.block(place.parent)) context.leave(id, "moved")
  const children = childList(context.blocks, parent)?.toArray() ?? []
  const index = parent === context.block(place.parent) ? indexFor(children, place) : children.length
  context.restored(place.ref, addRef(context.blocks, parent, id, index))
}

/**
 * A move that is only a child changing sides as its parent's kind changed. One the change also moved itself, among
 * its siblings or through another block, is to go back to where it was.
 */
function partOfSwap(id: string, { from, to }: Net, { old, fresh, pairs }: Swapped, moves: Move[]): boolean {
  if (old.has(id) || fresh.has(id)) return true
  if (!from || !to) return (!from || old.has(from.parent)) && (!to || fresh.has(to.parent))
  // The two sides of one change of kind: from one parent's old kind to another's new one is a move.
  const sides = (a: string, b: string): boolean =>
    a !== b && [...pairs.values()].some(({ chain }) => chain.includes(a) && chain.includes(b))
  const own = moves.some((move) => move.id === id && move.from && move.to && !sides(move.from.parent, move.to.parent))
  return sides(from.parent, to.parent) && !own
}

/** A block the change converted and also moved goes back to where it was, whichever kind it now has. */
function liftSwapped(context: UndoContext, { pairs }: Swapped): Placement[] {
  const moves = context.record.steps.flatMap((step) => step.moves)
  return [...pairs].flatMap(([newId, { gone, came, chain }]) => {
    const own = moves.filter((move) => chain.includes(move.id))
    if (!own.length) return []
    // Only a move made under the first id starts from where the change found the block.
    const moved = own.find((move) => move.id === chain[0] && move.from)
    const { from, up = [] } = moved ?? { from: gone.place, up: gone.up }
    const to = own.filter((move) => move.id === newId && move.to).at(-1)?.to ?? came.place
    const id = context.blocks.has(gone.id) ? gone.id : newId
    const lifted = to && lift(context, id, { from, up, to })
    return lifted ? [lifted] : []
  })
}

/** Removed blocks come back without children: each child is then put back by its own place. */
function revive(context: UndoContext, id: string, { from, up, removed }: Net): Placement | null {
  if (!removed || context.blocks.has(id)) return null
  createBlock(context, id, filtered(removed.snap, current(context, id)))
  return from ? { id, place: from, up } : null
}

/** Removed blocks come back first: a moved one may be going back into one of them. */
function reviveAll(context: UndoContext, nets: [string, Net][]): Placement[] {
  for (const [, { removed }] of nets) if (removed) context.willRestore(idsIn(removed.snap))
  return nets.flatMap(([id, net]) => revive(context, id, net) ?? [])
}

function liftAll(context: UndoContext, nets: [string, Net][], swapped: Swapped): Placement[] {
  const moves = context.record.steps.flatMap((step) => step.moves)
  return nets.flatMap(([id, net]) => {
    if (net.removed || partOfSwap(id, net, swapped, moves)) return []
    return lift(context, id, net) ?? []
  })
}

/** Brings back removed blocks and returns moved ones. */
export function undoTree(context: UndoContext, swapped: Swapped): void {
  const nets = [...netChanges(context)]
  const standing = nets.filter(([id]) => !swapped.old.has(id))
  const placements = [
    ...reviveAll(context, standing),
    ...liftAll(context, nets, swapped),
    ...liftSwapped(context, swapped),
  ]
  const homes = settle(context, placements)
  for (const { id } of placements) if (!homes.has(id)) context.leave(id, "moved")
  // In the order they stood in, so that a sibling is back before the one that goes after it. Those that have
  // lost their parent go last, to the end of wherever they land, those of one old parent together.
  const away = ({ id, place }: Placement) => Number(homes.get(id) !== context.block(place.parent))
  const family = (a: Placement, b: Placement) => (away(a) ? a.place.parent.localeCompare(b.place.parent) : 0)
  const going = placements
    .filter(({ id }) => homes.has(id))
    .sort((a, b) => away(a) - away(b) || family(a, b) || a.place.index - b.place.index)
  for (const placement of going) takeOut(context, placement)
  for (const placement of going) putBack(context, placement, homes.get(placement.id) as string)
}

/** Removes the blocks the change added, unless somebody has put something of theirs in them. */
export function removeAdded(context: UndoContext, swapped: Swapped): void {
  const added = context.record.steps.flatMap((step) => step.added)
  // One whose kind somebody has changed since is now its replacement, and is not as the change made it.
  const there = (came: Added) => context.blocks.has(context.block(came.id))
  let waiting = added.filter((came) => !swapped.fresh.has(came.id) && there(came))
  // Only blocks with no children go, so no other block's place in this changes on the way.
  const parents = parentsOf(context.blocks)
  const left = () => waiting.length + context.going.size
  // Again for as long as anything goes: what one hung on may then be free to go.
  for (let count = -1; count !== left(); ) {
    count = left()
    const empty = waiting.filter((came) => untouched(context.blocks.get(context.block(came.id)), expected(context, came)))
    const things: Thing[] = [...context.going]
    const blocks = empty.map((came): Thing => ({ kind: "block", block: came.id, id: context.block(came.id) }))
    const held = hanging(context.blocks, [...things, ...blocks])
    const free = [...things, ...blocks].filter((thing) => !held.has(thing))
    takeAway(context.blocks, free)
    for (const thing of context.going) if (!held.has(thing)) context.going.delete(thing)
    for (const { kind, block, id } of free) {
      if (kind !== "block") continue
      removeRefs(context.blocks, id, parents.get(id))
      context.blocks.delete(id)
      waiting = waiting.filter((came) => came.id !== block)
    }
    unframe(
      context.blocks,
      free.flatMap((thing) => (thing.kind === "block" || thing.kind === "element" ? [thing.id] : [])),
    )
  }
  for (const { block } of context.going) context.leave(block, "kept")
  for (const { id } of waiting) context.leave(id, "kept")
}
