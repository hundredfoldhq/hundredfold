/**
 * Whether two runs of text stand in the note as the two ends of a copy would. A match of characters alone would
 * take words deleted in one place and typed in another for words moved.
 */
import type { Place } from "./change-types.js"
import type { Candidate } from "./change-diff.js"
import { childList, childRefs, isWithin, parentsOf, placeOf, type Blocks } from "./change-tree.js"

/** Where a block stands that was listed before it was there, as one brought back after edits made at once. */
function listing(blocks: Blocks, id: string): Place | undefined {
  const parent = parentsOf(blocks).get(id)?.[0]
  if (!parent) return undefined
  const refs = childRefs(childList(blocks, parent) as never)
  return placeOf(parent, refs, refs.findIndex((entry) => entry.child === id))
}

/**
 * The nearest sibling that says where a block stands. One transaction can add and remove several blocks, and
 * those say nothing, except `wanted` itself.
 */
const nearest = (siblings: string[], wanted: string, churned: Set<string>): string | undefined =>
  siblings.find((id) => id === wanted || !churned.has(id))

/** The new block went in just before the old one, or into the gap the old one left. */
export function tookPlace(gone: string, place: Place, at: Place | undefined, churned: Set<string>): boolean {
  if (nearest(place.next, gone, churned) === gone) return true
  if (!at || at.parent !== place.parent) return false
  const same = (a: string[], b: string[]) => nearest(a, gone, churned) === nearest(b, gone, churned)
  return same(at.prev, place.prev) && same(at.next, place.next)
}

/**
 * The block that now stands before the gap a removed one left. Moves in the same update can bring one there that
 * was not there before.
 */
function beforeGap(blocks: Blocks, place: Place, churned: Set<string>): string | undefined {
  const siblings = childList(blocks, place.parent)?.toArray() ?? []
  const next = place.next.find((id) => !churned.has(id) && siblings.includes(id))
  return siblings[(next ? siblings.indexOf(next) : siblings.length) - 1]
}

/** A join appends to the last block inside the one before, or before the gap it left. */
function joins(blocks: Blocks, place: Place, other: string, before: string | undefined, churned: Set<string>): boolean {
  if (before ? isWithin(blocks, other, before) : place.parent === other) return true
  const now = beforeGap(blocks, place, churned)
  return !!now && isWithin(blocks, other, now)
}

/** A join takes the block that follows or is first inside, a split puts the new one directly after. */
function follows(
  blocks: Blocks,
  { gone, come }: { gone: Candidate; come: Candidate },
  churned: Set<string>,
): boolean {
  const whole = gone.whole ? gone : come
  const other = gone.whole ? come.block : gone.block
  const place = gone.whole ? gone.place : (come.place ?? listing(blocks, come.block))
  if (!place) return false
  // Edits made at once can leave a block listed twice, and so among its own earlier siblings.
  const before = place.prev.find((id) => id !== whole.block && (id === other || !churned.has(id)))
  if (gone.whole) return joins(blocks, place, other, before, churned)
  return before ? before === other : place.parent === other
}

/** A block joined to another that was split afterwards, in one go, turns up in the block split off. */
function passedOn(blocks: Blocks, gone: Candidate, come: Candidate, churned: Set<string>): boolean {
  if (!come.place) return false
  const through = come.place.prev.find((id) => !churned.has(id)) ?? come.place.parent
  return follows(blocks, { gone, come: { ...come, block: through, whole: false } }, churned)
}

/**
 * Whether the two ends of a copy stand as the editor leaves them: a split puts the new block right after the
 * old one or first inside it, a join takes the block that follows or is first inside, and a change of kind
 * puts one block in another's place. Text that only happens to be the same is left where it is.
 */
export function shaped(blocks: Blocks, gone: Candidate, come: Candidate, churned: Set<string>): boolean {
  if (!gone.whole && !come.whole) return false
  if (!gone.whole || !come.whole) return follows(blocks, { gone, come }, churned)
  if (come.place && tookPlace(gone.block, come.place, gone.place, churned)) return true
  return passedOn(blocks, gone, come, churned)
}
