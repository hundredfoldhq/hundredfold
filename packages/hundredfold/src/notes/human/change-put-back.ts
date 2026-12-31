/**
 * The first way to undo: where everything a change altered is still as it left it, put back exactly what was
 * there. Nothing is matched or guessed. Texts and lists are edited where they are, taking out what the change
 * put in and putting in what it took out, so that what somebody else is typing there meanwhile stays.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Altered, Attributes, Before, ChangeRecord, IdRun, Listing, Print, Prior, PriorRun } from "./change-types.js"
import type { Snap, Unlisted, UnitId } from "./change-types.js"
import { piecesOf, printOf, refOf } from "./change-before.js"
import { expand, followIn } from "./change-context.js"
import type { Stated } from "./change-record.js"
import {
  addCopy,
  build,
  insertText,
  linkCopies,
  live,
  snapshot,
  unitKey,
  units,
  type Sequence,
} from "./change-values.js"
import {
  addRef,
  blocksOf,
  childList,
  childRefs,
  flavourOf,
  indexFor,
  parentsOf,
  type Blocks,
  type ChildRef,
} from "./change-tree.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type Follow = (id: UnitId) => UnitId

interface Writing {
  blocks: Blocks
  follow: Follow
  pieces: Map<string, string | Snap>
  stated: Stated
  /** The reference that took the place of one, where the change swapped one block for another there. */
  inPlace: Follow
  /** Blocks another took the place of in a change of kind, where the new one has not been moved. */
  swapped: Set<string>
}

/** By the copies that code said it made: one read off a text is a guess, and this way of undoing takes none. */
function statedFollow(later: readonly ChangeRecord[]): Follow {
  const copies = new Map<string, UnitId>()
  for (const record of later) if (record.stated) expand(record.copies, copies)
  return (id) => followIn(copies, id)
}

const unitsOf = (runs: IdRun[]): { id: UnitId; attributes: Attributes }[] =>
  runs.flatMap(([client, clock, length, attributes]) =>
    Array.from({ length }, (_, i) => ({ id: [client, clock + i] as UnitId, attributes: attributes ?? {} })),
  )

/** The same units, not merely the same words. */
function sameUnits(left: IdRun[], now: IdRun[], follow: Follow): boolean {
  const [a, b] = [unitsOf(left), unitsOf(now)]
  if (a.length !== b.length) return false
  return a.every((unit, i) => {
    return unitKey(follow(unit.id)) === unitKey(b[i].id) && isDeepStrictEqual(unit.attributes, b[i].attributes)
  })
}

function samePrint(block: Y.Map<unknown>, left: Print, follow: Follow): boolean {
  const now = printOf(snapshot(block, live) as MapSnap)
  if (now.rest !== left.rest || now.sequences.length !== left.sequences.length) return false
  return left.sequences.every(([path, runs], i) => {
    return isDeepStrictEqual(path, now.sequences[i][0]) && sameUnits(runs, now.sequences[i][1], follow)
  })
}

const asLeft = (blocks: Blocks, { id, now }: Altered, follow: Follow): boolean => {
  const block = blocks.get(id)
  // A block the change removed must still be gone.
  if (!now) return !block
  return !!block && samePrint(block, now, follow)
}

/** Whether every reference the change made in a list is still there, and nothing else in a block it made. */
function listedAsLeft(blocks: Blocks, list: Listing, altered: Map<string, Altered>, follow: Follow): boolean {
  const block = altered.get(list.parent)
  if (block && !block.now) return true
  if (!blocks.has(list.parent)) return false
  const children = childList(blocks, list.parent)
  const there = new Set(children ? childRefs(children).map(({ child, ref }) => `${child} ${unitKey(ref)}`) : [])
  if (block && !block.was && there.size !== list.made.length) return false
  return list.made.every((made) => there.has(`${made[0]} ${unitKey(follow(refOf(made)))}`))
}

/** By child, who would list it afterwards. */
function parentsAfter(blocks: Blocks, lists: Listing[]): Map<string, string[]> {
  const parents = parentsOf(blocks)
  for (const { parent, made } of lists) {
    for (const [child] of made) {
      const above = parents.get(child) ?? []
      above.splice(above.indexOf(parent), 1)
    }
  }
  for (const { parent, gone } of lists) {
    for (const { child } of gone) parents.set(child, [...(parents.get(child) ?? []), parent])
  }
  return parents
}

