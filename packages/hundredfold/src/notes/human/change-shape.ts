/** Where blocks stand, or stood, against each other. */
import type * as Y from "yjs"
import type { Place } from "./change-types.js"
import { childList, type Blocks, type Parents } from "./change-tree.js"
import { spend } from "./change-work.js"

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

/**
 * Those of `wanted` among the siblings up to the first this transaction neither added nor removed: the only ones
 * `nearest` can find.
 */
function* reach(siblings: string[], churned: Set<string>, wanted: Set<string>): Generator<string> {
  for (const id of siblings) {
    if (wanted.has(id)) yield id
    if (!churned.has(id)) return
  }
}

const settled = (siblings: string[], churned: Set<string>): string | null =>
  siblings.find((id) => !churned.has(id)) ?? null

const spotOf = ({ parent, prev, next }: Place, churned: Set<string>): string =>
  JSON.stringify([parent, settled(prev, churned), settled(next, churned)])

/** A block that may have been replaced: where it stood when it went, and by what its text is looked for. */
export interface Went {
  id: string
  keys: string[]
  kind: string
  at?: Place
}

/** One that may have replaced it. */
export interface Came {
  key: string
  kind: string
  place?: Place
}

/** Blocks of one text: those at each spot, by kind, and by an id that says where they stand. */
interface Alike<T> {
  by: Map<string, T[]>
  spots: Map<string, Map<string, T[]>>
  /** All of them, and on the other side those listed beside themselves, of whom `spotOf` says nothing. */
  rest: T[]
}

const listIn = <T>(map: Map<string, T[]>, key: string): T[] => {
  let list = map.get(key)
  if (!list) map.set(key, (list = []))
  return list
}

function alikeIn<T>(index: Map<string, Alike<T>>, key: string): Alike<T> {
  let found = index.get(key)
  if (!found) index.set(key, (found = { by: new Map(), spots: new Map(), rest: [] }))
  return found
}

function atSpot<T>(alike: Alike<T>, spot: string, kind: string, one: T): void {
  let kinds = alike.spots.get(spot)
  if (!kinds) alike.spots.set(spot, (kinds = new Map()))
  listIn(kinds, kind).push(one)
}

/** Those of the same spot that are of another kind, as one of the same kind is no change of kind. */
function* others<T>(alike: Alike<T>, spot: string, kind: string): Generator<T> {
  for (const [other, list] of alike.spots.get(spot) ?? []) if (other !== kind) yield* list
}

/** Whether a block was listed beside itself, as only a broken tree has it: where it stood then says nothing. */
const unsound = ({ id, at }: Went): boolean => !!at && (at.prev.includes(id) || at.next.includes(id))

/** Those that came, by their text. */
function indexCames<C>(cames: C[], churned: Set<string>, ids: Set<string>, came: (one: C) => Came) {
  const newer = new Map<string, Alike<C>>()
  for (const one of cames) {
    const { key, kind, place } = came(one)
    if (!place) continue
    const alike = alikeIn(newer, key)
    alike.rest.push(one)
    for (const id of reach(place.next, churned, ids)) listIn(alike.by, id).push(one)
    atSpot(alike, spotOf(place, churned), kind, one)
  }
  return newer
}

/** Those that went, by each text they are looked for by. */
function indexGones<G>(gones: G[], churned: Set<string>, went: (one: G) => Went) {
  const older = new Map<string, Alike<G>>()
  for (const one of gones) {
    const gone = went(one)
    for (const key of gone.keys) {
      const alike = alikeIn(older, key)
      listIn(alike.by, gone.id).push(one)
      if (unsound(gone)) alike.rest.push(one)
      else if (gone.at) atSpot(alike, spotOf(gone.at, churned), gone.kind, one)
    }
  }
  return older
}

/**
 * Which blocks could have taken which others' places, as `tookPlace` reads it, without going through every pair:
 * a few thousand with the same words would be millions of them. What it answers with holds every block that did,
 * and some that did not, one of them perhaps twice.
 */
export function inPlace<G, C>(
  gones: G[],
  cames: C[],
  churned: Set<string>,
  went: (one: G) => Went,
  came: (one: C) => Came,
): { cames: (gone: G) => Iterable<C>; gones: (came: C) => Iterable<G> } {
  const ids = new Set(gones.map((one) => went(one).id))
  const newer = indexCames(cames, churned, ids, came)
  const older = indexGones(gones, churned, went)
  function* taking(one: G): Generator<C> {
    const gone = went(one)
    for (const key of gone.keys) {
      const alike = newer.get(key)
      if (!alike) continue
      if (unsound(gone)) {
        yield* alike.rest
        continue
      }
      yield* alike.by.get(gone.id) ?? []
      if (gone.at) yield* others(alike, spotOf(gone.at, churned), gone.kind)
    }
  }
  function* taken(one: C): Generator<G> {
    const { key, kind, place } = came(one)
    const alike = older.get(key)
    if (!alike || !place) return
    for (const id of reach(place.next, churned, ids)) yield* alike.by.get(id) ?? []
    yield* others(alike, spotOf(place, churned), kind)
    yield* alike.rest
  }
  return { cames: (gone) => counted(taking(gone)), gones: (came) => counted(taken(came)) }
}

