/**
 * Keeps what a change found in each block it touched, and notices whether somebody else has written there
 * since. The first of the two ways to undo, in `change-put-back.ts`, is given nothing else.
 */
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Altered, Before, IdRun, Listing, Print, Prior, PriorRun, Run, Snap, Step } from "./change-types.js"
import type { Unlisted, UnitId } from "./change-types.js"
import {
  append,
  eachSpan,
  entry,
  itemValue,
  live,
  snapshot,
  unitKey,
  visibleBefore,
  type Visible,
} from "./change-values.js"
import { isBlocks } from "./change-diff.js"
import { IdRanges, type Range } from "./id-ranges.js"
import { ChildList, listOn } from "./change-list.js"
import { blocksOf, SIBLINGS, type Blocks, type ChildRef } from "./change-tree.js"

type MapSnap = Extract<Snap, { kind: "map" }>
type SequenceSnap = Extract<Snap, { kind: "text" | "list" }>

/** What a transaction wrote in a block: where in its content, and whether in its list of children. */
interface Touch {
  /** The keys that lead to each thing written, as far as the first sequence. None of them for the whole block. */
  content: string[][]
  list: boolean
}

const CHILDREN = "sys:children"

/** By block, places in its content, each once however often it is written: typing writes one over and over. */
type Places = Map<string, Map<string, string[]>>

function note(places: Places, id: string, paths: string[][]): void {
  const held = places.get(id) ?? new Map<string, string[]>()
  for (const path of paths) held.set(JSON.stringify(path), path)
  places.set(id, held)
}

const placesIn = (places: Places, id: string): string[][] => [...(places.get(id)?.values() ?? [])]

/** Places in a block's content by the keys that lead to each, so that one is asked of without going through all. */
interface Written {
  /** One of the places ends here, and so holds all that is under it. */
  whole: boolean
  under: Map<string, Written>
}

function writtenAt(paths: string[][]): Written {
  const top: Written = { whole: false, under: new Map() }
  for (const path of paths) {
    let at = top
    for (const key of path) {
      let next = at.under.get(key)
      if (!next) at.under.set(key, (next = { whole: false, under: new Map() }))
      at = next
    }
    at.whole = true
  }
  return top
}

/** What there is of the places at and under `key`, if any of them holds it or is in it. */
const under = (written: Written, key: string): Written | undefined => (written.whole ? written : written.under.get(key))

/** Whether one of the places holds `path`, or `path` holds one of them. */
function meets(written: Written, path: string[]): boolean {
  const at = path.reduce<Written | undefined>((from, key) => from && under(from, key), written)
  return !!at && (at.whole || at.under.size > 0)
}

/** The block that `type` is in, and what was written there. */
function holder(blocks: Blocks, type: Y.AbstractType<unknown>, keys: Set<string | null>): [string, Touch] | null {
  let current = type
  let path: string[] = []
  // Inside a list or a text, what is written is written in that.
  let inside = keys.has(null)
  while (current._item && current._item.parent !== (blocks as unknown)) {
    const key = current._item.parentSub
    if (key === null) {
      path = []
      inside = true
    } else path.unshift(key)
    current = current._item.parent as Y.AbstractType<unknown>
  }
  const id = current._item?.parentSub
  if (!id) return null
  const written = inside ? [path] : [...(keys as Set<string>)].map((key) => [...path, key])
  const content = written.filter((at) => at[0] !== CHILDREN)
  return [id, { content, list: content.length < written.length }]
}

/** Read as the transaction closes, before Yjs drops what it deleted. */
function touchedBy(tr: Y.Transaction): Map<string, Touch> {
  const blocks = blocksOf(tr.doc)
  const touched = new Map<string, Touch>()
  const add = (id: string, { content, list }: Touch): void => {
    const was = touched.get(id)
    if (!was) return void touched.set(id, { content, list })
    append(was.content, content)
    was.list ||= list
  }
  for (const [type, keys] of tr.changed as Map<Y.AbstractType<unknown>, Set<string | null>>) {
    if (isBlocks(blocks, type)) {
      for (const id of keys) add(id as string, { content: [[]], list: true })
      continue
    }
    const found = holder(blocks, type, keys)
    if (found) add(...found)
  }
  return touched
}