/** Whether `child` would then be listed once, and so on up to the page. */
function placed(blocks: Blocks, parents: Map<string, string[]>, child: string): boolean {
  let up = child
  const seen = new Set<string>()
  while (parents.get(up)?.length === 1 && !seen.has(up)) {
    seen.add(up)
    up = (parents.get(up) as string[])[0]
  }
  return !parents.get(up)?.length && flavourOf(blocks.get(up)) === "affine:page"
}

/**
 * Whether putting these back would leave the tree broken: others may have moved blocks since, or it may have been
 * broken before the change.
 */
function wouldBreak(blocks: Blocks, { blocks: altered, lists }: Before): boolean {
  const parents = parentsAfter(blocks, lists)
  const goes = new Set(altered.filter((block) => !block.was).map((block) => block.id))
  const back = altered.filter((block) => block.was && !block.now).map((block) => block.id)
  const listed = lists.flatMap(({ made, gone }) => [...made.map(([child]) => child), ...gone.map((one) => one.child)])
  // A block the change made may have been listed by others, and must then stay.
  return [...back, ...goes, ...listed].some((id) => {
    const there = back.includes(id) || (blocks.has(id) && !goes.has(id))
    return there ? !placed(blocks, parents, id) : !!parents.get(id)?.length
  })
}

/** What a run that only says how many units held. */
function held(pieces: Writing["pieces"], [client, clock, length]: PriorRun): string | Snap[] {
  const values = Array.from({ length: length as number }, (_, i) => pieces.get(unitKey([client, clock + i])))
  return typeof values[0] === "string" ? values.join("") : (values as Snap[])
}

/** `prior` with everything in it, to build from. */
function whole(prior: Prior, pieces: Writing["pieces"]): Snap {
  if (prior.kind === "json") return prior
  if (prior.kind === "map") {
    const entries = prior.entries.flatMap(([key, value]): [string, Snap][] => {
      return value ? [[key, whole(value, pieces)]] : []
    })
    return { kind: "map", entries }
  }
  const runs = prior.runs.map((run) => {
    const items = typeof run[2] === "number" ? held(pieces, run) : run[2]
    return [run[0], run[1], items, run[3]] as Extract<Snap, { kind: "text" }>["runs"][number]
  })
  return { kind: prior.kind, runs }
}

interface Wanted {
  id: UnitId
  attributes: Attributes
  /** What it held, where the run says. */
  value?: unknown
}

const wantedOf = (runs: PriorRun[]): Wanted[] =>
  runs.flatMap(([client, clock, items, attributes]) =>
    Array.from({ length: typeof items === "number" ? items : items.length }, (_, i) => ({
      id: [client, clock + i] as UnitId,
      attributes: attributes ?? {},
      value: typeof items === "number" ? undefined : items[i],
    })),
  )

/** By place in `want`, the place in `seq` of each unit that is still there. */
function stillThere(seq: Sequence, want: Wanted[], follow: Follow): { kept: Map<number, number>; length: number } {
  const at = new Map([...units(seq, live)].map((unit, j) => [unitKey([unit.client, unit.clock]), j]))
  const kept = new Map<number, number>()
  let last = -1
  want.forEach(({ id }, i) => {
    const j = at.get(unitKey(follow(id)))
    if (j === undefined || j <= last) return
    kept.set(i, j)
    last = j
  })
  return { kept, length: at.size }
}

/** Takes out every unit but those at `stay`, a run at a time, last first. */
function takeOut(seq: Sequence, length: number, stay: Set<number>): void {
  for (let end = length; end > 0; ) {
    let start = end
    while (start > 0 && !stay.has(start - 1)) start--
    if (start < end) seq.delete(start, end - start)
    end = start - 1
  }
}

/** Puts in what of `want` is missing, so that each unit ends at its own place in it. */
function putIn(seq: Sequence, want: Wanted[], kept: Map<number, number>, to: Writing): void {
  const missing: number[] = []
  for (let i = 0; i < want.length; ) {
    let end = i
    while (end < want.length && !kept.has(end)) end++
    if (end === i) {
      i++
      continue
    }
    const items = want.slice(i, end).map(({ id, attributes, value }) => {
      return { attributes, value: value ?? (to.pieces.get(unitKey(id)) as unknown) }
    })
    if (seq instanceof Y.Text) insertText(seq, i, items)
    else seq.insert(i, items.map((item) => build(item.value as Snap)))
    for (; i < end; i++) missing.push(i)
  }
  const fresh = [...units(seq, live)]
  for (const i of missing) addCopy(to.stated.copies, want[i].id, [fresh[i].client, fresh[i].clock])
}

