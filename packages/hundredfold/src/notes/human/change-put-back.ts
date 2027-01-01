/**
 * The first way to undo: where everything a change altered is still as it left it, put back exactly what was
 * there. Nothing is matched or guessed. Texts and lists are edited where they are, taking out what the change
 * put in and putting in what it took out, so that what somebody else is typing there meanwhile stays.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Altered, Attributes, Before, ChangeRecord, IdRun, Listing, Print, Prior, PriorRun } from "./change-types.js"
import type { Snap, Unlisted, UnitId } from "./change-types.js"
import { Pieces, printOf, refOf } from "./change-before.js"
import { expand, followIn } from "./change-context.js"
import { addedThings, hanging, takeAway, unframe, type Excused, type Thing } from "./change-hanging.js"
import type { Stated } from "./change-record.js"
import {
  addCopy,
  build,
  formatTexts,
  insertTexts,
  linkStretches,
  live,
  markOn,
  snapshot,
  unitKey,
  units,
  type Formatting,
  type Sequence,
} from "./change-values.js"
import {
  addRefs,
  blocksOf,
  childList,
  childRefs,
  flavourOf,
  parentsOf,
  type Blocks,
  type ChildRef,
} from "./change-tree.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type Follow = (id: UnitId) => UnitId

interface Writing {
  blocks: Blocks
  follow: Follow
  pieces: Pieces
  stated: Stated
}

const unchanged: Follow = (id) => id

/** By the copies that code said it made: one read off a text is a guess, and this way of undoing takes none. */
function statedFollow(later: readonly ChangeRecord[]): Follow {
  const copies = new Map<string, UnitId>()
  for (const record of later) if (record.stated) expand(record.copies, copies)
  return copies.size ? (id) => followIn(copies, id) : unchanged
}

const alike = (a: Attributes | undefined, b: Attributes | undefined): boolean => isDeepStrictEqual(a ?? {}, b ?? {})

/**
 * The same units, not merely the same words. Gone through a stretch at a time where nothing is called anything else
 * since, as something for each character of a long text takes too long.
 */
function sameUnits(left: IdRun[], now: IdRun[], follow: Follow): boolean {
  let at = 0
  let used = 0
  for (const [client, clock, length, attributes] of left) {
    for (let done = 0; done < length; ) {
      const other = now[at]
      if (!other || !alike(attributes, other[3])) return false
      const step = follow === unchanged ? Math.min(length - done, other[2] - used) : 1
      const [toClient, toClock] = follow([client, clock + done])
      if (toClient !== other[0] || toClock !== other[1] + used) return false
      done += step
      used += step
      if (used === other[2]) {
        at++
        used = 0
      }
    }
  }
  return at === now.length
}

function samePrint(block: Y.Map<unknown>, left: Print, follow: Follow): boolean {
  const now = printOf(snapshot(block, live) as MapSnap, left.parts)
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
  const back = new Set(altered.filter((block) => block.was && !block.now).map((block) => block.id))
  const listed = lists.flatMap(({ made, gone }) => [...made.map(([child]) => child), ...gone.map((one) => one.child)])
  // A block the change made may have been listed by others, and must then stay.
  return [...back, ...goes, ...listed].some((id) => {
    const there = back.has(id) || (blocks.has(id) && !goes.has(id))
    return there ? !placed(blocks, parents, id) : !!parents.get(id)?.length
  })
}

/** What a change added, whole blocks and things inside others. */
const addedBy = (record: ChangeRecord, { blocks }: Before): Thing[] => [
  ...addedThings(record),
  ...blocks.flatMap(({ id, was }): Thing[] => (was ? [] : [{ kind: "block", block: id, id }])),
]

/** What this way of undoing takes out by itself: a block the change made, and each part it altered. */
function goingBack({ blocks }: Before): Excused {
  const altered = new Map(blocks.map((block) => [block.id, block]))
  return ([id, ...path]) => {
    const block = altered.get(id)
    if (!block) return false
    return !block.was || !!block.now?.parts?.some((part) => part.every((key, i) => path[i] === key))
  }
}

/** Rows and columns go with whatever others have since put in them that is no reason to keep them. */
function sweep(blocks: Blocks, added: Thing[]): void {
  takeAway(
    blocks,
    added.filter((thing) => thing.kind === "line"),
  )
  unframe(
    blocks,
    added.flatMap((thing) => (thing.kind === "block" || thing.kind === "element" ? [thing.id] : [])),
  )
}