/** A block as it was: what it holds, and the list of its children. */
interface Found {
  content: MapSnap
  children: ChildList
}

/** The list of the block `id` as it was before `tr`, if it had one. */
function listBefore(tr: Y.Transaction, id: string, was: Visible): ChildList {
  const block = entry(blocksOf(tr.doc) as Y.Map<unknown>, id, was, tr)
  const item = block && entry(itemValue(block) as Y.Map<unknown>, CHILDREN, was, tr)
  const list = item && itemValue(item)
  return listOn(tr, list instanceof Y.Array ? (list as Y.Array<unknown>) : null, "was")
}

/** The content of a block, which is all of it but the list of its children. */
const blockContent = (block: unknown, visible: Visible): MapSnap => snapshot(block, visible, CHILDREN) as MapSnap

/** A block as it was before `tr`, or null if it was not there. */
function blockBefore(tr: Y.Transaction, id: string, was: Visible): Found | null {
  const item = entry(blocksOf(tr.doc) as Y.Map<unknown>, id, was, tr)
  return item ? { content: blockContent(itemValue(item), was), children: listBefore(tr, id, was) } : null
}

function listNow(blocks: Blocks, id: string): ChildList {
  const list = blocks.get(id)?.get(CHILDREN)
  return ChildList.read(list instanceof Y.Array ? (list as Y.Array<unknown>) : null, live)
}

/** The list of the block `id` as `tr` left it. */
function listAfter(tr: Y.Transaction, id: string): ChildList {
  const list = blocksOf(tr.doc).get(id)?.get(CHILDREN)
  return listOn(tr, list instanceof Y.Array ? (list as Y.Array<unknown>) : null, "is")
}


/** A block's content, which is all of it but the list of its children. */
export const contentOf = (snap: MapSnap): MapSnap => ({
  kind: "map",
  entries: snap.entries.filter(([key]) => key !== CHILDREN),
})

/** A text or list by what is in it, without what each unit holds. */
function idRuns(snap: SequenceSnap): IdRun[] {
  return snap.runs.map(([client, clock, items, attributes]) =>
    attributes ? [client, clock, items.length, attributes] : [client, clock, items.length],
  )
}

/** Splits `snap` into its sequences and the rest of it, which is to be hashed. */
function split(snap: Snap, path: string[], sequences: Print["sequences"]): unknown {
  if (snap.kind === "json") return ["json", snap.value]
  if (snap.kind !== "map") {
    sequences.push([path, idRuns(snap)])
    return [snap.kind]
  }
  const byKey = [...snap.entries].sort(([a], [b]) => (a < b ? -1 : 1))
  return ["map", byKey.map(([key, value]) => [key, split(value, [...path, key], sequences)])]
}

/** The value at a path in a block. A canvas, a table and a database hold thousands, so each map is indexed once. */
function valuesIn(snap: MapSnap): (path: string[]) => Snap | undefined {
  const maps = new Map<MapSnap, Map<string, Snap>>()
  const held = (map: MapSnap): Map<string, Snap> => {
    let entries = maps.get(map)
    if (!entries) maps.set(map, (entries = new Map(map.entries)))
    return entries
  }
  return (path) =>
    path.reduce<Snap | undefined>((at, key) => (at?.kind === "map" ? held(at).get(key) : undefined), snap)
}

/** `parts` are the places to look at, and left out, everything. */
export function printOf(snap: MapSnap, parts?: string[][]): Print {
  const sequences: Print["sequences"] = []
  const content = contentOf(snap)
  const valueAt = valuesIn(content)
  const at = (path: string[]): unknown => {
    const value = valueAt(path)
    if (value) return [path, split(value, path, sequences)]
    // Not there is one thing, and what would hold it being gone too is another: nothing can be put back in that.
    return [path, valueAt(path.slice(0, -1)) ? null : "no holder"]
  }
  const rest = JSON.stringify(parts ? parts.map(at) : split(content, [], sequences))
  return { rest: createHash("sha1").update(rest).digest("base64"), sequences, ...(parts && { parts }) }
}

