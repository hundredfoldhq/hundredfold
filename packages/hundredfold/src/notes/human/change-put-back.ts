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
import { addRef, blocksOf, childList, childRefs, indexFor, parentsOf, type Blocks, type ChildRef } from "./change-tree.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type Follow = (id: UnitId) => UnitId

interface Writing {
  blocks: Blocks
  follow: Follow
  pieces: Map<string, string | Snap>
  stated: Stated
  /** By a block's id, the one that took its place in a change of kind. */
  successors: Map<string, string>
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

/** Whether `child` ends up listed twice, or inside itself. */
function astray(parents: Map<string, string[]>, child: string): boolean {
  if ((parents.get(child) as string[]).length > 1) return true
  const seen = new Set<string>()
  for (let up = parents.get(child)?.[0]; up && !seen.has(up); up = parents.get(up)?.[0]) {
    if (up === child) return true
    seen.add(up)
  }
  return false
}

/**
 * Whether putting these back would leave the tree broken: others may have moved blocks since, or it may have been
 * broken before the change.
 */
function wouldBreak(blocks: Blocks, { blocks: altered, lists }: Before): boolean {
  const parents = parentsAfter(blocks, lists)
  const back = new Set(altered.filter((block) => block.was && !block.now).map((block) => block.id))
  if ([...back].some((id) => !parents.get(id)?.length)) return true
  return lists.some(({ gone }) =>
    gone.some(({ child }) => (!blocks.has(child) && !back.has(child)) || astray(parents, child)),
  )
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

const successorOf = (successors: Writing["successors"], id: string): string => {
  const seen = new Set<string>()
  let current = id
  while (successors.has(current) && !seen.has(current)) {
    seen.add(current)
    current = successors.get(current) as string
  }
  return current
}

/**
 * Where to list `entry` again: beside what stood immediately either side of it, else where the block that took its
 * place in a change of kind stands, else by what stood further off. `mine` are the references the change made,
 * which say nothing of where anything stood.
 */
function placeAgain(refs: ChildRef[], entry: Unlisted, mine: Set<string>, successor: string): number {
  const others = refs.flatMap((ref, at) => (mine.has(unitKey(ref.ref)) ? [] : [{ child: ref.child, at }]))
  const beside = (child: string | undefined) => others.find((other) => other.child === child)
  const [before, after] = [beside(entry.prev[0]), beside(entry.next[0])]
  if (before) return before.at + 1
  if (after) return after.at
  // One person alone never gets here but for a block that stood first: what stood before one is back by now.
  const converted = entry.prev.length > 0 && successor !== entry.child
  const taken = converted && refs.find((ref) => ref.child === successor && mine.has(unitKey(ref.ref)))
  if (taken) return refs.indexOf(taken)
  const index = indexFor(others.map((other) => other.child), entry)
  return index < others.length ? others[index].at : refs.length
}

/** Lists again what the change took out, beside what stood there, and takes out the references it made. */
function relist({ parent, made, gone }: Listing, to: Writing): void {
  const list = childList(to.blocks, parent)
  if (!list) return
  const mine = new Set(made.map((one) => unitKey(to.follow(refOf(one)))))
  for (const entry of gone) {
    const index = placeAgain(childRefs(list), entry, mine, successorOf(to.successors, entry.child))
    addCopy(to.stated.copies, entry.ref, addRef(to.blocks, parent, entry.child, index))
  }
  const refs = childRefs(list)
  const stay = new Set(refs.flatMap((entry, i) => (mine.has(unitKey(entry.ref)) ? [] : [i])))
  takeOut(list as unknown as Sequence, refs.length, stay)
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
      const successors = new Map(record.replaced)
      write(before, { blocks, follow, pieces: piecesOf(record.steps), stated, successors })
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