/** What a run that only says how many units held. */
function held(pieces: Pieces, [client, clock, length]: PriorRun): string | Snap[] {
  if (typeof pieces.get([client, clock]) === "string") return pieces.text(client, clock, length as number)
  return Array.from({ length: length as number }, (_, i) => pieces.get([client, clock + i]) as Snap)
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
  const lots: [number, { value: unknown; attributes: Attributes }[]][] = []
  for (let i = 0; i < want.length; ) {
    let end = i
    while (end < want.length && !kept.has(end)) end++
    if (end === i) {
      i++
      continue
    }
    lots.push([i, want.slice(i, end).map(({ id, attributes, value }) => {
      return { attributes, value: value ?? (to.pieces.get(id) as unknown) }
    })])
    for (; i < end; i++) missing.push(i)
  }
  if (seq instanceof Y.Text) insertTexts(seq, lots)
  else for (const [at, items] of lots) seq.insert(at, items.map((item) => build(item.value as Snap)))
  const fresh = [...units(seq, live)]
  for (const i of missing) addCopy(to.stated.copies, want[i].id, [fresh[i].client, fresh[i].clock])
}

/** The formatting keys on which `now` differs from `want`, with what they are to be. */
function formatting(want: Attributes, now: Attributes): Attributes {
  const keys = new Set([...Object.keys(want), ...Object.keys(now)])
  const changed = [...keys].filter((key) => !isDeepStrictEqual(markOn(want, key), markOn(now, key)))
  return Object.fromEntries(changed.map((key) => [key, markOn(want, key)]))
}

/** Formats what stayed as it was formatted, neighbours that need the same together. */
function reformat(text: Y.Text, want: Wanted[]): void {
  const changes = [...units(text, live)].map((unit, i) => formatting(want[i].attributes, unit.attributes))
  const stretches: Formatting[] = []
  for (let i = 0; i < changes.length; ) {
    let end = i + 1
    while (end < changes.length && isDeepStrictEqual(changes[end], changes[i])) end++
    if (Object.keys(changes[i]).length) stretches.push({ at: i, length: end - i, attributes: changes[i] })
    i = end
  }
  formatTexts(text, stretches)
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
    linkStretches(snap, map.get(key), (from, fresh, length) => addCopy(to.stated.copies, from, fresh, length))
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
  linkStretches(block, to.blocks.get(id), (from, fresh, length) => addCopy(to.stated.copies, from, fresh, length))
}

/** A child reference as `relist` holds it while it fills the list. */
interface Listed extends ChildRef {
  key: string
  /** The change made it, so it comes out at the end and says nothing of where anything stood. */
  mine: boolean
  /** Listed again here and not yet written: the reference it had. */
  was?: UnitId
}

/** Writes those `refs` has listed again, each stretch of neighbours in one insert (`addRefs`). */
function writeAgain(refs: Listed[], parent: string, { blocks, stated }: Writing): void {
  for (let from = 0; from < refs.length; from++) {
    if (!refs[from].was) continue
    let end = from + 1
    while (refs[end]?.was) end++
    const run = refs.slice(from, end)
    const fresh = addRefs(blocks, parent, run.map(({ child }) => child), from)
    fresh.forEach((ref, i) => addCopy(stated.copies, run[i].was!, ref))
    from = end - 1
  }
}

/**
 * The place of one that `is`, looked for outwards from `from`. What is listed again mostly stands by what was listed
 * just before it, so this keeps a long list from being gone through once for each of its entries.
 */
function near(refs: Listed[], from: number, is: (ref: Listed) => boolean): number {
  for (let step = 0; from - step >= 0 || from + step < refs.length; step++) {
    if (from - step >= 0 && from - step < refs.length && is(refs[from - step])) return from - step
    if (from + step < refs.length && is(refs[from + step])) return from + step
  }
  return -1
}

/**
 * Where to list `entry` again, by the rule both ways keep: after the nearest earlier sibling it had that is
 * there, else before the nearest later one, else first or last as it was. For one person alone the nearest earlier
 * sibling is the one that stood directly before, which has stayed or is back already, so that each lands exactly.
 * `there` holds the children of every reference that is not the change's.
 */