/** A list or text of maps or texts, whose insides an id does not fix. */
const nests = (snap: Snap): boolean => {
  if (snap.kind === "json") return false
  if (snap.kind === "map") return snap.entries.some(([, value]) => nests(value))
  return snap.runs.some(([, , items]) => typeof items !== "string" && items.some((item) => item.kind !== "json"))
}

function holdsNested(block: MapSnap, parts: string[][]): boolean {
  const valueAt = valuesIn(block)
  return parts.some((part) => {
    const value = valueAt(part)
    return !!value && nests(value)
  })
}

/** Hands `each` the sequences of all that the steps of a record took out, replaced or removed. */
function takenBy(steps: Step[], each: (runs: Run[]) => void): void {
  const take = (snap: Snap): void => {
    if (snap.kind === "map") return snap.entries.forEach(([, value]) => take(value))
    if (snap.kind !== "json") each(snap.runs)
  }
  for (const step of steps) {
    for (const { runs } of step.cuts) each(runs)
    for (const { snap } of step.removed) take(snap)
    for (const { before } of step.values) if (before) take(before)
  }
}

/** Characters by client, in the runs they are in: something for each would take longer than putting them back. */
type Texts = Map<number, [clock: number, text: string][]>

/** In clock order, and each character once: what has an id is the same wherever it was read. */
function ordered(runs: [clock: number, text: string][]): [clock: number, text: string][] {
  const out: [clock: number, text: string][] = []
  let end = 0
  for (const [clock, text] of runs.sort(([a], [b]) => a - b)) {
    const from = Math.max(clock, end)
    if (from >= clock + text.length) continue
    out.push([from, text.slice(from - clock)])
    end = clock + text.length
  }
  return out
}

/** What the steps of a record took out, by id. */
export class Pieces {
  private readonly texts: Texts = new Map()
  /** Whatever a sequence holds besides characters. */
  private readonly others = new Map<string, Snap>()

  constructor(steps: Step[]) {
    takenBy(steps, (runs) => {
      for (const [client, clock, items] of runs) this.add(client, clock, items)
    })
    for (const [client, runs] of this.texts) this.texts.set(client, ordered(runs))
  }

  private add(client: number, clock: number, items: string | Snap[]): void {
    if (typeof items !== "string") {
      items.forEach((item, i) => this.others.set(unitKey([client, clock + i]), item))
      return
    }
    const runs = this.texts.get(client)
    if (runs) runs.push([clock, items])
    else this.texts.set(client, [[clock, items]])
  }

  get(id: UnitId): string | Snap | undefined {
    return this.others.get(unitKey(id)) ?? (this.text(id[0], id[1], 1) || undefined)
  }

  /** The `length` characters from `clock` on, as far as they are held. */
  text(client: number, clock: number, length: number): string {
    const runs = this.texts.get(client) ?? []
    let low = 0
    for (let high = runs.length; low < high; ) {
      const middle = (low + high) >> 1
      if (runs[middle][0] <= clock) low = middle + 1
      else high = middle
    }
    let text = ""
    for (let i = Math.max(low - 1, 0); i < runs.length && runs[i][0] < clock + length; i++) {
      const [start, run] = runs[i]
      text += run.slice(Math.max(clock - start, 0), clock + length - start)
    }
    return text
  }
}

/** The ids of what `Pieces` would hold, as stretches: all that a record being made asks of them. */
function heldBy(steps: Step[]): IdRanges {
  const held = new IdRanges()
  takenBy(steps, (runs) => {
    for (const [client, clock, items] of runs) held.add([client, clock], items.length)
  })
  return held
}