/** Those of `list`, a step of work each: where many hold the same text, there are as many pairs as its square. */
function* counted<T>(list: Iterable<T>): Generator<T> {
  for (const one of list) {
    spend()
    yield one
  }
}

/** Reading a list takes as long as it is, and it is read for each block that asks about a sibling. */
function children(blocks: Blocks, id: string): string[] {
  const list = childList(blocks, id)
  if (!list) return []
  spend(1 + (list.length >> 6))
  return list.toArray()
}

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

/** Every block `rightAfter` could answer yes for: a few, so that pairs are found from them and not tried one by one. */
export function* directlyBefore({ parent, prev }: Place, churned: Set<string>): Generator<string> {
  yield parent
  for (const id of prev) {
    yield id
    if (!churned.has(id)) return
  }
}

/** `from`, and every block `endsWith` could find at the end of it. */
function endsOf(blocks: Blocks, from: string, churned: Set<string>): string[] {
  const found = new Set<string>()
  for (let id: string | undefined = from; id && !found.has(id); ) {
    found.add(id)
    const inside = children(blocks, id)
    let at = inside.length - 1
    while (at >= 0 && churned.has(inside[at])) found.add(inside[at--])
    id = inside[at]
  }
  return [...found]
}

/** The note before `note` on its page. */
function noteBefore(blocks: Blocks, note: string, parents: Parents): string | undefined {
  if (flavourOf(blocks, note) !== "affine:note") return undefined
  const page = parents(note)
  const siblings = page ? children(blocks, page) : []
  return siblings.slice(0, siblings.indexOf(note)).reverse().find((id) => flavourOf(blocks, id) === "affine:note")
}

/**
 * The block that stood at `place` came straight after `other` as a note is read: after it as a sibling, after
 * the last block inside the sibling before, or first inside it.
 */
export function followed(
  blocks: Blocks,
  place: Place,
  other: string,
  churned: Set<string>,
  parents: Parents,
): boolean {
  const before = nearest(place.prev, other, churned)
  if (before) return endsWith(blocks, before, other, churned)
  if (place.parent === other) return true
  const note = noteBefore(blocks, place.parent, parents)
  return !!note && endsWith(blocks, note, other, churned)
}

/** Every block `followed` could answer yes for, given where the other stood. */
export function couldFollow(blocks: Blocks, churned: Set<string>, parents: Parents): (place: Place) => Iterable<string> {
  const read = new Map<string, string[]>()
  const ends = (from: string): string[] => {
    let found = read.get(from)
    if (!found) read.set(from, (found = endsOf(blocks, from, churned)))
    return found
  }
  return function* ({ parent, prev }) {
    for (const id of prev) {
      if (!churned.has(id)) return yield* ends(id)
      yield id
    }
    yield parent
    const note = noteBefore(blocks, parent, parents)
    if (note) yield* ends(note)
  }
}

/** The level of a heading, or 0 for any other block. */
function level(blocks: Blocks, id: string): number {
  const block = blocks.get(id) as Y.Map<unknown> | undefined
  if (block?.get("sys:flavour") !== "affine:paragraph") return 0
  return Number(/^h([1-6])$/.exec(String(block.get("prop:type")))?.[1] ?? 0)
}

export const collapsedHeading = (blocks: Blocks, id: string): boolean =>
  level(blocks, id) > 0 && blocks.get(id)?.get("prop:collapsed") === true

/**
 * `id` stands straight after the section a collapsed heading hides, which runs up to the next heading of its
 * level or higher.
 */
export function afterSection(blocks: Blocks, heading: string, id: string, parents: Parents): boolean {
  const own = level(blocks, heading)
  if (!collapsedHeading(blocks, heading)) return false
  const parent = parents(heading)
  if (!parent) return false
  const siblings = children(blocks, parent)
  const [from, to] = [siblings.indexOf(heading), siblings.indexOf(id)]
  const ends = (other: string) => level(blocks, other) > 0 && level(blocks, other) <= own
  if (from < 0 || to <= from || siblings.slice(from + 1, to).some(ends)) return false
  return to + 1 === siblings.length || ends(siblings[to + 1])
}

/** The new blocks that stand in a row straight after `id`, and the new ones inside them, in reading order. */
export function newAfter(blocks: Blocks, id: string, added: Set<string>, parents: Parents): string[] {
  const parent = parents(id)
  if (!parent) return []
  const siblings = children(blocks, parent)
  // A set keeps the order they are found in, and says at no cost whether one has been.
  const found = new Set<string>()
  const walk = (one: string): void => {
    if (found.has(one)) return
    found.add(one)
    children(blocks, one).filter((child) => added.has(child)).forEach(walk)
  }
  for (let i = siblings.indexOf(id) + 1; added.has(siblings[i]); i++) walk(siblings[i])
  return [...found]
}