function placeAgain(refs: Listed[], there: Set<string>, entry: Unlisted, from: number): number {
  const at = (sibling: string): number => near(refs, from, (ref) => !ref.mine && ref.child === sibling)
  const past = (index: number): number => {
    while (index < refs.length && refs[index].mine) index++
    return index
  }
  const prev = entry.prev.find((sibling) => there.has(sibling))
  if (prev !== undefined) return past(at(prev) + 1)
  const next = entry.next.find((sibling) => there.has(sibling))
  if (next !== undefined) return at(next)
  return entry.prev.length === 0 ? past(0) : refs.length
}

/** Lists again what the change took out, and takes out the references it made. */
function relist({ parent, made, gone }: Listing, to: Writing): void {
  const list = childList(to.blocks, parent)
  if (!list) return
  const mine = new Set(made.map((one) => unitKey(to.follow(refOf(one)))))
  const listed = ({ child, ref }: ChildRef): Listed => {
    const key = unitKey(ref)
    return { child, ref, key, mine: mine.has(key) }
  }
  const refs = childRefs(list).map(listed)
  const there = new Set(refs.flatMap((ref) => (ref.mine ? [] : [ref.child])))
  const standing = new Set(refs.flatMap((ref) => (ref.mine ? [ref.key] : [])))
  let last = 0
  // Its place now, and written once all have theirs. Nothing is looked for by what its reference will be.
  const again = ({ child, ref }: Unlisted, index: number): void => {
    refs.splice(index, 0, { child, ref, key: "", mine: false, was: ref })
    there.add(child)
    last = index
  }
  // First those with a reference in their place, as a change of kind and the editor's own undo leave: they go
  // there, whatever is beside them by now.
  const rest = gone.filter((entry) => {
    const taken = entry.at ? unitKey(to.follow(entry.at)) : ""
    const at = standing.has(taken) ? near(refs, last, (ref) => ref.key === taken) : -1
    if (at >= 0) again(entry, at)
    return at < 0
  })
  for (const entry of rest) again(entry, placeAgain(refs, there, entry, last))
  writeAgain(refs, parent, to)
  const stay = new Set(refs.flatMap((entry, i) => (entry.mine ? [] : [i])))
  takeOut(list as unknown as Sequence, refs.length, stay)
}

const erased = (doc: Y.Doc, [client, clock]: UnitId): boolean => {
  const item: unknown = Y.getItem(doc.store, Y.createID(client, clock))
  return !(item instanceof Y.Item) || item.deleted
}

/**
 * Where the change had copied a unit that is now back, and a copy has gone, says that what is back stands for
 * the copy too, as the other way does. A later undo of this undo, by that way, has to know. A split, a join and
 * a change of kind in one change copy a copy, so every one is followed to the last.
 */
function handBack(record: ChangeRecord, { stated, follow }: Writing, doc: Y.Doc): void {
  // What a large act copied is not gone through where there is nothing on the other side to meet it.
  if (!record.copies.length || !stated.copies.length) return
  const own = new Map<string, UnitId>()
  expand(record.copies, own)
  const back = new Map<string, UnitId>()
  expand(stated.copies, back)
  for (const [from, fresh] of back) {
    const seen = new Set<string>()
    for (let copy = own.get(from); copy && !seen.has(unitKey(copy)); copy = own.get(unitKey(copy))) {
      seen.add(unitKey(copy))
      const now = follow(copy)
      if (erased(doc, now)) addCopy(stated.copies, now, fresh)
    }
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

export interface PutBack {
  /** Blocks this puts in place of others, as a recorder is told them: old id, new id. */
  replaced: [string, string][]
  /** Writes it all, from inside one transaction, saying in `stated` what it copied. */
  write(stated: Stated): void
}

/**
 * How to put back what `record` altered, or null if somebody has touched any of it since, if doing so would
 * break a tree that others have rearranged, or if something hangs on a thing it would take out.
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
  const added = addedBy(record, before)
  if (hanging(blocks, added, goingBack(before)).size) return null
  return {
    replaced: record.replaced.map(([old, fresh]) => [fresh, old]),
    write: (stated) => {
      const to = { blocks, follow, pieces: new Pieces(record.steps), stated }
      write(before, to)
      sweep(blocks, added)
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
