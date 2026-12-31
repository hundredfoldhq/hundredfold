/** Where blocks stand, or stood, against each other. */
import type * as Y from "yjs"
import type { Place } from "./change-types.js"
import { childList, parentsOf, type Blocks } from "./change-tree.js"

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

/** Directly after `other`, or first inside it. */
export function rightAfter(place: Place, other: string, churned: Set<string>): boolean {
  const before = nearest(place.prev, other, churned)
  return before ? before === other : place.parent === other
}

const children = (blocks: Blocks, id: string): string[] => childList(blocks, id)?.toArray() ?? []

const flavourOf = (blocks: Blocks, id: string): unknown => blocks.get(id)?.get("sys:flavour")

/** `other` is `from`, or the last block inside it, or the last inside that, and so on. */
function endsWith(blocks: Blocks, from: string, other: string, churned: Set<string>): boolean {
  const seen = new Set<string>()
  for (let id: string | undefined = from; id && !seen.has(id); ) {
    if (id === other) return true
    seen.add(id)
    id = children(blocks, id).filter((child) => child === other || !churned.has(child)).at(-1)
  }
  return false
}

/** The note before `note` on its page. */
function noteBefore(blocks: Blocks, note: string): string | undefined {
  if (flavourOf(blocks, note) !== "affine:note") return undefined
  const page = parentsOf(blocks).get(note)?.[0]
  const siblings = page ? children(blocks, page) : []
  return siblings.slice(0, siblings.indexOf(note)).reverse().find((id) => flavourOf(blocks, id) === "affine:note")
}

/**
 * The block that stood at `place` came straight after `other` as a note is read: after it as a sibling, after
 * the last block inside the sibling before, or first inside it.
 */
export function followed(blocks: Blocks, place: Place, other: string, churned: Set<string>): boolean {
  const before = nearest(place.prev, other, churned)
  if (before) return endsWith(blocks, before, other, churned)
  if (place.parent === other) return true
  const note = noteBefore(blocks, place.parent)
  return !!note && endsWith(blocks, note, other, churned)
}

/** The level of a heading, or 0 for any other block. */
function level(blocks: Blocks, id: string): number {
  const block = blocks.get(id) as Y.Map<unknown> | undefined
  if (block?.get("sys:flavour") !== "affine:paragraph") return 0
  return Number(/^h([1-6])$/.exec(String(block.get("prop:type")))?.[1] ?? 0)
}

/**
 * `id` stands straight after the section a collapsed heading hides, which runs up to the next heading of its
 * level or higher.
 */
export function afterSection(blocks: Blocks, heading: string, id: string): boolean {
  const own = level(blocks, heading)
  const parent = parentsOf(blocks).get(heading)?.[0]
  if (!own || !parent || blocks.get(heading)?.get("prop:collapsed") !== true) return false
  const siblings = children(blocks, parent)
  const [from, to] = [siblings.indexOf(heading), siblings.indexOf(id)]
  const ends = (other: string) => level(blocks, other) > 0 && level(blocks, other) <= own
  if (from < 0 || to <= from || siblings.slice(from + 1, to).some(ends)) return false
  return to + 1 === siblings.length || ends(siblings[to + 1])
}

/** The new blocks that stand in a row straight after `id`, and the new ones inside them, in reading order. */
export function newAfter(blocks: Blocks, id: string, added: Set<string>): string[] {
  const parent = parentsOf(blocks).get(id)?.[0]
  if (!parent) return []
  const siblings = children(blocks, parent)
  const found: string[] = []
  const walk = (one: string): void => {
    if (found.includes(one)) return
    found.push(one)
    children(blocks, one).filter((child) => added.has(child)).forEach(walk)
  }
  for (let i = siblings.indexOf(id) + 1; added.has(siblings[i]); i++) walk(siblings[i])
  return found
}