/** The stretches of the `length` ids from `id` on that are in either of the two, in order. */
function inEither(id: UnitId, length: number, a: IdRanges, b: IdRanges): Range[] {
  const found = [...a.within(id, length), ...b.within(id, length)].sort((one, other) => one[0] - other[0])
  const merged: Range[] = []
  for (const [from, to] of found) {
    const last = merged.at(-1)
    if (last && from <= last[1]) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

/** `was`, saying only how many units where they are among those that can be had from elsewhere. */
function priorRuns(was: SequenceSnap, there: IdRanges, taken: IdRanges): PriorRun[] {
  const runs: PriorRun[] = []
  for (const [client, clock, items, attributes] of was.runs) {
    const add = (from: number, part: number | string | Snap[]): void => {
      runs.push(attributes ? [client, clock + from, part, attributes] : [client, clock + from, part])
    }
    let at = 0
    for (const [start, end] of inEither([client, clock], items.length, there, taken)) {
      const from = start - clock
      if (from > at) add(at, items.slice(at, from) as string | Snap[])
      at = end - clock
      add(from, at - from)
    }
    if (at < items.length) add(at, items.slice(at) as string | Snap[])
  }
  return runs
}

/** What is to be put back where `was` has become `now`. */
function priorOf(was: Snap, now: Snap | undefined, taken: IdRanges): Prior {
  if (was.kind === "json") return was
  if (was.kind === "map") {
    const { entries } = priorEntries(was, now?.kind === "map" ? now : null, taken)
    return { kind: "map", entries }
  }
  const there = new IdRanges()
  if (now?.kind === was.kind) eachSpan(now, (id, length) => there.add(id, length))
  return { kind: was.kind, runs: priorRuns(was, there, taken) }
}

interface Priors {
  entries: [string, Prior | null][]
  /** The places the entries lead to. */
  parts: string[][]
}

/** One key that differs, and with `wrote` given, only as far as the change wrote in it. */
function priorEntry(
  [a, b]: [Snap | undefined, Snap | undefined],
  path: string[],
  pieces: IdRanges,
  wrote?: Written,
): { prior: Prior | null; parts: string[][] } | null {
  if (wrote && a?.kind === "map" && b?.kind === "map") {
    const { entries, parts } = priorEntries(a, b, pieces, wrote, path)
    return entries.length ? { prior: { kind: "map", entries }, parts } : null
  }
  return { prior: a ? priorOf(a, b, pieces) : null, parts: [path] }
}

/**
 * The keys that differ between the two, each as `was` had it. `wrote` leaves out what the change did not write,
 * which somebody else did.
 */
function priorEntries(
  was: MapSnap,
  now: MapSnap | null,
  pieces: IdRanges,
  wrote?: Written,
  at: string[] = [],
): Priors {
  const out: Priors = { entries: [], parts: [] }
  // By name: a table's block holds a key for each cell, and looking each one up in turn would take their square.
  const [old, fresh] = [new Map(was.entries), new Map(now?.entries)]
  for (const key of new Set([...old.keys(), ...fresh.keys()])) {
    const sides: [Snap | undefined, Snap | undefined] = [old.get(key), fresh.get(key)]
    const path = [...at, key]
    const inside = wrote && under(wrote, key)
    if ((now && isDeepStrictEqual(...sides)) || (wrote && !inside)) continue
    const found = priorEntry(sides, path, pieces, inside)
    if (!found) continue
    out.entries.push([key, found.prior])
    append(out.parts, found.parts)
  }
  return out
}

/** What to keep of a block whose content the change altered, or null if all that differs is somebody else's. */
function alteredBlock(
  id: string,
  was: MapSnap | null,
  now: MapSnap | null,
  pieces: IdRanges,
  wrote: string[][],
): { block: Altered; parts: string[][] } | null {
  if (!was) return { block: { id, now: printOf(now as MapSnap) }, parts: [[]] }
  const { entries, parts } = priorEntries(contentOf(was), now && contentOf(now), pieces, now ? writtenAt(wrote) : undefined)
  const prior = { kind: "map" as const, entries }
  if (!now) return { block: { id, was: prior }, parts: [[]] }
  return entries.length ? { block: { id, was: prior, now: printOf(now, parts) }, parts } : null
}

/** Which of `values` make its longest rising run, by index. */
function rising(values: number[]): Set<number> {
  const tails: number[] = []
  const back: number[] = []
  values.forEach((value, i) => {
    let low = 0
    for (let high = tails.length; low < high; ) {
      const middle = (low + high) >> 1
      if (values[tails[middle]] < value) low = middle + 1
      else high = middle
    }
    back[i] = low ? tails[low - 1] : -1
    tails[low] = i
  })
  const run = new Set<number>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = back[i]) run.add(i)
  return run
}

/** The block a block was swapped for, and that one in turn, or itself. */
function successorsOf(replaced: [string, string][]): (child: string) => string {
  const next = new Map(replaced)
  return (child) => {
    const seen = new Set<string>()
    let id = child
    while (next.has(id) && !seen.has(id)) {
      seen.add(id)
      id = next.get(id) as string
    }
    return id
  }
}

/**
 * For entries of `before` taken out, the reference in `now` that stands where each did. `listed` are the
 * references the change made, and `as` answers with the block a child is listed as if it was never gone: the one
 * that took its place in a change of kind, or itself if the editor's own undo put it back. One stands there if it
 * is listed between the same entries that stayed, and in the same order as the others that do. A block the change
 * moved is not one of these, wherever it ends.
 */
function standing(
  before: ChildRef[],
  now: ChildRef[],
  listed: ChildRef[],
  as: (child: string) => string | null,
): Map<string, UnitId> {
  const made = new Set(listed.map(({ ref }) => unitKey(ref)))
  const there = new Set(now.map(({ ref }) => unitKey(ref)))
  const had = new Set(before.map(({ ref }) => unitKey(ref)))
  // Where each new listing is, and after how many entries that stayed.
  const partners = new Map<string, { at: number; past: number; ref: UnitId }>()
  let past = 0
  now.forEach(({ child, ref }, at) => {
    if (had.has(unitKey(ref))) past++
    else if (made.has(unitKey(ref))) partners.set(child, { at, past, ref })
  })
  past = 0
  const pairs: { key: string; at: number; ref: UnitId }[] = []
  for (const { child, ref } of before) {
    if (there.has(unitKey(ref))) past++
    const partner = !there.has(unitKey(ref)) && partners.get(as(child) ?? "")
    if (partner && partner.past === past) pairs.push({ key: unitKey(ref), at: partner.at, ref: partner.ref })
  }
  const run = rising(pairs.map((pair) => pair.at))
  return new Map(pairs.flatMap(({ key, ref }, i) => (run.has(i) ? [[key, ref] as const] : [])))
}

/** How many later siblings an unlisted child remembers, which matter only where no earlier one is left. */
const LATER = 8

type ListedAs = Parameters<typeof standing>[3]

/** Watches the document from the first transaction of a change until it is stopped. */
export class BeforeWatch {
  private doc?: Y.Doc
  /** Each block the change has touched, as it was before the change first did. */
  private readonly first = new Map<string, Found | null>()
  /** By id, the references the change has made, and where. */
  private readonly made = new Map<string, { parent: string; child: string }>()
  private readonly unlisted = new Set<string>()
  /** By touched block, where in its content the change has written, and where somebody else has since. */
  private readonly wrote: Places = new Map()
  private readonly theirs: Places = new Map()
  private readonly mine = new WeakSet<Y.Transaction>()
  /** Those this has been told of, and those that wrote before the change began. */
  private readonly heard = new WeakSet<Y.Transaction>()
  /** The last transaction seen, which the next one shows to have been somebody else's if nobody claimed it. */
  private pending?: { tr: Y.Transaction; touched: Map<string, Touch> }
  private lost = false

  private readonly listen = (tr: Y.Transaction): void => {
    this.settle()
    this.heard.add(tr)
    this.pending = { tr, touched: touchedBy(tr) }
  }

  /** One transaction of the change. */
  add(tr: Y.Transaction): void {
    this.mine.add(tr)
    if (!this.doc) {
      this.doc = tr.doc
      // Those queued ahead of it wrote before it did.
      const queued = tr.doc._transactionCleanups
      for (const earlier of queued.slice(0, Math.max(queued.indexOf(tr), 0))) this.heard.add(earlier)
      // Before any observer or `afterTransaction` listener, so that one that closes the change is not ahead.
      tr.doc.on("beforeObserverCalls", this.listen)
    }
    this.heard.add(tr)
    // A note loaded afresh in the middle of a change may have been written to unseen.
    if (tr.doc !== this.doc) this.lost = true
    this.settle()
    const was = visibleBefore(tr)
    for (const [id, touch] of touchedBy(tr)) {
      if (!this.first.has(id)) this.first.set(id, blockBefore(tr, id, was))
      note(this.wrote, id, touch.content)
      if (touch.list) this.relisted(tr, id, was)
    }
  }

  private relisted(tr: Y.Transaction, parent: string, was: Visible): void {
    const before = listBefore(tr, parent, was)
    const now = listAfter(tr, parent)
    const [start, end] = ChildList.alike(before, now)
    const had = before.ids(start, before.length - end)
    const has = now.ids(start, now.length - end)
    for (const { child, ref } of now.slice(start, now.length - end)) {
      if (!had.has(ref)) this.made.set(unitKey(ref), { parent, child })
    }
    for (const { ref } of before.slice(start, before.length - end)) {
      if (!has.has(ref)) this.unlisted.add(unitKey(ref))
    }
  }

  /** Where `tr` wrote in blocks the change has touched, if it is not the change's. */
  private writtenBy({ tr, touched }: { tr: Y.Transaction; touched: Map<string, Touch> }): [string, string[][]][] {
    if (this.mine.has(tr)) return []
    return [...touched].flatMap(([id, { content }]): [string, string[][]][] => {
      return content.length && this.first.has(id) ? [[id, content]] : []
    })
  }

  private settle(): void {
    const { pending } = this
    this.pending = undefined
    if (!pending) return
    for (const [id, paths] of this.writtenBy(pending)) note(this.theirs, id, paths)
  }

  /**
   * By touched block, where somebody else has written by now. That takes in an edit still open or not yet told
   * of, and leaves it unjudged: it may yet be handed over as the change's own.
   */
  private writtenOver(doc: Y.Doc): Places {
    const untold = doc._transactionCleanups.filter((tr) => !this.heard.has(tr))
    const unjudged = untold.map((tr) => ({ tr, touched: touchedBy(tr) }))
    if (this.pending) unjudged.push(this.pending)
    const over: Places = new Map([...this.theirs].map(([id, paths]) => [id, new Map(paths)]))
    for (const [id, paths] of unjudged.flatMap((one) => this.writtenBy(one))) note(over, id, paths)
    return over
  }

  stop(): void {
    this.doc?.off("beforeObserverCalls", this.listen)
  }

  /** The blocks the change altered, or null if it cannot be put back. */
  private alteredBlocks(blocks: Blocks, pieces: IdRanges): Altered[] | null {
    const theirs = this.writtenOver(this.doc as Y.Doc)
    const altered: Altered[] = []
    for (const [id, was] of this.first) {
      const wrote = placesIn(this.wrote, id)
      // Before asking what differs: where the change took out what it had put in, nothing does, and what somebody
      // else had written in that went with it.
      const written = writtenAt(wrote)
      if (placesIn(theirs, id).some((path) => meets(written, path))) return null
      const map = blocks.get(id)
      const now = map ? blockContent(map, live) : null
      const old = was && was.content
      if (isDeepStrictEqual(old, now)) continue
      const found = alteredBlock(id, old, now, pieces, wrote)
      if (!found) continue
      // What it altered may hold things an id does not fix.
      if ([old, now].some((side) => side && holdsNested(side, found.parts))) return null
      altered.push(found.block)
    }
    return altered
  }

  /**
   * What stood before the child at `at`, nearest first, as far as an undo could look: one the change took out is
   * put back before those after it, so nothing beyond the first of those is ever asked for.
   */
  private earlier(before: ChildRef[], at: number): string[] {
    const found: string[] = []
    for (let i = at - 1; i >= 0 && found.length < SIBLINGS; i--) {
      found.push(before[i].child)
      if (this.unlisted.has(unitKey(before[i].ref))) break
    }
    return found
  }

  /**
   * The entries the change took out. `before` is the stretch of the old list that differs, with the neighbours an
   * entry in it can name, and `[from, to)` is that stretch within it. `stands` are those with a reference in their
   * place, and `after` the first of those that stayed beyond the end of `before`.
   */
  private takenFrom(
    before: ChildRef[],
    [from, to]: [number, number],
    stands: Map<string, UnitId>,
    after: string[],
  ): Unlisted[] {
    const gone: Unlisted[] = []
    // Those after that an undo will have in the list by then: the ones that stayed, and the ones it lists again
    // first, which have a reference in their place. The nearest is last.
    const later = [...after].reverse()
    for (let i = to - 1; i >= from; i--) {
      const { child, ref } = before[i]
      const out = this.unlisted.has(unitKey(ref))
      const at = stands.get(unitKey(ref))
      if (out) {
        const near = { prev: this.earlier(before, i), next: later.slice(-LATER).reverse() }
        gone.push({ child, ref, ...(at && { at }), ...near })
      }
      if (!out || at) later.push(child)
    }
    return gone.reverse()
  }

  /**
   * What a change did to the list of `parent`. Only the stretch where the list is not what it was is gone through:
   * nothing was made or taken out anywhere else.
   */
  private listing(
    blocks: Blocks,
    parent: string,
    was: Found | null,
    as: ListedAs,
  ): Listing | null {
    const now = listNow(blocks, parent)
    const before = was ? was.children : ChildList.of([])
    const [start, end] = ChildList.alike(before, now)
    const listed = now.slice(start, now.length - end)
    const made = listed.filter(({ ref }) => this.made.has(unitKey(ref)))
    // Somebody else has put a child in a block the change made, which therefore cannot just go.
    if (!was && blocks.has(parent) && made.length !== now.length) return null
    const stop = before.length - end
    const from = Math.max(start - SIBLINGS, 0)
    const stands = standing(before.slice(start, stop), listed, made, as)
    const after = before.slice(stop, stop + LATER).map(({ child }) => child)
    const gone = this.takenFrom(before.slice(from, stop), [start - from, stop - from], stands, after)
    return { parent, made: made.map(({ child, ref }) => [child, ref[0], ref[1]]), gone }
  }

  private listings(blocks: Blocks, as: ListedAs): Listing[] | null {
    const lists: Listing[] = []
    let found = 0
    for (const [parent, was] of this.first) {
      const list = this.listing(blocks, parent, was, as)
      if (!list) return null
      found += list.made.length
      // A block the change made is listed even with no children, so that one put in it later is noticed.
      if (list.made.length || list.gone.length || (!was && blocks.has(parent))) lists.push(list)
    }
    // A reference the change made and did not take out again must still be there, or somebody else has.
    const expected = [...this.made.keys()].filter((key) => !this.unlisted.has(key)).length
    return found === expected ? lists : null
  }

  /** For the record, as the note now is. Undefined once it can no longer be vouched for. */
  before(steps: Step[], replaced: [string, string][], returned: Set<string>): Before | undefined {
    if (!this.doc || this.lost) return this.doc ? undefined : { blocks: [], lists: [] }
    const blocks = blocksOf(this.doc)
    const altered = this.alteredBlocks(blocks, heldBy(steps))
    const successor = successorsOf(replaced)
    const lists =
      altered &&
      this.listings(blocks, (child) => {
        const now = successor(child)
        return now !== child || returned.has(child) ? now : null
      })
    return altered && lists ? { blocks: altered, lists } : undefined
  }
}

export const refOf = ([, client, clock]: Listing["made"][number]): UnitId => [client, clock]