/** The formatting keys on which `now` differs from `want`, with what they are to be. */
function formatting(want: Attributes, now: Attributes): Attributes {
  const keys = new Set([...Object.keys(want), ...Object.keys(now)])
  const changed = [...keys].filter((key) => !isDeepStrictEqual(want[key] ?? null, now[key] ?? null))
  return Object.fromEntries(changed.map((key) => [key, want[key] ?? null]))
}

/** Formats what stayed as it was formatted, neighbours that need the same together. */
function reformat(text: Y.Text, want: Wanted[]): void {
  const changes = [...units(text, live)].map((unit, i) => formatting(want[i].attributes, unit.attributes))
  for (let i = 0; i < changes.length; ) {
    let end = i + 1
    while (end < changes.length && isDeepStrictEqual(changes[end], changes[i])) end++
    if (Object.keys(changes[i]).length) text.format(i, end - i, changes[i])
    i = end
  }
}

function putUnits(seq: Sequence, runs: PriorRun[], to: Writing): void {
  const want = wantedOf(runs)
  const { kept, length } = stillThere(seq, want, to.follow)
  takeOut(seq, length, new Set(kept.values()))
  putIn(seq, want, kept, to)
  if (seq instanceof Y.Text) reformat(seq, want)
}

/** Whether `prior` can be written into what is there, without putting anything new in its place. */
const fits = (now: unknown, prior: Prior): boolean =>
  (prior.kind === "text" && now instanceof Y.Text) ||
  (prior.kind === "list" && now instanceof Y.Array) ||
  (prior.kind === "map" && now instanceof Y.Map)

function put(map: Y.Map<unknown>, key: string, prior: Prior | null, to: Writing): void {
  if (!prior) return void map.delete(key)
  const now = map.get(key)
  if (!fits(now, prior)) {
    const snap = whole(prior, to.pieces)
    map.set(key, build(snap))
    linkCopies(snap, map.get(key), (from, fresh) => addCopy(to.stated.copies, from, fresh))
    return
  }
  if (prior.kind === "map") {
    for (const [name, value] of prior.entries) put(now as Y.Map<unknown>, name, value, to)
  } else if (prior.kind !== "json") putUnits(now as Sequence, prior.runs, to)
}

/** A block the change removed, back with no children: its list is filled with the others. */
function recreate({ id, was }: Altered, to: Writing): void {
  const snap = whole(was as Prior, to.pieces) as MapSnap
  const entries: MapSnap["entries"] = [...snap.entries, ["sys:children", { kind: "list", runs: [] }]]
  const block: MapSnap = { kind: "map", entries }
  to.blocks.set(id, build(block) as Y.Map<unknown>)
  linkCopies(block, to.blocks.get(id), (from, fresh) => addCopy(to.stated.copies, from, fresh))
}

/**
 * Where to list `entry` again, by the rule both ways keep: after the nearest earlier sibling it had that is
 * there, else before the nearest later one, else first or last as it was. `mine` are the references the change
 * made, which say nothing of where anything stood.
 */
function placeAgain(refs: ChildRef[], entry: Unlisted, mine: Set<string>): number {
  const others = refs.flatMap((ref, at) => (mine.has(unitKey(ref.ref)) ? [] : [{ child: ref.child, at }]))
  const index = indexFor(others.map((other) => other.child), entry)
  return index < others.length ? others[index].at : refs.length
}

/** Lists again what the change took out, and takes out the references it made. */
function relist({ parent, made, gone }: Listing, to: Writing): void {
  const list = childList(to.blocks, parent)
  if (!list) return
  const mine = new Set(made.map((one) => unitKey(to.follow(refOf(one)))))
  const again = (entry: Unlisted, index: number): void => {
    addCopy(to.stated.copies, entry.ref, addRef(to.blocks, parent, entry.child, index))
  }
  // First those whose replacement in a change of kind stands where they did: they go there, whatever is beside.
  const rest = gone.filter((entry) => {
    const taken = to.swapped.has(entry.child) ? unitKey(to.inPlace(entry.ref)) : ""
    const at = mine.has(taken) ? childRefs(list).findIndex((ref) => unitKey(ref.ref) === taken) : -1
    if (at >= 0) again(entry, at)
    return at < 0
  })
  for (const entry of rest) again(entry, placeAgain(childRefs(list), entry, mine))
  const refs = childRefs(list)
  const stay = new Set(refs.flatMap((entry, i) => (mine.has(unitKey(entry.ref)) ? [] : [i])))
  takeOut(list as unknown as Sequence, refs.length, stay)
}

const gone = (doc: Y.Doc, [client, clock]: UnitId): boolean => {
  const item: unknown = Y.getItem(doc.store, Y.createID(client, clock))
  return !(item instanceof Y.Item) || item.deleted
}

/**
 * Where the change had copied a unit that is now back, and the copy has gone, says that what is back stands for
 * the copy too, as the other way does. A later undo of this undo, by that way, has to know.
 */
function handBack(record: ChangeRecord, { stated, follow }: Writing, doc: Y.Doc): void {
  const back = new Map<string, UnitId>()
  expand(stated.copies, back)
  const own = new Map<string, UnitId>()
  expand(record.copies, own)
  for (const [from, copy] of own) {
    const fresh = back.get(from)
    const now = follow(copy)
    if (fresh && gone(doc, now)) addCopy(stated.copies, now, fresh)
  }
}

/** Writes what a block still there held before. */
function revert({ id, was, now }: Altered, to: Writing): void {
  if (!was || !now) return
  for (const [key, value] of was.entries) put(to.blocks.get(id) as Y.Map<unknown>, key, value, to)
}

function write({ blocks, lists }: Before, to: Writing): void {
  for (const block of blocks) if (block.was && !block.now) recreate(block, to)
  for (const block of blocks) revert(block, to)
  for (const list of lists) relist(list, to)
  for (const { id, was } of blocks) if (!was) to.blocks.delete(id)
}

/** By the id each had first. */
function swappedInPlace({ replaced, steps }: ChangeRecord): Set<string> {
  const moved = new Set(steps.flatMap((step) => step.moves.map((move) => move.id)))
  const successors = new Map(replaced)
  const stayed = (first: string): boolean => {
    const seen = new Set<string>()
    for (let id: string | undefined = first; id && !seen.has(id); id = successors.get(id)) {
      if (moved.has(id)) return false
      seen.add(id)
    }
    return true
  }
  return new Set([...successors.keys()].filter(stayed))
}

export interface PutBack {
  /** Blocks this puts in place of others, as a recorder is told them: old id, new id. */
  replaced: [string, string][]
  /** Writes it all, from inside one transaction, saying in `stated` what it copied. */
  write(stated: Stated): void
}

/**
 * How to put back what `record` altered, or null if somebody has touched any of it since, or if doing so would
 * break a tree that others have rearranged.
 */
export function planPutBack(doc: Y.Doc, record: ChangeRecord, later: readonly ChangeRecord[]): PutBack | null {
  const { before } = record
  if (!before) return null
  const blocks = blocksOf(doc)
  const follow = statedFollow(later)
  const altered = new Map(before.blocks.map((block) => [block.id, block]))
  if (!before.blocks.every((block) => asLeft(blocks, block, follow))) return null
  if (!before.lists.every((list) => listedAsLeft(blocks, list, altered, follow))) return null
  if (wouldBreak(blocks, before)) return null
  return {
    replaced: record.replaced.map(([old, fresh]) => [fresh, old]),
    write: (stated) => {
      const own = new Map<string, UnitId>()
      expand(record.copies, own)
      const inPlace: Follow = (ref) => follow(followIn(own, ref))
      const to = { blocks, follow, pieces: piecesOf(record.steps), stated, inPlace, swapped: swappedInPlace(record) }
      write(before, to)
      handBack(record, to, doc)
    },
  }
}

/** A repair may have listed anew what an undo had just listed: the undo's record is to know the new reference. */
export function relisted(before: Before | undefined, copies: ChangeRecord["copies"]): void {
  const fresh = new Map<string, UnitId>()
  expand(copies, fresh)
  for (const { made } of before?.lists ?? []) {
    for (const one of made) [one[1], one[2]] = followIn(fresh, refOf(one))
  }
}
